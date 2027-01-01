//! Turns the text of a mail into something that is safe to show. Whoever wrote it is a stranger.

use ammonia::Builder;
use mail_parser::decoders::{base64::base64_decode, quoted_printable::quoted_printable_decode};
use mail_parser::{Address, Encoding, Message, MessageParser, MessagePart, MimeHeaders, PartType};
use serde::Serialize;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

/// Longer texts are shown as far as this.
const LONGEST_TEXT: usize = 4 << 20;
const MOST_IMAGES: usize = 500;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Party {
    pub name: String,
    pub address: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct Enclosure {
    pub part: usize,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub size: usize,
}

#[derive(Default, Debug)]
pub struct Shown {
    pub html: String,
    /// Addresses of pictures on other servers, in the order of the text
    pub remote: Vec<String>,
}

pub fn parse(raw: &[u8]) -> Option<Message<'_>> {
    MessageParser::default().parse(raw)
}

/// Without characters that could fake something in a line: line ends, and those that turn the writing around.
pub fn line(text: &str) -> String {
    text.chars().map(|c| if c.is_control() { ' ' } else { c }).filter(|c| !matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')).collect::<String>().trim().chars().take(1000).collect()
}

pub fn parties(address: Option<&Address<'_>>) -> Vec<Party> {
    address.map_or_else(Vec::new, |a| {
        a.iter()
            .map(|one| Party { name: line(one.name().unwrap_or_default()), address: line(one.address().unwrap_or_default()) })
            .filter(|p| !p.name.is_empty() || !p.address.is_empty())
            .take(500)
            .collect()
    })
}

/// The beginning of the text, for lists.
pub fn beginning(message: &Message<'_>) -> String {
    let text = message.body_text(0).unwrap_or_default();
    let words = text.split_whitespace().take(60).collect::<Vec<_>>().join(" ");
    line(&words).chars().take(160).collect()
}

pub fn plain(message: &Message<'_>) -> String {
    let text = (0..message.text_body_count().min(50)).filter_map(|i| message.body_text(i)).collect::<Vec<_>>().join("\n").replace("\r\n", "\n");
    cut(&text, LONGEST_TEXT).to_owned()
}

fn cut(text: &str, most: usize) -> &str {
    let mut end = most.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn kind(part: &MessagePart<'_>) -> String {
    let fallback = if matches!(part.body, PartType::Message(_)) { "message/rfc822" } else { "application/octet-stream" };
    let found = part.content_type().map_or_else(|| fallback.to_owned(), |t| format!("{}/{}", t.ctype(), t.subtype().unwrap_or("octet-stream")).to_lowercase());
    let fine = found.len() < 120 && found.bytes().all(|b| b.is_ascii_alphanumeric() || b"/.+-_".contains(&b));
    if fine { found } else { fallback.to_owned() }
}

pub fn is_picture(kind: &str) -> bool {
    matches!(kind, "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/avif" | "image/bmp")
}

/// The content as it was attached, byte for byte.
fn content<'a>(message: &'a Message<'_>, part: &'a MessagePart<'_>) -> Cow<'a, [u8]> {
    let coded = || message.raw_message.get(part.offset_body as usize..part.offset_end as usize);
    match (&part.body, part.encoding) {
        // The library has turned these into UTF-8
        (PartType::Text(_) | PartType::Html(_), Encoding::None) => coded().map_or_else(|| part.contents().into(), Cow::Borrowed),
        (PartType::Text(_) | PartType::Html(_), Encoding::Base64) => coded().and_then(base64_decode).map_or_else(|| part.contents().into(), Cow::Owned),
        (PartType::Text(_) | PartType::Html(_), Encoding::QuotedPrintable) => coded().and_then(quoted_printable_decode).map_or_else(|| part.contents().into(), Cow::Owned),
        _ => part.contents().into(),
    }
}

pub struct Piece {
    pub name: String,
    pub kind: String,
    pub bytes: Vec<u8>,
}

fn named(part: &MessagePart<'_>, kind: &str) -> String {
    let given = part.attachment_name().map(line).map(|n| n.replace(['/', '\\'], "_")).filter(|n| !n.is_empty());
    given.unwrap_or_else(|| match &part.body {
        PartType::Message(inner) => format!("{}.eml", inner.subject().map(line).filter(|s| !s.is_empty()).map_or_else(|| "mail".into(), |s| s.replace(['/', '\\'], "_").chars().take(100).collect::<String>())),
        _ => match kind {
            "image/png" => "picture.png".into(),
            "image/jpeg" => "picture.jpg".into(),
            "image/gif" => "picture.gif".into(),
            "text/calendar" => "invitation.ics".into(),
            "text/plain" => "text.txt".into(),
            "text/html" => "page.html".into(),
            _ => "attachment".into(),
        },
    })
}

pub fn piece(message: &Message<'_>, index: usize) -> Option<Piece> {
    let part = message.parts.get(index).filter(|p| !matches!(p.body, PartType::Multipart(_)))?;
    let kind = kind(part);
    Some(Piece { name: named(part, &kind), bytes: content(message, part).into_owned(), kind })
}

/// The pictures inside the mail, by the content ID with which its text names them.
fn inner(message: &Message<'_>) -> HashMap<String, usize> {
    let pictures = message.parts.iter().enumerate().rev().filter(|(_, p)| is_picture(&kind(p)));
    pictures.filter_map(|(at, p)| Some((p.content_id()?.trim_matches(['<', '>']).to_owned(), at))).collect()
}

/// What is attached, and the pictures that the text itself shows. `formatted`: look into the text for them.
pub fn enclosures(message: &Message<'_>, formatted: bool) -> (Vec<Enclosure>, Vec<Enclosure>) {
    let used = Arc::new(Mutex::new(HashSet::new()));
    if formatted && message.parts.iter().any(|p| p.content_id().is_some()) {
        let note = used.clone();
        let _ = clean(
            message,
            move |at| {
                note.lock().expect("used").insert(at);
                None
            },
            |_| None,
        );
    }
    let used = used.lock().expect("used").clone();
    let mut inner: Vec<usize> = used.iter().copied().collect();
    inner.sort_unstable();
    let named = |i: usize| {
        let part = message.parts.get(i)?;
        let kind = kind(part);
        Some(Enclosure { part: i, name: named(part, &kind), size: content(message, part).len(), kind })
    };
    let attached = message.attachments.iter().map(|i| *i as usize).filter(|i| !used.contains(i)).take(500).filter_map(named).collect();
    (attached, inner.into_iter().take(500).filter_map(named).collect())
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// Plain text with its addresses as links.
fn linked(text: &str) -> String {
    let mut out = String::from("<pre>");
    let mut rest = text;
    while let Some(start) = ["https://", "http://"].iter().filter_map(|s| rest.find(s)).min() {
        let found = &rest[start..];
        let end = found.find(|c: char| c.is_whitespace() || c.is_control() || matches!(c, '<' | '>' | '"' | '`')).unwrap_or(found.len());
        let mut address = found[..end].trim_end_matches(['.', ',', ';', ':', '!', '?', '\'', '*', '_']);
        if address.ends_with(')') && !address.contains('(') {
            address = address.trim_end_matches(')');
        }
        out.push_str(&escape(&rest[..start]));
        out.push_str(&format!("<a href=\"{0}\">{0}</a>", escape(address)));
        rest = &found[address.len().max(1)..];
    }
    out.push_str(&escape(rest));
    out.push_str("</pre>");
    out
}

const STYLES: [&str; 48] = [
    "background-color", "border", "border-bottom", "border-bottom-color", "border-bottom-style", "border-bottom-width", "border-collapse", "border-color", "border-left", "border-radius", "border-right",
    "border-spacing", "border-style", "border-top", "border-top-color", "border-top-style", "border-top-width", "border-width", "color", "direction", "display", "font-family", "font-size", "font-style",
    "font-variant", "font-weight", "height", "letter-spacing", "line-height", "margin", "margin-bottom", "margin-left", "margin-right", "margin-top", "max-width", "min-width", "padding", "padding-bottom",
    "padding-left", "padding-right", "padding-top", "text-align", "text-decoration", "text-indent", "text-transform", "vertical-align", "white-space", "width",
];

fn body_html(message: &Message<'_>) -> String {
    let mut out = String::new();
    for index in message.html_body.iter().take(50) {
        match message.parts.get(*index as usize).map(|p| &p.body) {
            Some(PartType::Html(html)) => out.push_str(cut(html, LONGEST_TEXT)),
            Some(PartType::Text(text)) => out.push_str(&linked(cut(text, LONGEST_TEXT))),
            _ => {}
        }
        if out.len() > LONGEST_TEXT {
            break;
        }
    }
    out
}

/// Whether a size depends on the window. The frame of a mail is as high as its text, so both would grow without end.
fn by_window(style: &str) -> bool {
    let style = style.to_lowercase();
    ["vh", "vw", "vmin", "vmax", "vi", "vb"].iter().any(|unit| {
        style.match_indices(unit).any(|(at, _)| style[..at].trim_end_matches(['d', 's', 'l']).ends_with(|c: char| c.is_ascii_digit() || c == '.'))
    })
}

/// Cleans the text. `inside` says for a picture of the mail, and `outside` for an address on another server, what stands there instead.
fn clean(message: &Message<'_>, inside: impl Fn(usize) -> Option<String> + Send + Sync + 'static, outside: impl Fn(&str) -> Option<String> + Send + Sync + 'static) -> String {
    let pictures = inner(message);
    let filter = move |element: &str, attribute: &str, value: &str| -> Option<String> {
        let plain = value.trim().to_lowercase();
        match (element, attribute) {
            ("img", "src") => {
                if let Some(id) = plain.starts_with("cid:").then(|| &value.trim()[4..]) {
                    return pictures.get(id.trim_matches(['<', '>'])).and_then(|at| inside(*at));
                }
                if plain.starts_with("data:") {
                    return ["png", "jpeg", "gif", "webp"].iter().any(|k| plain.starts_with(&format!("data:image/{k};base64,"))).then(|| value.to_owned());
                }
                outside(value.trim())
            }
            (_, "href") => ["http://", "https://", "mailto:"].iter().any(|s| plain.starts_with(s)).then(|| value.to_owned()),
            (_, "src" | "cite") => None,
            // No way to call another server from a style, also not in disguise
            (_, "style") => (!plain.contains("url") && !plain.contains('\\') && !plain.contains("/*") && !plain.contains("image"))
                .then(|| value.split(';').filter(|one| !by_window(one)).collect::<Vec<_>>().join(";")),
            _ => Some(value.to_owned()),
        }
    };
    let mut builder = Builder::default();
    builder
        .add_tags(["font"])
        .add_generic_attributes(["align", "bgcolor", "border", "cellpadding", "cellspacing", "color", "dir", "face", "height", "size", "style", "valign", "width"])
        .add_url_schemes(["cid", "data"])
        // The filter below decides about every address, and puts some of our own in
        .url_relative(ammonia::UrlRelative::PassThrough)
        .filter_style_properties(STYLES.into())
        .link_rel(Some("noopener noreferrer"))
        .set_tag_attribute_value("a", "target", "_blank")
        .attribute_filter(move |element, attribute, value| filter(element, attribute, value).map(Cow::Owned));
    builder.clean(&body_html(message)).to_string()
}

/// `part` gives the address of a picture inside the mail. `remote` gives the address through which this server
/// fetches the picture with that number, or nothing as long as the person has not asked for it.
pub fn show(message: &Message<'_>, part: impl Fn(usize) -> String + Send + Sync + 'static, remote: impl Fn(usize) -> Option<String> + Send + Sync + 'static) -> Shown {
    let found = Arc::new(Mutex::new(Vec::new()));
    let note = found.clone();
    let html = clean(
        message,
        move |at| Some(part(at)),
        move |address| {
            // Always encrypted, whatever the mail says
            let address = address.strip_prefix("http://").map_or_else(|| address.to_owned(), |rest| format!("https://{rest}"));
            let mut found = note.lock().expect("found");
            if !address.to_lowercase().starts_with("https://") || found.len() >= MOST_IMAGES {
                return None;
            }
            let at = found.iter().position(|f| *f == address).unwrap_or_else(|| {
                found.push(address);
                found.len() - 1
            });
            remote(at)
        },
    );
    let remote = std::mem::take(&mut *found.lock().expect("found"));
    Shown { html, remote }
}

/// Only the words, for a mail whose formatting is too much.
pub fn show_plain(message: &Message<'_>) -> Shown {
    Shown { html: linked(&plain(message)), remote: Vec::new() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn html(body: &str) -> Shown {
        let raw = format!("From: a@example.com\r\nContent-Type: text/html; charset=utf-8\r\n\r\n{body}");
        show(&parse(raw.as_bytes()).unwrap(), |n| format!("/part/{n}"), |n| Some(format!("/remote/{n}")))
    }

    #[test]
    fn nothing_that_runs_or_calls_survives() {
        for evil in [
            "<script>alert(1)</script>",
            "<img src=x onerror=alert(1)>",
            "<svg onload=alert(1)><image href='https://evil.example/x'/></svg>",
            "<iframe src='https://evil.example'></iframe>",
            "<object data='https://evil.example'></object>",
            "<link rel=stylesheet href='https://evil.example/x.css'>",
            "<style>@import 'https://evil.example/x.css'; p{background:url(https://evil.example)}</style>",
            "<p style='background:url(https://evil.example/x)'>x</p>",
            "<p style='background-image:url(https://evil.example/x)'>x</p>",
            "<p style='color:red;border:url(https://evil.example/x)'>x</p>",
            "<p style='list-style:u\\72l(https://evil.example/x)'>x</p>",
            "<td background='https://evil.example/x'>x</td>",
            "<table background='https://evil.example/x'><tr><td>x</td></tr></table>",
            "<a href='javascript:alert(1)'>x</a>",
            "<a href=' java\nscript:alert(1)'>x</a>",
            "<a href='data:text/html,<script>alert(1)</script>'>x</a>",
            "<a href='/api/v1/auth/logout'>x</a>",
            "<img src='/api/v1/files'>",
            "<img src='//evil.example/x'>",
            "<img srcset='https://evil.example/x 2x'>",
            "<img src='data:image/svg+xml;base64,PHN2Zz4='>",
            "<form action='https://evil.example'><input name=password><button>Go</button></form>",
            "<meta http-equiv=refresh content='0;url=https://evil.example'>",
            "<base href='https://evil.example'>",
            "<video src='https://evil.example/x' poster='https://evil.example/y'></video>",
            "<math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>",
        ] {
            let shown = html(evil).html.to_lowercase();
            for bad in ["evil.example", "alert(1)", "onerror", "<script", "<form", "<input", "<style", "<svg", "/api/", "javascript", "data:"] {
                assert!(!shown.contains(bad), "{evil} became {shown}");
            }
        }
    }

    #[test]
    fn pictures_go_through_this_server() {
        let shown = html("<img src='http://a.example/1.png'><img src='https://b.example/2.png'><img src='http://a.example/1.png'><p style='color: red; position: fixed'>x</p>");
        assert_eq!(shown.remote, ["https://a.example/1.png", "https://b.example/2.png"]);
        assert!(shown.html.contains("src=\"/remote/0\"") && shown.html.contains("src=\"/remote/1\"") && !shown.html.contains("example"));
        assert!(shown.html.contains("color:") && !shown.html.contains("position"));
    }

    #[test]
    fn nothing_is_as_high_as_the_window() {
        let shown = html("<div style='min-height:100VH;color:red;height:calc(10px + 50.dvh)'>x</div><p style='font-family:Avivh1;width:50%'>y</p>").html;
        assert!(!shown.to_lowercase().contains("100vh") && !shown.contains("dvh") && shown.contains("color:") && shown.contains("50%"), "{shown}");
    }

    #[test]
    fn links_open_outside_without_a_trace() {
        let shown = html("<a href='https://example.com/x' target=_top>x</a>").html;
        assert!(shown.contains("target=\"_blank\"") && shown.contains("rel=\"noopener noreferrer\""), "{shown}");
    }

    #[test]
    fn plain_text_stays_text() {
        let raw = b"From: a@example.com\r\n\r\n<b>1 & 2</b> see (https://example.com/a?b=1&c=2). \"https://x.example\"";
        let shown = show(&parse(raw).unwrap(), |_| String::new(), |_| None).html;
        assert!(shown.contains("&lt;b&gt;1 &amp; 2&lt;/b&gt;"), "{shown}");
        assert!(shown.contains("href=\"https://example.com/a?b=1&amp;c=2\"") && shown.contains("</a>). "), "{shown}");
    }

    const MIXED: &str = "From: =?utf-8?q?J=C3=BCrgen?= <j@example.com>\r\nSubject: x\r\nContent-Type: multipart/mixed; boundary=m\r\n\r\n--m\r\nContent-Type: multipart/related; boundary=r\r\n\r\n--r\r\nContent-Type: text/html\r\n\r\n<p>Hello</p><img src=\"cid:one@x\"><img src=\"cid:none\">\r\n--r\r\nContent-Type: image/png\r\nContent-ID: <one@x>\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n--r--\r\n--m\r\nContent-Type: text/csv; charset=iso-8859-1\r\nContent-Disposition: attachment; filename=\"../a\\b.csv\"\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nK=E4se;1\r\n--m--\r\n";

    #[test]
    fn parts_inside_the_text_are_not_attachments_and_contents_stay_as_they_are() {
        let message = parse(MIXED.as_bytes()).unwrap();
        assert_eq!(parties(message.from()), [Party { name: "Jürgen".into(), address: "j@example.com".into() }]);
        let (attached, inner) = enclosures(&message, true);
        assert_eq!(inner.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["picture.png"]);
        assert_eq!(attached.len(), 1, "{attached:?}");
        assert!(!attached[0].name.contains(['/', '\\']), "{}", attached[0].name);
        let shown = show(&message, |n| format!("/part/{n}"), |_| None);
        assert_eq!(shown.html.matches("/part/").count(), 1, "{}", shown.html);
        // Not turned into UTF-8
        assert_eq!(piece(&message, attached[0].part).unwrap().bytes, b"K\xe4se;1");
        assert_eq!(beginning(&message), "Hello");
    }

    #[test]
    fn names_cannot_turn_the_writing_around() {
        assert_eq!(line("invoice\u{202e}fdp.exe\r\n"), "invoicefdp.exe");
    }

    #[test]
    fn strange_mails_do_no_harm() {
        for raw in ["", "\r\n", "x", "Content-Type: multipart/mixed; boundary=a\r\n\r\n--a", "Subject: =?utf-8?b?////?=\r\n\r\n\u{0}"] {
            if let Some(m) = parse(raw.as_bytes()) {
                show(&m, |_| String::new(), |_| None);
                enclosures(&m, true);
                beginning(&m);
                plain(&m);
            }
        }
    }
}
