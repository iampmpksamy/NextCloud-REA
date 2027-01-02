//! The open line of a page. The server tells there what has just happened; nothing is stored because of it.
//! Browsers cannot put a header on a line, so the page first gets a ticket with a normal request, which is protected like
//! every other one, and shows it when it opens the line. In the address it would end up in logs. The ticket is
//! read, not made with a write, because an open page is no sign that somebody is using it; foreign pages cannot read it.

use super::{App, Talk, Who};
use crate::error::{fail, Result};
use crate::who::Person;
use axum::body::Bytes;
use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::Response;
use axum::Json;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use uuid::Uuid;

const TICKET_LASTS: Duration = Duration::from_secs(30);
const MOST_TICKETS: usize = 50;
/// Tabs and devices of one person
const MOST_LINES: usize = 50;
/// What may wait for one page. One that reads more slowly is cut off, and then asks for what it has missed.
const WAITING: usize = 200;
const LARGEST: usize = 64 * 1024;
/// So much a page may say in such a time
const MOST_SAID: usize = 400;
const SAID_IN: Duration = Duration::from_secs(10);
/// Said by a page when its person signs out there or changes to another account
const SIGNED_OUT: u16 = 4000;
const PING: Duration = Duration::from_secs(25);
/// Loading a page anew takes a moment. Nobody needs to see that as coming and going.
const AWAY_AFTER: Duration = Duration::from_secs(8);

struct Ticket {
    person: Person,
    headers: HeaderMap,
    until: Instant,
}
struct Line {
    id: Uuid,
    to: mpsc::Sender<Utf8Bytes>,
}

#[derive(Default)]
pub struct Hub {
    tickets: Mutex<HashMap<String, Ticket>>,
    lines: Mutex<HashMap<Uuid, Vec<Line>>>,
}

impl Hub {
    fn give(&self, person: Person, headers: HeaderMap) -> Option<String> {
        let mut tickets = self.tickets.lock().expect("tickets");
        let now = Instant::now();
        tickets.retain(|_, t| t.until > now);
        if tickets.values().filter(|t| t.person.user_id == person.user_id).count() >= MOST_TICKETS {
            return None;
        }
        // 244 random bits
        let name = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        tickets.insert(name.clone(), Ticket { person, headers, until: now + TICKET_LASTS });
        Some(name)
    }
    /// Opens one line, once.
    fn take(&self, name: &str) -> Option<Ticket> {
        self.tickets.lock().expect("tickets").remove(name).filter(|t| t.until > Instant::now())
    }

    /// The second value: nobody else of this person was there.
    fn join(&self, user: Uuid, id: Uuid) -> Option<(mpsc::Receiver<Utf8Bytes>, bool)> {
        let mut lines = self.lines.lock().expect("lines");
        let own = lines.entry(user).or_default();
        if own.len() >= MOST_LINES {
            return None;
        }
        let (to, from) = mpsc::channel(WAITING);
        own.push(Line { id, to });
        Some((from, own.len() == 1))
    }
    fn part(&self, user: Uuid, id: Uuid) {
        let mut lines = self.lines.lock().expect("lines");
        if let Some(own) = lines.get_mut(&user) {
            own.retain(|l| l.id != id);
            if own.is_empty() {
                lines.remove(&user);
            }
        }
    }
    pub fn is_there(&self, user: Uuid) -> bool {
        self.lines.lock().expect("lines").contains_key(&user)
    }
    pub fn has(&self, user: Uuid, line: Uuid) -> bool {
        self.lines.lock().expect("lines").get(&user).is_some_and(|own| own.iter().any(|l| l.id == line))
    }
    /// To one page only. If it reads too slowly it is cut off, as in `send`, and then it connects its calls anew.
    pub fn send_line(&self, user: Uuid, line: Uuid, what: &Value) {
        let mut lines = self.lines.lock().expect("lines");
        if let Some(own) = lines.get_mut(&user) {
            own.retain_mut(|l| l.id != line || l.to.try_send(Utf8Bytes::from(what.to_string())).is_ok());
            if own.is_empty() {
                lines.remove(&user);
            }
        }
    }
    pub fn send(&self, people: &[Uuid], what: &Value) {
        let text = Utf8Bytes::from(what.to_string());
        let mut lines = self.lines.lock().expect("lines");
        for user in people {
            if let Some(own) = lines.get_mut(user) {
                // Without its sender a line ends. The person counts as there until it has: see `part`.
                own.retain_mut(|l| l.to.try_send(text.clone()).is_ok());
                if own.is_empty() {
                    lines.remove(user);
                }
            }
        }
    }
}

