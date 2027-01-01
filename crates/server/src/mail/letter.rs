//! Mails that are written here: as drafts, and as they are sent.

use super::view;
use crate::error::{fail, invalid, Result};
use axum::http::StatusCode;
use base64::{engine::general_purpose::STANDARD, Engine};
use lettre::address::Envelope;
use mail_builder::headers::{address::Address, message_id::MessageId, raw::Raw, Header as _, HeaderType};
use mail_builder::MessageBuilder;
use mail_parser::{HeaderValue, Message};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Holds what other programs do not know: text that is no address yet, and which files will be attached.
pub const STATE: &str = "X-6DAiNAS-Draft";
pub const MOST_BYTES: usize = 25 << 20;
const MOST_PEOPLE: usize = 100;

/// Where a mail lies.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
pub struct Place {
    pub folder: String,
    pub validity: u32,
    pub uid: u32,
}

/// A file of the person, or a part of another mail.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Attached {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mail: Option<Place>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub part: Option<usize>,
    pub name: String,
    pub size: u64,
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Letter {
    /// Chosen by the page. Saving or sending the same one again does not make a second mail.
    pub id: Uuid,
    /// As typed
    pub to: String,
    pub cc: String,
    pub bcc: String,
    pub subject: String,
    pub text: String,
    pub attachments: Vec<Attached>,
    /// The numbers of the mails before this one in the conversation
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    /// This one gets marked as answered
    pub answers: Option<Place>,
    /// A draft of another program that this one continues
    pub replaces: Option<Place>,
    /// Chosen anew whenever the form is opened. With `known`, the draft as this form knows it, it shows whether
    /// the same draft was changed in another place meanwhile.
    pub form: Option<Uuid>,
    pub known: Option<Place>,
}

/// What of a draft goes into `STATE`
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct State {
    to: String,
    cc: String,
    bcc: String,
    attachments: Vec<Attached>,
    answers: Option<Place>,
    form: Option<Uuid>,
}

pub type Person = (Option<String>, String);

/// `Anna Example <anna@example.com>, bob@example.com`. Commas inside quotes belong to the name.
pub fn people(text: &str) -> Result<Vec<Person>> {
    let (mut pieces, mut piece, mut quoted, mut angled) = (Vec::new(), String::new(), false, false);
    for c in text.chars() {
        match c {
            '"' => quoted = !quoted,
            '<' if !quoted => angled = true,
            '>' if !quoted => angled = false,
            ',' | ';' | '\n' if !quoted && !angled => {
                pieces.push(std::mem::take(&mut piece));
                continue;
            }
            _ => {}
        }
        piece.push(c);
    }
    pieces.push(piece);
    let mut out: Vec<Person> = Vec::new();
    for piece in pieces.iter().map(|p| p.trim()).filter(|p| !p.is_empty()) {
        let (name, address) = match (piece.rfind('<'), piece.strip_suffix('>')) {
            (Some(start), Some(body)) => (view::line(&piece[..start].replace('"', "")), body[start + 1..].trim()),
            _ => (String::new(), piece),
        };
        if address.chars().any(char::is_control) || address.parse::<lettre::Address>().is_err() {
            return Err(fail(StatusCode::BAD_REQUEST, "ADDRESS_INVALID", format!("\"{}\" is not a valid email address.", view::line(piece).chars().take(100).collect::<String>())));
        }
        if !out.iter().any(|(_, known)| known.eq_ignore_ascii_case(address)) {
            out.push(((!name.is_empty()).then_some(name), address.to_owned()));
        }
    }
    Ok(out)
}

/// A number that somebody gave a mail, if it holds only harmless characters.
pub fn message_id(text: &str) -> Option<String> {
    let id = text.trim().trim_matches(['<', '>']);
    let fine = !id.is_empty() && id.len() <= 400 && id.bytes().all(|b| b.is_ascii_graphic() && !matches!(b, b'"' | b'\\' | b'<' | b'>' | b'{' | b'}' | b'(' | b')' | b','));
    fine.then(|| id.to_owned())
}

pub struct Content {
    pub name: String,
    pub kind: String,
    pub bytes: Vec<u8>,
}

pub struct Ready {
    pub envelope: Envelope,
    /// As it leaves
    pub mail: Vec<u8>,
    /// As it is kept in the folder for sent mail: it names the hidden recipients too
    pub copy: Vec<u8>,
}

