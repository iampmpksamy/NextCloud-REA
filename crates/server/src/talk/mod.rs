//! Talk: conversations of two people and of groups. A conversation belongs to the people in it. Everything is stored with
//! plain requests, so a message is either stored or the page knows that it is not. The open line (`line`) only tells
//! the others at once; whoever was away asks for what has changed. See docs/TALK.md.

pub mod call;
pub mod line;

use crate::config::Turn;
use crate::error::{fail, internal, invalid, Failure, Result};
use crate::who::{shown, Api, Person};
use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{FromRequestParts, Path, Query, Request, State};
use axum::http::{request::Parts, HeaderMap, Method, StatusCode};
use axum::middleware::{from_fn, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use deadpool_postgres::{GenericClient, Object, Pool, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio_postgres::Row;
use uuid::Uuid;

/// Everybody gets every message, so this also limits what one message sets in motion
const MOST_PEOPLE: usize = 100;
const MOST_ROOMS: i64 = 500;
const NAME: usize = 100;
const LONGEST_MEETING: i64 = 24 * 3600;
const TEXT: usize = 10_000;
/// Messages in one answer
const PAGE: i64 = 50;
/// Whoever has missed more begins with the newest page again
const MOST_MISSED: i64 = 300;
/// More are shown as "99+"
const MOST_UNREAD: i64 = 100;

pub struct Talk {
    db: Pool,
    api: Arc<Api>,
    hub: line::Hub,
    calls: call::Calls,
    /// How often an open line is asked about at the API. Shorter only in tests.
    check: Duration,
    /// How long a call rings. Shorter only in tests.
    rings: Duration,
    /// And how long it waits for a page that has lost its line
    away: Duration,
    /// When this program started
    started: std::time::Instant,
    turn: Option<Turn>,
}

pub struct Who(Person, HeaderMap);

impl FromRequestParts<Arc<Talk>> for Who {
    type Rejection = Failure;

    async fn from_request_parts(parts: &mut Parts, talk: &Arc<Talk>) -> Result<Self> {
        let person = talk.api.person(&parts.method, &parts.headers).await?;
        // A sync app was let in for the files
        if person.kind != "web" {
            return Err(fail(StatusCode::FORBIDDEN, "BROWSER_ONLY", "Do this in the browser."));
        }
        Ok(Self(person, shown(&parts.headers)))
    }
}

type App = State<Arc<Talk>>;
type Body<T> = std::result::Result<Json<T>, JsonRejection>;
type Id<T = Uuid> = std::result::Result<Path<T>, PathRejection>;
type Asked<T> = std::result::Result<Query<T>, QueryRejection>;

pub fn routes(db: Pool, api: Arc<Api>, check: Duration, rings: Duration, away: Duration, turn: Option<Turn>) -> Router {
    Router::new()
        .route("/rooms", get(rooms).post(create))
        .route("/rooms/{id}", get(room).patch(rename).delete(remove))
        .route("/rooms/{id}/people", post(add_people))
        .route("/rooms/{id}/people/{person}", delete(remove_person))
        .route("/rooms/{id}/messages", get(messages).post(send))
        .route("/rooms/{id}/messages/{message}", delete(remove_message))
        .route("/rooms/{id}/seen", put(seen))
        .route("/rooms/{id}/call", post(call::join))
        .route("/rooms/{id}/call/decline", post(call::decline))
        .route("/rooms/{id}/call/people/{peer}", delete(call::leave))
        .route("/calls", get(call::all))
        .route("/ticket", get(line::ticket))
        .route("/signaling", get(line::open))
        .layer(from_fn(finish))
        .with_state(Arc::new(Talk { db, api, hub: line::Hub::default(), calls: call::Calls::default(), check, rings, away, started: std::time::Instant::now(), turn }))
}

/// A page that goes away stops what it has asked for. Here it goes on, so that nothing is stored without telling the others.
async fn finish(request: Request, next: Next) -> Response {
    tokio::spawn(next.run(request)).await.unwrap_or_else(|err| internal(format!("Stopped: {err}")).into_response())
}

fn gone() -> Failure {
    fail(StatusCode::NOT_FOUND, "NOT_FOUND", "This conversation does not exist, or you are not in it.")
}
fn no_message() -> Failure {
    fail(StatusCode::NOT_FOUND, "MESSAGE_NOT_FOUND", "This message does not exist.")
}
fn body<T>(body: Body<T>) -> Result<T> {
    // What the library says can repeat what was sent
    Ok(body.map_err(|err| if err.status() == StatusCode::PAYLOAD_TOO_LARGE { fail(StatusCode::PAYLOAD_TOO_LARGE, "TOO_LARGE", "This is too large.") } else { invalid("body: Not as expected") })?.0)
}
fn asked<T>(query: Asked<T>) -> Result<T> {
    Ok(query.map_err(|_| invalid("query: Not as expected"))?.0)
}
fn name_of(text: &str) -> Result<String> {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return Err(invalid("Enter a name or title."));
    }
    if text.chars().count() > NAME || text.chars().any(char::is_control) {
        return Err(invalid(format!("A name or title may have up to {NAME} characters, without special ones.")));
    }
    Ok(text)
}
/// Without empty lines around it. Empty is fine here; a message then needs a file.
fn text_of(text: &str) -> Result<String> {
    // Some programs put signs into what is copied that nobody sees. Those that begin a new line do so here too.
    let text: String = text
        .replace("\r\n", "\n")
        .chars()
        .map(|c| if matches!(c, '\r' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}') { '\n' } else { c })
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect();
    let text = text.trim_matches('\n').trim_end();
    let text = if text.trim().is_empty() { "" } else { text };
    if text.chars().count() > TEXT {
        return Err(fail(StatusCode::BAD_REQUEST, "TOO_LONG", format!("A message may have up to {TEXT} characters.")));
    }
    Ok(text.to_owned())
}
/// When a meeting begins and ends. One that is over cannot be planned.
fn times_of(times: &Times) -> Result<(i64, i64)> {
    let (Some(start), Some(end)) = (crate::time::read(&times.start), crate::time::read(&times.end)) else {
        return Err(invalid("Enter when it starts and ends."));
    };
    if end <= start {
        return Err(invalid("The end is before the start."));
    }
    if end - start > LONGEST_MEETING {
        return Err(invalid("A meeting can take up to 24 hours."));
    }
    let now = crate::time::now();
    if end <= now || start > now + 5 * 366 * 86_400 {
        return Err(invalid("Choose a time that is still to come, within five years."));
    }
    Ok((start, end))
}
fn pair(a: Uuid, b: Uuid) -> String {
    format!("{} {}", a.min(b), a.max(b))
}

// ── What pages see ──

#[derive(Serialize, Clone)]
struct Somebody {
    id: Uuid,
    name: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Member {
    id: Uuid,
    name: String,
    manages: bool,
    /// The number of the last message that this person has seen
    seen: i64,
    online: bool,
}
#[derive(Serialize)]
struct File {
    id: Uuid,
    name: String,
}
/// In UTC, as JavaScript writes it
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Times {
    start: String,
    end: String,
}
#[derive(Serialize)]
struct Message {
    id: Uuid,
    number: i64,
    mark: i64,
    /// `text`, `meeting` with its title as the text, or what happened: `made`, `added`, `left`, `removed`, `named`, `call` (with its seconds), `missed`
    kind: String,
    /// Nobody: the account is gone
    from: Option<Somebody>,
    about: Option<Somebody>,
    text: String,
    file: Option<File>,
    /// Of a planned meeting
    meeting: Option<Times>,
    at: String,
    deleted: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    id: Uuid,
    group: bool,
    /// Of a group, or of the other person
    name: String,
    /// The other one of two
    online: bool,
    unread: i64,
    last: Option<Message>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Room {
    id: Uuid,
    group: bool,
    name: String,
    manages: bool,
    /// False: the other one of two is not there any more
    active: bool,
    people: Vec<Member>,
    /// The next one that is planned, or the one that goes on now
    meeting: Option<Message>,
}
#[derive(Serialize)]
struct Page {
    items: Vec<Message>,
    /// There are older ones
    more: bool,
    /// The newest state that this answer knows of
    mark: i64,
    /// Too much has changed. The answer is the newest page, and what the page had before is to be forgotten.
    anew: bool,
}

const MESSAGE: &str = "x.id, x.number, x.mark, x.kind, f.id, f.display_name, a.id, a.display_name, x.text, x.file_id, x.file_name,
  to_char(x.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), x.deleted_at IS NOT NULL,
  to_char(x.meets_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), to_char(x.meets_until AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')";
const PEOPLE_OF_IT: &str = "LEFT JOIN users f ON f.id = x.user_id LEFT JOIN users a ON a.id = x.about";
/// `$1` is the person
const MINE: &str = "FROM talk_rooms r JOIN talk_members m ON m.room_id = r.id AND m.user_id = $1 JOIN users me ON me.id = m.user_id AND me.disabled_at IS NULL";
/// Whether `m` manages the group. If nobody is left who was given that, it is whoever was there first.
const MANAGES: &str = "(r.name IS NOT NULL AND m.user_id IS NOT DISTINCT FROM (CASE WHEN m.manages THEN m.user_id ELSE
  (SELECT f.user_id FROM talk_members f JOIN users u ON u.id = f.user_id AND u.disabled_at IS NULL WHERE f.room_id = r.id ORDER BY f.manages DESC, f.joined_at, f.user_id LIMIT 1) END))";
/// What is left of a person whose account was removed
const NOBODY: &str = "Removed account";

/// `from`: where its columns begin
fn message(r: &Row, from: usize) -> Message {
    let somebody = |at: usize| r.get::<_, Option<Uuid>>(from + at).map(|id| Somebody { id, name: r.get(from + at + 1) });
    Message {
        id: r.get(from),
        number: r.get(from + 1),
        mark: r.get(from + 2),
        kind: r.get(from + 3),
        from: somebody(4),
        about: somebody(6),
        text: r.get(from + 8),
        file: r.get::<_, Option<Uuid>>(from + 9).map(|id| File { id, name: r.get(from + 10) }),
        at: r.get(from + 11),
        deleted: r.get(from + 12),
        meeting: r.get::<_, Option<String>>(from + 13).map(|start| Times { start, end: r.get(from + 14) }),
    }
}

impl Talk {
    async fn client(&self) -> Result<Object> {
        Ok(self.db.get().await?)
    }

    async fn read(&self, db: &impl GenericClient, user: Uuid, id: Uuid) -> Result<Room> {
        let row = db.query_opt(&format!("SELECT r.name, {MANAGES}, r.clock > 0 {MINE} WHERE r.id = $2"), &[&user, &id]).await?.ok_or_else(gone)?;
        // Before the first message the other one knows of nothing, and is not watched either
        let begun: bool = row.get(2);
        let people: Vec<Member> = db
            .query(
                &format!("SELECT u.id, u.display_name, {MANAGES}, m.seen FROM talk_rooms r JOIN talk_members m ON m.room_id = r.id JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL WHERE r.id = $1 ORDER BY LOWER(u.display_name), u.id"),
                &[&id],
            )
            .await?
            .iter()
            .map(|r| Member { id: r.get(0), name: r.get(1), manages: r.get(2), seen: r.get(3), online: begun && self.hub.is_there(r.get(0)) })
            .collect();
        let meeting = db
            .query_opt(
                &format!(
                    "SELECT {MESSAGE} FROM talk_messages x JOIN talk_members m ON m.room_id = x.room_id AND m.user_id = $2 AND m.since <= x.number {PEOPLE_OF_IT}
                     WHERE x.room_id = $1 AND x.kind = 'meeting' AND x.meets_until > NOW() AND x.deleted_at IS NULL ORDER BY x.meets_at, x.number LIMIT 1"
                ),
                &[&id, &user],
            )
            .await?
            .map(|r| message(&r, 0));
        let name: Option<String> = row.get(0);
        let other = people.iter().find(|p| p.id != user);
        Ok(Room {
            id,
            group: name.is_some(),
            active: name.is_some() || other.is_some(),
            name: match name {
                Some(name) => name,
                None => match other {
                    Some(other) => other.name.clone(),
                    None => self.absent(db, user, id).await?,
                },
            },
            manages: row.get(1),
            people,
            meeting,
        })
    }

    /// The other one of two, whose account was disabled or removed
    async fn absent(&self, db: &impl GenericClient, user: Uuid, id: Uuid) -> Result<String> {
        let row = db.query_opt("SELECT u.display_name FROM talk_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = $1 AND m.user_id <> $2", &[&id, &user]).await?;
        Ok(row.map_or_else(|| NOBODY.to_owned(), |r| r.get(0)))
    }

    /// Tells everybody in a conversation, each for themselves. Only after the change is stored.
    fn tell(&self, people: &[Uuid], what: &Value) {
        self.hub.send(people, what);
    }
}

/// Holds a conversation until the end, so that its messages have one order. The membership is held too: whoever is removed
/// at this moment cannot write anything afterwards.
async fn hold(tx: &Transaction<'_>, user: Uuid, id: Uuid) -> Result<Held> {
    let row = tx.query_opt(&format!("SELECT r.name IS NOT NULL, {MANAGES} {MINE} WHERE r.id = $2 FOR NO KEY UPDATE OF r FOR SHARE OF m"), &[&user, &id]).await?.ok_or_else(gone)?;
    Ok(Held { group: row.get(0), manages: row.get(1) })
}
struct Held {
    group: bool,
    manages: bool,
}
impl Held {
    fn must_be_group(&self) -> Result<()> {
        if self.group { Ok(()) } else { Err(fail(StatusCode::CONFLICT, "NOT_A_GROUP", "This is a conversation of two people. Make a group for more.")) }
    }
    fn must_manage(&self) -> Result<()> {
        self.must_be_group()?;
        if self.manages { Ok(()) } else { Err(fail(StatusCode::FORBIDDEN, "MANAGERS_ONLY", "Only those who manage this group can do this.")) }
    }
}

async fn tick(tx: &Transaction<'_>, room: Uuid) -> Result<i64> {
    Ok(tx.query_one("UPDATE talk_rooms SET clock = clock + 1 WHERE id = $1 RETURNING clock", &[&room]).await?.get(0))
}

struct Draft<'a> {
    id: Uuid,
    kind: &'a str,
    about: Option<Uuid>,
    text: &'a str,
    file: Option<(Uuid, String)>,
    meets: Option<(i64, i64)>,
}

/// The conversation must be held.
async fn write(tx: &Transaction<'_>, room: Uuid, user: Uuid, draft: Draft<'_>) -> Result<Message> {
    let number = tick(tx, room).await?;
    let (file, file_name) = draft.file.unzip();
    let (starts, ends) = draft.meets.unzip();
    tx.execute(
        "INSERT INTO talk_messages (room_id, number, mark, id, kind, user_id, about, text, file_id, file_name, meets_at, meets_until)
         VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, to_timestamp($10::bigint), to_timestamp($11::bigint))",
        &[&room, &number, &draft.id, &draft.kind, &user, &draft.about, &draft.text, &file, &file_name, &starts, &ends],
    )
    .await?;
    // Of two people also the one who did not know of it yet, or had put it away
    tx.execute("UPDATE talk_members SET shown = TRUE WHERE room_id = $1 AND NOT shown", &[&room]).await?;
    // Whoever writes has read what was there. A call only ends by itself.
    let only_this = matches!(draft.kind, "call" | "missed");
    tx.execute("UPDATE talk_members SET seen = $3 WHERE room_id = $1 AND user_id = $2 AND (NOT $4 OR seen = $3::bigint - 1)", &[&room, &user, &number, &only_this]).await?;
    one(tx, room, number).await
}
async fn note(tx: &Transaction<'_>, room: Uuid, user: Uuid, kind: &str, about: Option<Uuid>, text: &str) -> Result<Message> {
    write(tx, room, user, Draft { id: Uuid::new_v4(), kind, about, text, file: None, meets: None }).await
}
async fn one(db: &impl GenericClient, room: Uuid, number: i64) -> Result<Message> {
    Ok(message(&db.query_one(&format!("SELECT {MESSAGE} FROM talk_messages x {PEOPLE_OF_IT} WHERE x.room_id = $1 AND x.number = $2"), &[&room, &number]).await?, 0))
}
/// Those who may see this message
async fn people_of(db: &impl GenericClient, room: Uuid, number: i64) -> Result<Vec<Uuid>> {
    Ok(db.query("SELECT user_id FROM talk_members WHERE room_id = $1 AND since <= $2", &[&room, &number]).await?.iter().map(|r| r.get(0)).collect())
}
fn news(room: Uuid, message: &Message) -> Value {
    json!({ "type": "message", "room": room, "message": message })
}
fn changed(room: Uuid) -> Value {
    json!({ "type": "room", "room": room })
}

// ── Conversations ──

async fn rooms(State(talk): App, Who(who, _): Who) -> Result<Json<Value>> {
    let rows = talk
        .client()
        .await?
        .query(
            &format!(
                "SELECT r.id, r.name IS NOT NULL, COALESCE(r.name, o.display_name, '{NOBODY}'), CASE WHEN r.name IS NULL AND o.disabled_at IS NULL THEN o.id END,
                   (SELECT COUNT(*) FROM (SELECT 1 FROM talk_messages n WHERE n.room_id = r.id AND n.number > m.seen AND n.number >= m.since AND n.kind IN ('text', 'meeting', 'cancelled', 'missed') AND n.deleted_at IS NULL
                      AND n.user_id IS DISTINCT FROM $1 LIMIT {MOST_UNREAD}) n), x.id IS NOT NULL, {MESSAGE}
                 {MINE}
                 LEFT JOIN talk_members p ON r.name IS NULL AND p.room_id = r.id AND p.user_id <> $1 LEFT JOIN users o ON o.id = p.user_id
                 LEFT JOIN LATERAL (SELECT * FROM talk_messages l WHERE l.room_id = r.id AND l.number >= m.since ORDER BY l.number DESC LIMIT 1) x ON TRUE {PEOPLE_OF_IT}
                 WHERE m.shown
                 ORDER BY COALESCE(x.created_at, r.created_at) DESC, r.id"
            ),
            &[&who.user_id],
        )
        .await?;
    let items: Vec<Listed> = rows
        .iter()
        .map(|r| Listed {
            id: r.get(0),
            group: r.get(1),
            name: r.get(2),
            online: r.get(5) && r.get::<_, Option<Uuid>>(3).is_some_and(|id| talk.hub.is_there(id)),
            unread: r.get(4),
            last: r.get::<_, bool>(5).then(|| message(r, 6)),
        })
        .collect();
    Ok(Json(json!({ "items": items })))
}

async fn room(State(talk): App, Who(who, _): Who, id: Id) -> Result<Json<Room>> {
    let id = id.map_err(|_| gone())?.0;
    Ok(Json(talk.read(&talk.client().await?, who.user_id, id).await?))
}

/// With one person, or a group with a name.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, untagged)]
enum New {
    Two { person: Uuid },
    Group { name: String, people: Vec<Uuid> },
}

async fn not_too_many(tx: &Transaction<'_>, people: &[Uuid]) -> Result<()> {
    let full = tx
        .query_opt("SELECT u.display_name FROM users u WHERE u.id = ANY($1) AND (SELECT COUNT(*) FROM talk_members m WHERE m.user_id = u.id AND m.shown) >= $2 LIMIT 1", &[&people, &MOST_ROOMS])
        .await?;
    match full {
        Some(row) => Err(fail(StatusCode::UNPROCESSABLE_ENTITY, "TOO_MANY", format!("{} is in {MOST_ROOMS} conversations already. Somebody has to leave some first.", row.get::<_, String>(0)))),
        None => Ok(()),
    }
}

/// Puts people into a group. Those who are in it already stay as they are. The answer: who is new.
async fn put_people(tx: &Transaction<'_>, room: Uuid, user: Uuid, people: &[Uuid], first: bool) -> Result<Vec<Message>> {
    let mut wanted = people.to_vec();
    wanted.sort_unstable();
    wanted.dedup();
    wanted.retain(|p| *p != user);
    if wanted.is_empty() {
        return Err(invalid("Choose at least one person."));
    }
    let there: Vec<Uuid> = tx.query("SELECT user_id FROM talk_members WHERE room_id = $1", &[&room]).await?.iter().map(|r| r.get(0)).collect();
    wanted.retain(|p| !there.contains(p));
    if there.len() + wanted.len() > MOST_PEOPLE {
        return Err(fail(StatusCode::UNPROCESSABLE_ENTITY, "TOO_MANY", format!("A group can have up to {MOST_PEOPLE} people.")));
    }
    let known = tx.query("SELECT id FROM users WHERE id = ANY($1) AND disabled_at IS NULL ORDER BY LOWER(display_name), id FOR KEY SHARE", &[&wanted]).await?;
    if known.len() != wanted.len() {
        return Err(fail(StatusCode::NOT_FOUND, "PERSON_NOT_FOUND", "One of these people does not exist any more."));
    }
    not_too_many(tx, &wanted).await?;
    let mut notes = Vec::new();
    for person in known.iter().map(|r| r.get::<_, Uuid>(0)) {
        // Of a new group everybody reads everything. Later ones begin with the line that says they were added.
        let since = if first { 1 } else { tx.query_one("SELECT clock + 1 FROM talk_rooms WHERE id = $1", &[&room]).await?.get::<_, i64>(0) };
        tx.execute("INSERT INTO talk_members (room_id, user_id, since, seen) VALUES ($1, $2, $3::bigint, $3::bigint - 1)", &[&room, &person, &since]).await?;
        if !first {
            notes.push(note(tx, room, user, "added", Some(person), "").await?);
        }
    }
    Ok(notes)
}

async fn create(State(talk): App, Who(who, _): Who, input: Body<New>) -> Result<Response> {
    let input = body(input)?;
    let mut client = talk.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    let id = Uuid::new_v4();
    let mut status = StatusCode::CREATED;
    let (room, people) = match input {
        New::Two { person } => {
            if person == who.user_id {
                return Err(invalid("Choose somebody else."));
            }
            tx.query_opt("SELECT 1 FROM users WHERE id = $1 AND disabled_at IS NULL FOR KEY SHARE", &[&person]).await?.ok_or_else(|| fail(StatusCode::NOT_FOUND, "PERSON_NOT_FOUND", "This person does not exist any more."))?;
            let pair = pair(who.user_id, person);
            // Both may begin at the same moment. The second one waits here, and then finds the conversation.
            let made = tx.execute("INSERT INTO talk_rooms (id, pair) VALUES ($1, $2) ON CONFLICT (pair) DO NOTHING", &[&id, &pair]).await? == 1;
            let room: Uuid = tx.query_one("SELECT id FROM talk_rooms WHERE pair = $1", &[&pair]).await?.get(0);
            if made {
                not_too_many(&tx, &[who.user_id]).await?;
                // The other one hears of it with the first message
                tx.execute("INSERT INTO talk_members (room_id, user_id, shown) VALUES ($1, $2, TRUE), ($1, $3, FALSE)", &[&room, &who.user_id, &person]).await?;
            } else {
                tx.execute("UPDATE talk_members SET shown = TRUE WHERE room_id = $1 AND user_id = $2 AND NOT shown", &[&room, &who.user_id]).await?;
                status = StatusCode::OK;
            }
            (room, vec![who.user_id])
        }
        New::Group { name, people } => {
            let name = name_of(&name)?;
            not_too_many(&tx, &[who.user_id]).await?;
            tx.execute("INSERT INTO talk_rooms (id, name) VALUES ($1, $2)", &[&id, &name]).await?;
            tx.execute("INSERT INTO talk_members (room_id, user_id, manages) VALUES ($1, $2, TRUE)", &[&id, &who.user_id]).await?;
            put_people(&tx, id, who.user_id, &people, true).await?;
            note(&tx, id, who.user_id, "made", None, &name).await?;
            (id, people_of(&tx, id, 1).await?)
        }
    };
    let answer = talk.read(&tx, who.user_id, room).await?;
    tx.commit().await?;
    talk.tell(&people, &changed(room));
    Ok((status, Json(answer)).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Name {
    name: String,
}

async fn rename(State(talk): App, Who(who, _): Who, id: Id, input: Body<Name>) -> Result<Json<Room>> {
    let id = id.map_err(|_| gone())?.0;
    let name = name_of(&body(input)?.name)?;
    let mut client = talk.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    hold(&tx, who.user_id, id).await?.must_manage()?;
    let said = if tx.execute("UPDATE talk_rooms SET name = $2 WHERE id = $1 AND name <> $2", &[&id, &name]).await? == 1 {
        let said = note(&tx, id, who.user_id, "named", None, &name).await?;
        Some((people_of(&tx, id, said.number).await?, said))
    } else {
        None
    };
    let room = talk.read(&tx, who.user_id, id).await?;
    tx.commit().await?;
    if let Some((people, said)) = said {
        talk.tell(&people, &news(id, &said));
        talk.tell(&people, &changed(id));
    }
    Ok(Json(room))
}

/// A group, with everything that was written in it. There is no trash for it.
async fn remove(State(talk): App, Who(who, _): Who, id: Id) -> Result<StatusCode> {
    let id = id.map_err(|_| gone())?.0;
    let mut client = talk.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    hold(&tx, who.user_id, id).await?.must_manage()?;
    let people = people_of(&tx, id, i64::MAX).await?;
    tx.execute("DELETE FROM talk_rooms WHERE id = $1", &[&id]).await?;
    tx.commit().await?;
    talk.no_call(id);
    talk.tell(&people, &json!({ "type": "call", "room": id, "call": null, "why": "ended" }));
    talk.tell(&people, &changed(id));
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct People {
    people: Vec<Uuid>,
}

async fn add_people(State(talk): App, Who(who, _): Who, id: Id, input: Body<People>) -> Result<Json<Room>> {
    let id = id.map_err(|_| gone())?.0;
    let people = body(input)?.people;
    let mut client = talk.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    hold(&tx, who.user_id, id).await?.must_manage()?;
    let notes = put_people(&tx, id, who.user_id, &people, false).await?;
    let mut told = Vec::new();
    for said in notes {
        told.push((people_of(&tx, id, said.number).await?, said));
    }
    let everybody = people_of(&tx, id, i64::MAX).await?;
    let room = talk.read(&tx, who.user_id, id).await?;
    tx.commit().await?;
    for (people, said) in &told {
        talk.tell(people, &news(id, said));
    }
    if !told.is_empty() {
        talk.tell(&everybody, &changed(id));
    }
    Ok(Json(room))
}

/// Somebody leaves, or is removed by those who manage the group. A conversation of two is only put away, until the next message.
async fn remove_person(State(talk): App, Who(who, _): Who, path: Id<(Uuid, Uuid)>) -> Result<StatusCode> {
    let (id, person) = path.map_err(|_| gone())?.0;
    let mut client = talk.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    let held = hold(&tx, who.user_id, id).await?;
    let leaves = person == who.user_id;
    if leaves && !held.group {
        tx.execute("UPDATE talk_members SET shown = FALSE WHERE room_id = $1 AND user_id = $2", &[&id, &person]).await?;
        tx.commit().await?;
        talk.tell(&[person], &changed(id));
        return Ok(StatusCode::NO_CONTENT);
    }
    if !leaves {
        held.must_manage()?;
    }
    let before = people_of(&tx, id, i64::MAX).await?;
    // Somebody else did it a moment ago
    if !before.contains(&person) {
        return Ok(StatusCode::NO_CONTENT);
    }
    let said = note(&tx, id, who.user_id, if leaves { "left" } else { "removed" }, Some(person), "").await?;
    tx.execute("DELETE FROM talk_members WHERE room_id = $1 AND user_id = $2", &[&id, &person]).await?;
    let after = people_of(&tx, id, said.number).await?;
    if after.is_empty() {
        tx.execute("DELETE FROM talk_rooms WHERE id = $1", &[&id]).await?;
    }
    tx.commit().await?;
    talk.tell(&after, &news(id, &said));
    talk.tell(&before, &changed(id));
    talk.out_of_call(id, person).await;
    // Nobody who is out is told how it goes on
    talk.tell(&[person], &json!({ "type": "call", "room": id, "call": null, "why": "ended" }));
    Ok(StatusCode::NO_CONTENT)
}

// ── Messages ──

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Which {
    /// Older than this number
    before: Option<i64>,
    /// Whatever has changed after this mark
    since: Option<i64>,
}

async fn messages(State(talk): App, Who(who, _): Who, id: Id, query: Asked<Which>) -> Result<Json<Page>> {
    let id = id.map_err(|_| gone())?.0;
    let which = asked(query)?;
    let client = talk.client().await?;
    // The mark comes first: what is written in between is then told twice, and never not at all
    let row = client.query_opt(&format!("SELECT r.clock, m.since {MINE} WHERE r.id = $2"), &[&who.user_id, &id]).await?.ok_or_else(gone)?;
    let (mark, since): (i64, i64) = (row.get(0), row.get(1));
    if let Some(known) = which.since {
        let rows = client
            .query(
                &format!("SELECT {MESSAGE} FROM talk_messages x {PEOPLE_OF_IT} WHERE x.room_id = $1 AND x.number >= $2 AND x.mark > $3 ORDER BY x.mark LIMIT {}", MOST_MISSED + 1),
                &[&id, &since, &known],
            )
            .await?;
        // A mark from the future: the server was replaced by an older state of itself
        if known <= mark && i64::try_from(rows.len()).unwrap_or(i64::MAX) <= MOST_MISSED {
            return Ok(Json(Page { items: rows.iter().map(|r| message(r, 0)).collect(), more: false, mark, anew: false }));
        }
    }
    let rows = client
        .query(
            &format!("SELECT {MESSAGE} FROM talk_messages x {PEOPLE_OF_IT} WHERE x.room_id = $1 AND x.number >= $2 AND x.number < $3 ORDER BY x.number DESC LIMIT {}", PAGE + 1),
            &[&id, &since, &which.before.unwrap_or(i64::MAX)],
        )
        .await?;
    let most = usize::try_from(PAGE).unwrap_or(usize::MAX);
    let mut items: Vec<Message> = rows.iter().take(most).map(|r| message(r, 0)).collect();
    items.reverse();
    Ok(Json(Page { items, more: rows.len() > most, mark, anew: which.since.is_some() }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewMessage {
    /// Chosen by the page. Whoever does not know whether it arrived sends it again with the same one.
    id: Uuid,
    #[serde(default)]
    text: String,
    file: Option<Uuid>,
    /// Then the text is the title of a meeting
    meeting: Option<Times>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Sent {
    message: Message,
    /// The file could not be shared with everybody, so perhaps not all of them can open it
    not_shared: bool,
}

impl Talk {
    /// Lets everybody in the conversation open the file, with the rights of the person who sends it. False: not with all of them.
    async fn share(&self, headers: &HeaderMap, file: Uuid, with: &[Uuid]) -> Result<bool> {
        let mut all = true;
        for person in with {
            let wish = json!({ "kind": "person", "itemId": file, "userId": person, "rights": "view" });
            if let Err(err) = self.api.ask(Method::POST, "/api/v1/shares", headers, |r| r.json(&wish)).await {
                match &*err.code {
                    "ALREADY_SHARED" | "ALREADY_MEMBER" => {}
                    "CANNOT_SHARE" | "TOO_MANY_SHARES" => return Ok(false),
                    // Their account was disabled a moment ago
                    _ if err.status == StatusCode::NOT_FOUND => all = false,
                    _ => return Err(err),
                }
            }
        }
        Ok(all)
    }
}

/// The message with this id, if this person has sent it here before
async fn sent_before(db: &impl GenericClient, room: Uuid, user: Uuid, id: Uuid) -> Result<Option<Message>> {
    let Some(row) = db.query_opt(&format!("SELECT {MESSAGE}, x.room_id FROM talk_messages x {PEOPLE_OF_IT} WHERE x.id = $1"), &[&id]).await? else { return Ok(None) };
    let message = message(&row, 0);
    if row.get::<_, Uuid>(15) != room || message.from.as_ref().is_none_or(|f| f.id != user) || !matches!(message.kind.as_str(), "text" | "meeting") {
        return Err(fail(StatusCode::CONFLICT, "ID_TAKEN", "Another message has this id."));
    }
    Ok(Some(message))
}

async fn send(State(talk): App, Who(who, headers): Who, id: Id, input: Body<NewMessage>) -> Result<Response> {
    let id = id.map_err(|_| gone())?.0;
    let input = body(input)?;
    let text = text_of(&input.text)?;
    if text.is_empty() && input.file.is_none() {
        return Err(invalid("Write something first."));
    }
    let meets = match &input.meeting {
        None => None,
        Some(times) => Some(times_of(times)?),
    };
    if meets.is_some() && input.file.is_some() {
        return Err(invalid("Send the file by itself."));
    }
    let text = if meets.is_some() { name_of(&text)? } else { text };
    let mut client = talk.client().await?;
    let room = talk.read(&client, who.user_id, id).await?;
    let again = |message| Ok((StatusCode::OK, Json(Sent { message, not_shared: false })).into_response());
    if let Some(message) = sent_before(&client, id, who.user_id, input.id).await? {
        return again(message);
    }
    let absent = || fail(StatusCode::CONFLICT, "NOBODY_THERE", "This person's account is not active any more.");
    if !room.active {
        return Err(absent());
    }
    let mut not_shared = false;
    let file = match input.file {
        None => None,
        Some(file) => {
            // The API is asked meanwhile, which needs connections of its own, and may take a while
            drop(client);
            let item: Value = talk.api.get(&format!("/api/v1/files/{file}"), &headers).await?.json().await.map_err(internal)?;
            if item["kind"] != "file" {
                return Err(invalid("Only files can be sent, and no folders."));
            }
            let others: Vec<Uuid> = room.people.iter().map(|p| p.id).filter(|p| *p != who.user_id).collect();
            not_shared = !talk.share(&headers, file, &others).await?;
            client = talk.client().await?;
            Some((file, item["name"].as_str().unwrap_or_default().to_owned()))
        }
    };
    let tx = crate::db::begin(&mut client).await?;
    let held = hold(&tx, who.user_id, id).await?;
    // The same message at the same moment, for example from a page that had lost the connection
    if let Some(message) = sent_before(&tx, id, who.user_id, input.id).await? {
        return again(message);
    }
    if !held.group && tx.query_opt("SELECT 1 FROM talk_members m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL WHERE m.room_id = $1 AND m.user_id <> $2", &[&id, &who.user_id]).await?.is_none() {
        return Err(absent());
    }
    let kind = if meets.is_some() { "meeting" } else { "text" };
    let message = write(&tx, id, who.user_id, Draft { id: input.id, kind, about: None, text: &text, file, meets }).await?;
    let people = people_of(&tx, id, message.number).await?;
    tx.commit().await?;
    talk.tell(&people, &news(id, &message));
    if message.number == 1 {
        // From now on each sees whether the other one is there
        talk.tell(&people, &changed(id));
    }
    Ok((StatusCode::CREATED, Json(Sent { message, not_shared })).into_response())
}

/// For everybody. That there was one stays visible. Meetings also by others: otherwise nobody could, once whoever planned it is not there.
async fn remove_message(State(talk): App, Who(who, _): Who, path: Id<(Uuid, Uuid)>) -> Result<Json<Message>> {
    let (id, which) = path.map_err(|_| no_message())?.0;
    let mut client = talk.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    let held = hold(&tx, who.user_id, id).await?;
    let found = tx
        .query_opt(
            "SELECT x.number, COALESCE(x.user_id = $3, FALSE), x.deleted_at IS NOT NULL, x.text, EXTRACT(EPOCH FROM x.meets_at)::bigint, EXTRACT(EPOCH FROM x.meets_until)::bigint, COALESCE(x.meets_until > NOW(), FALSE),
               EXISTS (SELECT 1 FROM talk_members a JOIN users u ON u.id = a.user_id AND u.disabled_at IS NULL WHERE a.room_id = x.room_id AND a.user_id = x.user_id)
             FROM talk_messages x JOIN talk_members m ON m.room_id = x.room_id AND m.user_id = $3 AND m.since <= x.number
             WHERE x.room_id = $1 AND x.id = $2 AND x.kind IN ('text', 'meeting')",
            &[&id, &which, &who.user_id],
        )
        .await?
        .ok_or_else(no_message)?;
    let number: i64 = found.get(0);
    let to_come: bool = found.get(6);
    if !found.get::<_, bool>(1) && !(to_come && (held.manages || !found.get::<_, bool>(7))) {
        return Err(fail(StatusCode::FORBIDDEN, "NOT_YOURS", "You can only delete what you have written yourself. Meetings can also be cancelled by those who manage the group."));
    }
    if found.get(2) {
        return Ok(Json(one(&tx, id, number).await?));
    }
    let mark = tick(&tx, id).await?;
    tx.execute("UPDATE talk_messages SET deleted_at = NOW(), text = '', file_id = NULL, file_name = NULL, mark = $3 WHERE room_id = $1 AND number = $2", &[&id, &number, &mark]).await?;
    let message = one(&tx, id, number).await?;
    // At the end, with its title, so that nobody misses it who has it in the calendar
    let said = if to_come {
        let meets = Some((found.get(4), found.get(5)));
        let text: &str = found.get(3);
        Some(write(&tx, id, who.user_id, Draft { id: Uuid::new_v4(), kind: "cancelled", about: None, text, file: None, meets }).await?)
    } else {
        None
    };
    let people = people_of(&tx, id, number).await?;
    let all = people_of(&tx, id, i64::MAX).await?;
    tx.commit().await?;
    talk.tell(&people, &news(id, &message));
    if let Some(said) = &said {
        talk.tell(&all, &news(id, said));
    }
    Ok(Json(message))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Seen {
    number: i64,
}

async fn seen(State(talk): App, Who(who, _): Who, id: Id, input: Body<Seen>) -> Result<StatusCode> {
    let id = id.map_err(|_| gone())?.0;
    let number = body(input)?.number;
    let mut client = talk.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    let clock: i64 = tx.query_opt(&format!("SELECT r.clock {MINE} WHERE r.id = $2"), &[&who.user_id, &id]).await?.ok_or_else(gone)?.get(0);
    let number = number.min(clock);
    let new = tx.execute("UPDATE talk_members SET seen = $3 WHERE room_id = $1 AND user_id = $2 AND seen < $3", &[&id, &who.user_id, &number]).await? == 1;
    let people = people_of(&tx, id, i64::MAX).await?;
    tx.commit().await?;
    if new {
        talk.tell(&people, &json!({ "type": "seen", "room": id, "person": who.user_id, "number": number }));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::{name_of, pair, text_of};
    use uuid::Uuid;

    #[test]
    fn two_people_have_one_conversation() {
        let (a, b) = (Uuid::from_u128(1), Uuid::from_u128(2));
        assert_eq!(pair(a, b), pair(b, a));
        assert_ne!(pair(a, b), pair(a, a));
    }

    #[test]
    fn checks_what_is_typed() {
        assert_eq!(text_of("\n  a\r\n\tb  \n\n").unwrap(), "  a\n\tb");
        assert_eq!(text_of(" \n ").unwrap(), "");
        assert_eq!(text_of("\u{1b}a\u{b}b\rc\0").unwrap(), "a\nb\nc");
        assert_eq!(text_of("\0").unwrap(), "");
        assert!(text_of(&"ä".repeat(10_000)).is_ok());
        assert!(text_of(&"a".repeat(10_001)).is_err());
        assert_eq!(name_of("  Project \n team ").unwrap(), "Project team");
        assert!(name_of(" ").is_err());
        assert!(name_of(&"a".repeat(101)).is_err());
    }
}