pub async fn ticket(State(talk): App, Who(person, headers): Who) -> Result<Json<Value>> {
    let ticket = talk.hub.give(person, headers).ok_or_else(|| fail(StatusCode::TOO_MANY_REQUESTS, "TOO_MANY", "Too many at once. Try again in a moment."))?;
    Ok(Json(json!({ "ticket": ticket })))
}

/// The ticket comes as a name of a protocol, the only thing that a page can say before the line is open. So nobody else
/// ever gets one, and strangers cannot take the place of others.
const PROTOCOL: &str = "dainas-talk";

pub async fn open(State(talk): App, headers: HeaderMap, upgrade: WebSocketUpgrade) -> Result<Response> {
    let said = headers.get_all("sec-websocket-protocol").iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(',')).map(str::trim);
    let ticket = said.filter(|name| *name != PROTOCOL).find_map(|name| talk.hub.take(name));
    // The page gets another ticket, and learns there if it is signed out
    let ticket = ticket.ok_or_else(|| fail(StatusCode::UNAUTHORIZED, "TICKET_REQUIRED", "This line can only be opened with a ticket."))?;
    Ok(upgrade.protocols([PROTOCOL]).max_message_size(LARGEST).max_frame_size(LARGEST).on_upgrade(move |socket| serve(talk, socket, ticket)))
}

async fn end(mut socket: WebSocket, code: u16) {
    let _ = socket.send(Message::Close(Some(CloseFrame { code, reason: Utf8Bytes::default() }))).await;
}

async fn serve(talk: Arc<Talk>, mut socket: WebSocket, ticket: Ticket) {
    let Ticket { person, mut headers, .. } = ticket;
    let (user, id) = (person.user_id, Uuid::new_v4());
    let Some((mut from, came)) = talk.hub.join(user, id) else { return end(socket, 4429).await };
    if came {
        talk.tell_presence(user, true).await;
    }
    // An open page is no sign that somebody is using it
    headers.insert("x-quiet", HeaderValue::from_static("1"));
    let code = converse(&talk, &mut socket, &mut from, (user, id), &headers).await;
    talk.hub.part(user, id);
    talk.line_ended(user, id, code == 4401 || code == SIGNED_OUT).await;
    tokio::spawn(async move {
        tokio::time::sleep(AWAY_AFTER).await;
        if !talk.hub.is_there(user) {
            talk.tell_presence(user, false).await;
        }
    });
    end(socket, code).await;
}

