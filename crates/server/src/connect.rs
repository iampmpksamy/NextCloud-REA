//! Connections to mail servers: always to a checked address, always encrypted, never more bytes than expected.

use crate::error::{fail, Failure, Result};
use crate::guard::{clean, Guard};
use axum::http::StatusCode;
use rustls::pki_types::ServerName;
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use tokio_rustls::TlsConnector;

const CONNECT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Protocol {
    Imap,
    Smtp,
}

/// How much goes over a connection.
pub struct Flow {
    /// What the other side may still send
    pub left: AtomicU64,
    /// What went through in both directions
    pub moved: AtomicU64,
}

/// Watches the form of what an IMAP server sends. The library that reads it calls itself again for every bracket
/// inside a bracket, and sets aside as much memory as the server announces: both must have an end before it gets there.
#[derive(Default)]
struct Shape {
    /// The beginning of the line
    start: Vec<u8>,
    brackets: u32,
    /// `{123}` at the end of a line: so many bytes of data follow
    announced: Option<u64>,
    closed: bool,
    data: u64,
}

/// Far more than any answer to what is asked here has
const MOST_BRACKETS: u32 = 200;

impl Shape {
    /// In a line with words for people the announcement has no meaning.
    fn may_announce(&self) -> bool {
        let Some(rest) = self.start.strip_prefix(b"* ") else { return false };
        let word = rest.split(|b| !b.is_ascii_alphanumeric()).next().unwrap_or_default().to_ascii_uppercase();
        !matches!(&word[..], b"OK" | b"NO" | b"BAD" | b"BYE" | b"PREAUTH")
    }

    /// Whether the library may see this. `left` is what may still come.
    fn fits(&mut self, mut bytes: &[u8], left: u64) -> bool {
        while let Some((&byte, rest)) = bytes.split_first() {
            if self.data > 0 {
                let n = bytes.len().min(usize::try_from(self.data).unwrap_or(usize::MAX));
                self.data -= n as u64;
                bytes = &bytes[n..];
                continue;
            }
            bytes = rest;
            if byte == b'\n' {
                match self.announced.take().filter(|_| self.closed && self.may_announce()) {
                    Some(data) if data > left => return false,
                    Some(data) => self.data = data,
                    None => (self.start, self.brackets) = (Vec::new(), 0),
                }
                self.closed = false;
                continue;
            }
            if self.start.len() < 12 {
                self.start.push(byte);
            }
            match byte {
                b'(' => self.brackets += 1,
                b'{' => (self.announced, self.closed) = (Some(0), false),
                b'}' => self.closed = self.announced.is_some(),
                b'\r' => {}
                b'0'..=b'9' if !self.closed => self.announced = self.announced.and_then(|n| n.checked_mul(10)?.checked_add(u64::from(byte - b'0'))),
                _ => self.announced = None,
            }
            if self.brackets > MOST_BRACKETS {
                return false;
            }
        }
        true
    }
}

/// A connection whose other side may send only so many bytes as `left` allows.
pub struct Limited {
    stream: TlsStream<TcpStream>,
    flow: Arc<Flow>,
    shape: Option<Shape>,
    /// Read before anything from the stream
    first: &'static [u8],
}

impl std::fmt::Debug for Limited {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Limited")
    }
}

impl Limited {
    pub fn flow(&self) -> Arc<Flow> {
        self.flow.clone()
    }
}

pub const TOO_MUCH: &str = "more than expected";

impl AsyncRead for Limited {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        if !self.first.is_empty() {
            let n = self.first.len().min(buf.remaining());
            buf.put_slice(&self.first[..n]);
            self.first = &self.first[n..];
            return Poll::Ready(Ok(()));
        }
        let this = &mut *self;
        let before = buf.filled().len();
        let polled = Pin::new(&mut this.stream).poll_read(cx, buf);
        if matches!(polled, Poll::Ready(Ok(()))) {
            let got = (buf.filled().len() - before) as u64;
            this.flow.moved.fetch_add(got, Ordering::Relaxed);
            let left = this.flow.left.try_update(Ordering::Relaxed, Ordering::Relaxed, |left| left.checked_sub(got));
            // What came last is taken into account twice, which does no harm
            let fits = left.is_ok_and(|left| this.shape.as_mut().is_none_or(|shape| shape.fits(&buf.filled()[before..], left)));
            if !fits {
                return Poll::Ready(Err(io::Error::other(TOO_MUCH)));
            }
        }
        polled
    }
}

