//! Which addresses this server may call. The same rules as packages/safe-http, which the rest of the server uses.

use crate::error::{fail, Failure};
use axum::http::StatusCode;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Kind {
    Public,
    Private,
    Blocked,
}

pub fn classify(ip: IpAddr) -> Kind {
    match ip {
        IpAddr::V4(v4) => classify4(v4),
        IpAddr::V6(v6) => classify6(v6),
    }
}

fn classify4(ip: Ipv4Addr) -> Kind {
    let n = u32::from(ip);
    let within = |a, b, c, d, bits: u32| (n ^ u32::from(Ipv4Addr::new(a, b, c, d))) >> (32 - bits) == 0;
    // This network, shared by providers, metadata, protocols, examples, measurements, multicast, reserved
    if within(0, 0, 0, 0, 8)
        || within(100, 64, 0, 0, 10)
        || within(169, 254, 0, 0, 16)
        || within(192, 0, 0, 0, 24)
        || within(192, 0, 2, 0, 24)
        || within(198, 18, 0, 0, 15)
        || within(198, 51, 100, 0, 24)
        || within(203, 0, 113, 0, 24)
        || within(224, 0, 0, 0, 4)
        || within(240, 0, 0, 0, 4)
    {
        return Kind::Blocked;
    }
    if within(127, 0, 0, 0, 8) || within(10, 0, 0, 0, 8) || within(172, 16, 0, 0, 12) || within(192, 168, 0, 0, 16) {
        return Kind::Private;
    }
    Kind::Public
}

fn classify6(ip: Ipv6Addr) -> Kind {
    let w = ip.segments();
    if ip.is_unspecified() {
        return Kind::Blocked;
    }
    if ip.is_loopback() {
        return Kind::Private;
    }
    // An IPv4 address written as IPv6: mapped, compatible, translated
    let zeros = |n: usize| w[..n].iter().all(|x| *x == 0);
    if (zeros(5) && (w[5] == 0xffff || w[5] == 0)) || (zeros(4) && w[4] == 0xffff && w[5] == 0) {
        let [a, b] = w[6].to_be_bytes();
        let [c, d] = w[7].to_be_bytes();
        return classify4(Ipv4Addr::new(a, b, c, d));
    }
    // Link-local, site-local, multicast
    if w[0] & 0xffc0 == 0xfe80 || w[0] & 0xffc0 == 0xfec0 || w[0] & 0xff00 == 0xff00 {
        return Kind::Blocked;
    }
    // NAT64, 6to4, Teredo, examples, discard
    if (w[0] == 0x0064 && w[1] == 0xff9b) || w[0] == 0x2002 || (w[0] == 0x2001 && (w[1] == 0 || w[1] == 0x0db8)) || (w[0] == 0x0100 && w[1] == 0 && w[2] == 0 && w[3] == 0) {
        return Kind::Blocked;
    }
    if w[0] & 0xfe00 == 0xfc00 {
        return Kind::Private;
    }
    Kind::Public
}

pub fn clean(host: &str) -> String {
    let host = host.trim().to_lowercase();
    let host = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(&host);
    host.strip_suffix('.').unwrap_or(host).to_owned()
}

fn blocked(message: &'static str) -> Failure {
    fail(StatusCode::BAD_REQUEST, "ADDRESS_BLOCKED", message)
}

pub struct Guard {
    allowed: Vec<String>,
}

impl Guard {
    pub fn new(allowed: &[String]) -> Self {
        Self { allowed: allowed.iter().map(|h| clean(h)).collect() }
    }

    /// Named by the administrator: exactly this host, never a range.
    pub fn is_named(&self, host: &str) -> bool {
        self.allowed.contains(&clean(host))
    }

    fn check(&self, host: &str, ip: IpAddr) -> Result<(), Failure> {
        match classify(ip) {
            Kind::Public => Ok(()),
            Kind::Private if self.is_named(host) => Ok(()),
            Kind::Private => Err(blocked("This address is inside your own network. An administrator has to allow it first.")),
            Kind::Blocked => Err(blocked("This address is in a range that the server never calls.")),
        }
    }

    /// The addresses of a host, all of them checked. Connect to one of these and never ask for the name again:
    /// the second answer could be another one.
    pub async fn resolve(&self, host: &str, port: u16) -> Result<Vec<SocketAddr>, Failure> {
        let name = clean(host);
        if name.is_empty() || name == "metadata" || name.ends_with(".internal") {
            return Err(blocked("Internal host names are blocked."));
        }
        let found: Vec<SocketAddr> = match name.parse::<IpAddr>() {
            Ok(ip) => vec![SocketAddr::new(ip, port)],
            Err(_) => match tokio::time::timeout(std::time::Duration::from_secs(10), tokio::net::lookup_host((name.as_str(), port))).await {
                Ok(Ok(all)) => all.collect(),
                _ => Vec::new(),
            },
        };
        if found.is_empty() {
            return Err(fail(StatusCode::BAD_REQUEST, "HOST_NOT_FOUND", format!("The server \"{}\" was not found. Check its name.", name.chars().take(253).collect::<String>())));
        }
        // One bad address is enough to refuse all
        for address in &found {
            self.check(&name, address.ip())?;
        }
        Ok(found)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(ip: &str) -> Kind {
        classify(ip.parse().unwrap())
    }

    #[test]
    fn sorts_addresses() {
        for ip in ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "::ffff:8.8.8.8"] {
            assert_eq!(kind(ip), Kind::Public, "{ip}");
        }
        for ip in ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "::1", "fd00::1", "::ffff:10.0.0.1", "::127.0.0.1", "::ffff:0:192.168.0.1"] {
            assert_eq!(kind(ip), Kind::Private, "{ip}");
        }
        for ip in [
            "0.0.0.0", "169.254.169.254", "100.64.0.1", "192.0.0.8", "192.0.2.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.9", "224.0.0.1", "255.255.255.255",
            "::", "fe80::1", "fec0::1", "ff02::1", "64:ff9b::a00:1", "2002:a00:1::", "2001::1", "2001:db8::1", "100::1", "::ffff:169.254.169.254",
        ] {
            assert_eq!(kind(ip), Kind::Blocked, "{ip}");
        }
    }

    #[tokio::test]
    async fn private_hosts_only_by_their_exact_name() {
        let guard = Guard::new(&["localhost".into(), "192.168.1.20".into(), "169.254.169.254".into()]);
        assert!(guard.resolve("LOCALHOST.", 993).await.is_ok());
        assert!(guard.resolve("192.168.1.20", 993).await.is_ok());
        for host in ["127.0.0.1", "192.168.1.21", "[::1]", "169.254.169.254", "metadata", "x.internal", "", "0", "2130706433", "0x7f.1"] {
            assert!(guard.resolve(host, 993).await.is_err(), "{host}");
        }
    }
}