fn list(people: &[Person]) -> Address<'_> {
    Address::new_list(people.iter().map(|(name, address)| Address::new_address(name.as_deref(), address.as_str())).collect())
}

impl Letter {
    pub fn checked(mut self) -> Result<Self> {
        if self.id.is_nil() {
            return Err(invalid("id: Required"));
        }
        if self.text.len() > 2 << 20 {
            return Err(invalid("This text is too long."));
        }
        if [&self.to, &self.cc, &self.bcc].iter().any(|t| t.len() > 20_000) || self.subject.chars().count() > 900 {
            return Err(invalid("The recipients or the subject are too long."));
        }
        if self.attachments.len() > 50 {
            return Err(invalid("A mail can have up to 50 attachments."));
        }
        for a in &mut self.attachments {
            a.name = view::line(&a.name).replace(['/', '\\'], "_").chars().take(200).collect();
            if a.file.is_some() == (a.mail.is_some() && a.part.is_some()) {
                return Err(invalid("attachments: Not possible"));
            }
        }
        self.subject = view::line(&self.subject);
        // Line ends in the form of mails, and nothing that would end the text early
        self.text = self.text.replace("\r\n", "\n").replace('\r', "\n").replace('\0', "");
        self.in_reply_to = self.in_reply_to.as_deref().and_then(message_id);
        self.references = self.references.iter().filter_map(|r| message_id(r)).collect();
        // The first and the latest ones are enough to put a conversation together
        if self.references.len() > 20 {
            self.references.drain(1..self.references.len() - 19);
        }
        Ok(self)
    }

    /// The same for a draft and for the mail that becomes of it.
    pub fn message_id(&self, address: &str) -> String {
        let domain = address.rsplit('@').next().filter(|d| message_id(d).is_some()).unwrap_or("mail.invalid");
        format!("{}@{domain}", self.id)
    }

    fn build<'a>(&'a self, from: &'a Person, to: &'a [Person], cc: &'a [Person], contents: Vec<Content>) -> MessageBuilder<'a> {
        let mut mail = MessageBuilder::new().message_id(self.message_id(&from.1)).from(Address::new_address(from.0.as_deref(), from.1.as_str())).subject(self.subject.as_str());
        if !to.is_empty() {
            mail = mail.to(list(to));
        }
        if !cc.is_empty() {
            mail = mail.cc(list(cc));
        }
        if let Some(id) = &self.in_reply_to {
            mail = mail.in_reply_to(id.as_str());
        }
        if !self.references.is_empty() {
            mail = mail.references(MessageId { id: self.references.iter().map(|r| r.as_str().into()).collect() });
        }
        mail = mail.text_body(self.text.replace('\n', "\r\n"));
        for c in contents {
            mail = mail.attachment(c.kind, c.name, c.bytes);
        }
        mail
    }

    /// `contents`: only what has to lie in the draft itself. The rest is named in `rest` and fetched when the mail is sent.
    pub fn draft(&self, from: &Person, contents: Vec<Content>, rest: Vec<Attached>) -> Result<Vec<u8>> {
        let state = State { to: self.to.clone(), cc: self.cc.clone(), bcc: self.bcc.clone(), attachments: rest, answers: self.answers.clone(), form: self.form };
        let coded = STANDARD.encode(serde_json::to_vec(&state).map_err(crate::error::internal)?);
        let lines = coded.as_bytes().chunks(70).map(|c| std::str::from_utf8(c).unwrap_or_default()).collect::<Vec<_>>().join(" ");
        // What is no address yet lies only in the state
        let (to, cc, bcc) = (people(&self.to).unwrap_or_default(), people(&self.cc).unwrap_or_default(), people(&self.bcc).unwrap_or_default());
        let mut mail = self.build(from, &to, &cc, contents);
        if !bcc.is_empty() {
            mail = mail.bcc(list(&bcc));
        }
        mail.header(STATE, HeaderType::Raw(Raw::new(lines))).write_to_vec().map_err(crate::error::internal)
    }

    /// The same for the same mail. Where its attachments lie can change meanwhile, so only their names count.
    pub fn print(&self, mailbox: Uuid) -> [u8; 32] {
        use sha2::{Digest, Sha256};
        let files: Vec<_> = self.attachments.iter().map(|a| (&a.name, a.size, a.file)).collect();
        Sha256::digest(serde_json::json!([mailbox, self.to, self.cc, self.bcc, self.subject, self.text, files]).to_string()).into()
    }