impl AsyncWrite for Limited {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        let written = Pin::new(&mut self.stream).poll_write(cx, buf);
        if let Poll::Ready(Ok(n)) = &written {
            self.flow.moved.fetch_add(*n as u64, Ordering::Relaxed);
        }
        written
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

impl lettre::transport::smtp::client::AsyncTokioStream for Limited {
    fn peer_addr(&self) -> io::Result<SocketAddr> {
        self.stream.get_ref().0.peer_addr()
    }
}

/// The one that builds everywhere without further tools.
#[allow(deprecated)]
pub fn provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::ring::default_provider()
}

pub struct Dialer {
    guard: Guard,
    tls: TlsConnector,
    config: rustls::ClientConfig,
}

fn unreachable() -> Failure {
    fail(StatusCode::BAD_GATEWAY, "MAIL_UNREACHABLE", "The mail server does not answer. Check its name and port.")
}

fn unusable() -> Failure {
    fail(StatusCode::BAD_GATEWAY, "MAIL_NO_ENCRYPTION", "The mail server answers, but not as expected on this port. Check the port and the kind of encryption.")
}

impl Dialer {
    pub fn new(guard: Guard) -> std::result::Result<Self, String> {
        let mut roots = rustls::RootCertStore::empty();
        let found = rustls_native_certs::load_native_certs();
        roots.add_parsable_certificates(found.certs);
        if roots.is_empty() {
            return Err("FATAL: No trusted certificates were found on this system.".into());
        }
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(provider()))
            .with_safe_default_protocol_versions()
            .map_err(|err| format!("FATAL: {err}"))?
            .with_root_certificates(roots)
            .with_no_client_auth();
        Ok(Self { guard, tls: TlsConnector::from(Arc::new(config.clone())), config })
    }

    /// For other libraries: certificates are checked in the same way.
    pub fn tls_config(&self) -> rustls::ClientConfig {
        self.config.clone()
    }

    /// Connects and encrypts. `start_tls`: the connection begins in the open and is encrypted before anything secret is said.
    pub async fn dial(&self, host: &str, port: u16, protocol: Protocol, start_tls: bool) -> Result<Limited> {
        let host = clean(host);
        // This server must not become a way to try out the ports of others
        let usual: &[u16] = if protocol == Protocol::Imap { &[143, 993] } else { &[25, 465, 587, 2525] };
        if !usual.contains(&port) && !self.guard.is_named(&host) {
            return Err(fail(StatusCode::BAD_REQUEST, "PORT_NOT_ALLOWED", "This is not a port of a mail server."));
        }
        let addresses = self.guard.resolve(&host, port).await?;
        let name = ServerName::try_from(host).map_err(|_| unreachable())?;
        tokio::time::timeout(CONNECT, async {
            let mut tcp = None;
            for address in addresses {
                // The next one gets its turn when one does not answer
                if let Ok(Ok(stream)) = tokio::time::timeout(Duration::from_secs(4), TcpStream::connect(address)).await {
                    tcp = Some(stream);
                    break;
                }
            }
            let mut tcp = tcp.ok_or_else(unreachable)?;
            tcp.set_nodelay(true).ok();
            if start_tls {
                begin(&mut tcp, protocol).await.ok_or_else(unusable)?;
            }
            let stream = self.tls.connect(name, tcp).await.map_err(|err| {
                match err.get_ref().and_then(|e| e.downcast_ref::<rustls::Error>()) {
                    Some(rustls::Error::InvalidCertificate(_)) => {
                        fail(StatusCode::BAD_GATEWAY, "MAIL_CERTIFICATE", "The certificate of the mail server is not valid for this name. Nothing was sent to it.")
                    }
                    _ => unusable(),
                }
            })?;
            let first: &[u8] = match (start_tls, protocol) {
                (false, _) => b"",
                // Both libraries wait for a greeting, which came before the encryption
                (true, Protocol::Imap) => b"* OK\r\n",
                (true, Protocol::Smtp) => b"220 ready\r\n",
            };
            Ok(Limited { stream, flow: Arc::new(Flow { left: AtomicU64::new(1 << 20), moved: AtomicU64::new(0) }), shape: (protocol == Protocol::Imap).then(Shape::default), first })
        })
        .await
        .unwrap_or_else(|_| Err(unreachable()))
    }
}