async fn converse(talk: &Talk, socket: &mut WebSocket, from: &mut mpsc::Receiver<Utf8Bytes>, (user, line): (Uuid, Uuid), headers: &HeaderMap) -> u16 {
    if socket.send(Message::Text(json!({ "type": "ready", "line": line }).to_string().into())).await.is_err() {
        return 1000;
    }
    let mut ping = tokio::time::interval(PING);
    ping.reset();
    let mut check = tokio::time::interval(talk.check);
    check.reset();
    let mut heard = Instant::now();
    // Who begins a call says much at once. Nobody says so much all the time.
    let (mut said, mut counted) = (0, Instant::now());
    loop {
        let out = tokio::select! {
            what = from.recv() => match what {
                Some(text) => Message::Text(text),
                // Too slow: it begins again
                None => return 4408,
            },
            what = socket.recv() => match what {
                Some(Ok(Message::Close(Some(frame)))) if frame.code == SIGNED_OUT => return SIGNED_OUT,
                Some(Ok(Message::Close(_)) | Err(_)) | None => return 1000,
                Some(Ok(what)) => {
                    heard = Instant::now();
                    if let Message::Text(text) = what {
                        if counted.elapsed() > SAID_IN {
                            (said, counted) = (0, heard);
                        }
                        said += 1;
                        if said > MOST_SAID {
                            return 4408;
                        }
                        talk.said(line, &text).await;
                    }
                    continue;
                }
            },
            _ = ping.tick() => {
                if heard.elapsed() > PING * 3 {
                    return 4408;
                }
                // The browser answers the first one, and shows only the second one to the page. That one can then tell a quiet
                // line from one that died without a word.
                if !matches!(tokio::time::timeout(Duration::from_secs(20), socket.send(Message::Ping(Bytes::new()))).await, Ok(Ok(()))) {
                    return 1000;
                }
                Message::Text(Utf8Bytes::from_static(r#"{"type":"alive"}"#))
            }
            _ = check.tick() => {
                match talk.api.person(&Method::GET, headers).await {
                    Ok(person) if person.user_id == user => continue,
                    // If the API does not answer, or only has too much to do, nobody has signed out
                    Err(err) if !err.status.is_client_error() || err.status == StatusCode::TOO_MANY_REQUESTS => continue,
                    _ => return 4401,
                }
            }
        };
        // A page that takes nothing any more must not hold this for ever
        if !matches!(tokio::time::timeout(Duration::from_secs(20), socket.send(out)).await, Ok(Ok(()))) {
            return 1000;
        }
    }
}

impl Talk {
    /// To everybody who shares a conversation with this person in which something was written, and to nobody else.
    async fn tell_presence(&self, user: Uuid, online: bool) {
        let ask = async {
            let rows = self.client().await?.query("SELECT DISTINCT o.user_id FROM talk_members m JOIN talk_members o ON o.room_id = m.room_id AND o.user_id <> m.user_id JOIN talk_rooms r ON r.id = m.room_id AND r.clock > 0 WHERE m.user_id = $1", &[&user]).await?;
            Ok::<_, crate::error::Failure>(rows.iter().map(|r| r.get(0)).collect::<Vec<Uuid>>())
        };
        // Why not is in the log. Whoever loads the page sees it then.
        if let Ok(people) = ask.await {
            self.tell(&people, &json!({ "type": "online", "person": user, "online": online }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn person(id: Uuid) -> Person {
        Person { user_id: id, kind: "web".into(), session_id: Uuid::new_v4(), address: None }
    }

    #[test]
    fn a_ticket_opens_one_line() {
        let hub = Hub::default();
        let user = Uuid::new_v4();
        let ticket = hub.give(person(user), HeaderMap::new()).unwrap();
        assert!(hub.take("").is_none());
        assert_eq!(hub.take(&ticket).unwrap().person.user_id, user);
        assert!(hub.take(&ticket).is_none());
        let late = hub.give(person(user), HeaderMap::new()).unwrap();
        hub.tickets.lock().unwrap().get_mut(&late).unwrap().until = Instant::now();
        assert!(hub.take(&late).is_none());
    }

    #[test]
    fn a_page_that_does_not_read_is_cut_off() {
        let hub = Hub::default();
        let (user, slow, quick) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let (mut from, first) = hub.join(user, slow).unwrap();
        let (mut reads, second) = hub.join(user, quick).unwrap();
        assert!(first && !second);
        for n in 0..=WAITING {
            hub.send(&[user, Uuid::new_v4()], &json!(n));
            assert_eq!(reads.try_recv().unwrap().as_str(), n.to_string());
        }
        let mut got = 0;
        while from.try_recv().is_ok() {
            got += 1;
        }
        assert_eq!((got, from.is_closed()), (WAITING, true));
        assert!(hub.is_there(user));
        hub.part(user, quick);
        assert!(!hub.is_there(user));
    }
}