    pub fn ready(&self, from: &Person, contents: Vec<Content>) -> Result<Ready> {
        let (to, cc, bcc) = (people(&self.to)?, people(&self.cc)?, people(&self.bcc)?);
        let everybody: Vec<&Person> = to.iter().chain(&cc).chain(&bcc).collect();
        if everybody.is_empty() {
            return Err(fail(StatusCode::BAD_REQUEST, "NO_RECIPIENT", "Enter at least one recipient."));
        }
        if everybody.len() > MOST_PEOPLE {
            return Err(fail(StatusCode::BAD_REQUEST, "TOO_MANY_RECIPIENTS", format!("A mail can go to up to {MOST_PEOPLE} people.")));
        }
        let parse = |address: &str| address.parse::<lettre::Address>().map_err(|_| invalid("Enter a valid email address."));
        let envelope = Envelope::new(Some(parse(&from.1)?), everybody.iter().map(|p| parse(&p.1)).collect::<Result<_>>()?).map_err(|_| invalid("Enter a valid email address."))?;
        let mail = self.build(from, &to, &cc, contents).write_to_vec().map_err(crate::error::internal)?;
        let mut copy = Vec::new();
        if !bcc.is_empty() {
            copy.extend_from_slice(b"Bcc: ");
            list(&bcc).write_header(&mut copy, 5).map_err(crate::error::internal)?;
        }
        copy.extend_from_slice(&mail);
        Ok(Ready { envelope, mail, copy })
    }
}

fn ids(value: &HeaderValue<'_>) -> Vec<String> {
    match value {
        HeaderValue::Text(one) => message_id(one).into_iter().collect(),
        HeaderValue::TextList(all) => all.iter().filter_map(|i| message_id(i)).collect(),
        _ => Vec::new(),
    }
}

/// The last ones of a conversation. A hostile mail names millions.
pub fn references(message: &Message<'_>) -> Vec<String> {
    let mut all = ids(message.references());
    all.drain(..all.len().saturating_sub(50));
    all
}