/// One line, read byte by byte so that nothing behind it is taken along.
async fn line(tcp: &mut TcpStream) -> Option<String> {
    let mut out = Vec::new();
    while out.len() < 2000 {
        let byte = tcp.read_u8().await.ok()?;
        if byte == b'\n' {
            return Some(String::from_utf8_lossy(&out).trim_end().to_ascii_uppercase());
        }
        out.push(byte);
    }
    None
}

/// The last line of an SMTP answer, if it says `code`.
async fn smtp(tcp: &mut TcpStream, code: &str) -> Option<bool> {
    let mut offered = false;
    for _ in 0..100 {
        let text = line(tcp).await?;
        if !text.starts_with(code) {
            return None;
        }
        offered |= text.get(4..) == Some("STARTTLS");
        if text.as_bytes().get(3) != Some(&b'-') {
            return Some(offered);
        }
    }
    None
}

async fn begin(tcp: &mut TcpStream, protocol: Protocol) -> Option<()> {
    match protocol {
        Protocol::Imap => {
            if !line(tcp).await?.starts_with("* OK") {
                return None;
            }
            tcp.write_all(b"s1 STARTTLS\r\n").await.ok()?;
            for _ in 0..20 {
                let text = line(tcp).await?;
                if !text.starts_with('*') {
                    return text.starts_with("S1 OK").then_some(());
                }
            }
            None
        }
        Protocol::Smtp => {
            smtp(tcp, "220").await?;
            tcp.write_all(b"EHLO localhost\r\n").await.ok()?;
            if !smtp(tcp, "250").await? {
                return None;
            }
            tcp.write_all(b"STARTTLS\r\n").await.ok()?;
            smtp(tcp, "220").await.map(|_| ())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fits(text: &str) -> bool {
        // In pieces of every size, as they come from the network
        let all: Vec<bool> = (1..40).map(|n| { let mut shape = Shape::default(); text.as_bytes().chunks(n).all(|c| shape.fits(c, 1000)) }).collect();
        assert!(all.iter().all(|a| *a == all[0]), "{text}");
        all[0]
    }

    #[test]
    fn usual_answers_fit() {
        let many = "(".repeat(900);
        assert!(fits(&"* 1 FETCH (FLAGS (\\Seen) BODY[TEXT] {5}\r\n((((( UID 1)\r\n".repeat(300)));
        assert!(fits(&format!("* 1 FETCH (BODY[] {{900}}\r\n{many} UID 1)\r\na1 OK done\r\n")));
        assert!(fits("* LIST () \"/\" {3}\r\nA(B\r\n* OK {99999999}\r\n* SEARCH 1 2 3\r\n"));
    }

    #[test]
    fn brackets_and_announcements_have_an_end() {
        let many = "(".repeat(900);
        for bad in [
            format!("* 1 FETCH (BODYSTRUCTURE {many}"),
            // Said to be data where it is none
            format!("* OK x {{900}}\r\n* 1 FETCH (BODYSTRUCTURE {many}"),
            format!("* ok x {{900}}\r\n* 1 FETCH (BODYSTRUCTURE {many}"),
            format!("a1 OK x {{900}}\r\n* 1 FETCH (BODYSTRUCTURE {many}"),
            format!("+ x {{900}}\r\n* 1 FETCH (BODYSTRUCTURE {many}"),
            format!("* 1 FETCH (BODY[] {{3}}\r\nabc BODYSTRUCTURE {many}"),
            format!("* 1 FETCH (X \"))))\" BODYSTRUCTURE {many}"),
            "* 1 FETCH (BODY[] {500000000}\r\n".into(),
        ] {
            assert!(!fits(&bad), "{}", &bad[..40.min(bad.len())]);
        }
    }
}