fn typed(people: Vec<view::Party>) -> String {
    people
        .into_iter()
        .map(|p| match (p.name.replace('"', ""), p.address) {
            (name, address) if name.is_empty() => address,
            (name, address) if name.contains([',', ';', '<', '>']) => format!("\"{name}\" <{address}>"),
            (name, address) => format!("{name} <{address}>"),
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn state(message: &Message<'_>) -> Option<State> {
    let coded: String = message.header_raw(STATE)?.split_whitespace().collect();
    serde_json::from_slice(&STANDARD.decode(coded).ok()?).ok()
}

/// Which form wrote this draft last. `head`: the lines of the mail with the name `STATE`
pub fn written_by(head: &[u8]) -> Option<Uuid> {
    state(&view::parse(head)?)?.form
}

/// A draft as it was left, also one of another program.
pub fn reopen(message: &Message<'_>, place: &Place) -> Letter {
    let state = state(message);
    let own = state.is_some();
    let id = message.message_id().and_then(|m| m.split('@').next()).and_then(|m| m.parse::<Uuid>().ok()).filter(|_| own);
    let inside = view::enclosures(message, false).0.into_iter().map(|e| Attached { file: None, mail: Some(place.clone()), part: Some(e.part), name: e.name, size: e.size as u64 });
    let state = state.unwrap_or_else(|| State { to: typed(view::parties(message.to())), cc: typed(view::parties(message.cc())), bcc: typed(view::parties(message.bcc())), ..State::default() });
    let mut text = view::plain(message);
    if own {
        // One line end belongs to the form of a mail
        text = text.strip_suffix('\n').map(str::to_owned).unwrap_or(text);
    }
    Letter {
        id: id.unwrap_or_else(Uuid::new_v4),
        to: state.to,
        cc: state.cc,
        bcc: state.bcc,
        subject: message.subject().map(view::line).unwrap_or_default(),
        text,
        attachments: inside.chain(state.attachments).collect(),
        in_reply_to: ids(message.in_reply_to()).into_iter().next(),
        references: references(message),
        answers: state.answers,
        replaces: id.is_none().then(|| place.clone()),
        form: None,
        known: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn letter() -> Letter {
        Letter { id: Uuid::new_v4(), to: "Änne, \"B, C\" <b@example.com>, half".into(), subject: "Grüße".into(), text: "Hallo\n.\nEnde\n\n  ".into(), ..Letter::default() }
    }

    #[test]
    fn a_conversation_has_an_end() {
        let raw = format!("References: {}<last@x>\r\n\r\nHi", "<a@x> ".repeat(5000));
        let found = references(&view::parse(raw.as_bytes()).unwrap());
        assert_eq!((found.len(), found.last().map(String::as_str)), (50, Some("last@x")));
    }
    fn me() -> Person {
        (Some("Ich, selbst".into()), "me@example.com".into())
    }
    fn place() -> Place {
        Place { folder: "Drafts".into(), validity: 1, uid: 2 }
    }

    #[test]
    fn reads_recipients() {
        let found = people("Anna Example <anna@example.com>, \"Last, First\" <b@example.com>; c@example.com,, C@example.com\n").unwrap();
        assert_eq!(found, [(Some("Anna Example".into()), "anna@example.com".into()), (Some("Last, First".into()), "b@example.com".into()), (None, "c@example.com".into())]);
        for bad in ["anna", "a@b@c", "<a@example.com", "a@example.com b@example.com", "x <a@example.com>\r\nBcc: z@example.com"] {
            assert!(people(bad).is_err(), "{bad}");
        }
        assert!(people(" ").unwrap().is_empty());
    }

    #[test]
    fn a_draft_comes_back_as_it_was() {
        let file = Attached { file: Some(Uuid::new_v4()), mail: None, part: None, name: "x.pdf".into(), size: 5 };
        let mut before = letter();
        before.references = vec!["1@x".into(), "2@x".into()];
        before.in_reply_to = Some("2@x".into());
        before.answers = Some(place());
        let before = before.checked().unwrap();
        let raw = before.draft(&me(), vec![Content { name: "über.txt".into(), kind: "text/plain".into(), bytes: b"\xff\n".to_vec() }], vec![file.clone()]).unwrap();
        let message = view::parse(&raw).unwrap();
        let after = reopen(&message, &place());
        assert_eq!((after.id, &after.to, &after.subject, &after.text), (before.id, &before.to, &before.subject, &before.text));
        assert_eq!((after.in_reply_to, after.references, after.answers, after.replaces), (Some("2@x".into()), before.references, before.answers, None));
        assert_eq!(after.attachments.len(), 2);
        assert_eq!((after.attachments[0].name.as_str(), after.attachments[0].part.is_some()), ("über.txt", true));
        assert_eq!(after.attachments[1], file);
        assert_eq!(view::piece(&message, after.attachments[0].part.unwrap()).unwrap().bytes, b"\xff\n");
    }

    #[test]
    fn hidden_recipients_stay_hidden() {
        let mut l = letter();
        l.to = "a@example.com".into();
        l.bcc = "Secret <s@example.com>".into();
        let ready = l.checked().unwrap().ready(&me(), vec![]).unwrap();
        assert_eq!(ready.envelope.to().len(), 2);
        assert!(!String::from_utf8_lossy(&ready.mail).contains("s@example.com"));
        let copy = view::parse(&ready.copy).unwrap();
        assert_eq!(view::parties(copy.bcc())[0].address, "s@example.com");
        assert_eq!(view::parties(copy.from())[0], view::Party { name: "Ich, selbst".into(), address: "me@example.com".into() });
    }

    #[test]
    fn nothing_typed_becomes_a_header() {
        let mut l = letter();
        l.to = "a@example.com".into();
        l.subject = "x\r\nBcc: z@example.com".into();
        l.in_reply_to = Some("x>\r\nBcc: z@example.com".into());
        l.attachments = vec![];
        let ready = l.checked().unwrap().ready(&(Some("N\r\nBcc: z@example.com".into()), "me@example.com".into()), vec![Content { name: "a\r\nBcc: z@example.com".into(), kind: "text/plain".into(), bytes: vec![] }]).unwrap();
        let mail = view::parse(&ready.mail).unwrap();
        assert!(mail.bcc().is_none(), "{}", String::from_utf8_lossy(&ready.mail));
        assert!(!String::from_utf8_lossy(&ready.mail).lines().any(|line| line.starts_with("Bcc")));
    }
}
