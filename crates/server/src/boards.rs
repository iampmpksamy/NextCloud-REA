//! Boards: lists with cards. A board belongs to a space, as a calendar does: one in the personal space is private, and
//! one in a workspace is there for all its members. See docs/BOARDS.md.

use crate::error::{fail, invalid, Failure, Result};
use crate::who::{Api, Person};
use axum::extract::rejection::{JsonRejection, PathRejection, QueryRejection};
use axum::extract::{FromRequestParts, Path, Query, State};
use axum::http::{request::Parts, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use deadpool_postgres::{GenericClient, Object, Pool, Transaction};
use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Arc;
use uuid::Uuid;

const MOST_BOARDS: i64 = 100;
const MOST_LISTS: usize = 30;
const MOST_CARDS: i64 = 2000;
const MOST_PEOPLE: usize = 20;
const NAME: usize = 100;
const TITLE: usize = 300;
const LABEL: usize = 30;
const NOTES: usize = 20_000;

pub struct Boards {
    db: Pool,
    api: Arc<Api>,
}

pub struct Who(Person);

impl FromRequestParts<Arc<Boards>> for Who {
    type Rejection = Failure;

    async fn from_request_parts(parts: &mut Parts, boards: &Arc<Boards>) -> Result<Self> {
        let person = boards.api.person(&parts.method, &parts.headers).await?;
        // A sync app was let in for the files
        if person.kind != "web" {
            return Err(fail(StatusCode::FORBIDDEN, "BROWSER_ONLY", "Do this in the browser."));
        }
        Ok(Self(person))
    }
}

type App = State<Arc<Boards>>;
type Body<T> = std::result::Result<Json<T>, JsonRejection>;
type Id<T = Uuid> = std::result::Result<Path<T>, PathRejection>;
type Asked<T> = std::result::Result<Query<T>, QueryRejection>;

pub fn routes(db: Pool, api: Arc<Api>) -> Router {
    Router::new()
        .route("/boards", get(all).post(create))
        .route("/boards/{id}", get(one).patch(rename).delete(remove))
        .route("/boards/{id}/lists", post(add_list))
        .route("/boards/{id}/lists/{list}", patch(change_list).delete(remove_list))
        .route("/boards/{id}/cards", post(add_card))
        .route("/cards/{id}", get(card).patch(change_card).delete(remove_card))
        .with_state(Arc::new(Boards { db, api }))
}

fn gone() -> Failure {
    fail(StatusCode::NOT_FOUND, "NOT_FOUND", "This board does not exist, or you are no member of its workspace.")
}
fn no_list() -> Failure {
    fail(StatusCode::NOT_FOUND, "LIST_NOT_FOUND", "This list does not exist any more.")
}
fn no_card() -> Failure {
    fail(StatusCode::NOT_FOUND, "CARD_NOT_FOUND", "This card does not exist any more.")
}
fn meanwhile(what: &'static str) -> Failure {
    fail(StatusCode::CONFLICT, "CHANGED_MEANWHILE", what)
}
fn body<T>(body: Body<T>) -> Result<T> {
    // What the library says can repeat what was sent
    Ok(body.map_err(|err| if err.status() == StatusCode::PAYLOAD_TOO_LARGE { fail(StatusCode::PAYLOAD_TOO_LARGE, "TOO_LARGE", "This is too large.") } else { invalid("body: Not as expected") })?.0)
}
fn asked<T>(query: Asked<T>) -> Result<T> {
    Ok(query.map_err(|_| invalid("query: Not as expected"))?.0)
}

/// One line. Empty only where `needed` does not say what is missing.
fn line(text: &str, most: usize, needed: Option<&'static str>) -> Result<String> {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if let (true, Some(needed)) = (text.is_empty(), needed) {
        return Err(invalid(needed));
    }
    if text.chars().count() > most || text.chars().any(char::is_control) {
        return Err(invalid(format!("This may have up to {most} characters, without special ones.")));
    }
    Ok(text)
}
fn long(text: String) -> Result<String> {
    let text = text.replace("\r\n", "\n");
    if text.chars().count() > NOTES || text.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
        return Err(invalid(format!("Notes may have up to {NOTES} characters, without special ones.")));
    }
    Ok(text)
}
/// A day as `2027-01-31`. Whether the month has so many days is what the database knows.
fn day(text: &str) -> Result<()> {
    let b = text.as_bytes();
    if b.len() == 10 && b.iter().enumerate().all(|(i, c)| if matches!(i, 4 | 7) { *c == b'-' } else { c.is_ascii_digit() }) && text >= "1900" {
        Ok(())
    } else {
        Err(invalid("This date does not exist."))
    }
}

// ── What pages see ──

#[derive(Serialize)]
struct Space {
    id: Uuid,
    kind: String,
    name: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    id: Uuid,
    name: String,
    space: Space,
    cards: i64,
    /// Name and deleting of the board. Everybody in a workspace may change what is inside.
    can_manage: bool,
}
#[derive(Serialize)]
struct Somebody {
    id: Uuid,
    name: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Card {
    id: Uuid,
    title: String,
    label: String,
    due: Option<String>,
    people: Vec<Uuid>,
    /// The notes themselves come with the single card
    has_notes: bool,
    version: Uuid,
}
#[derive(Serialize)]
struct List {
    id: Uuid,
    name: String,
    done: bool,
    cards: Vec<Card>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Board {
    id: Uuid,
    name: String,
    space: Space,
    can_manage: bool,
    people: Vec<Somebody>,
    lists: Vec<List>,
}
/// A board with a mark of its state, so that a page that asks again gets it only if something changed.
#[derive(Serialize)]
struct Marked {
    state: String,
    /// What was just made
    #[serde(skip_serializing_if = "Option::is_none")]
    made: Option<Uuid>,
    #[serde(flatten)]
    board: Board,
}

const MINE: &str = "JOIN spaces s ON s.id = b.space_id JOIN memberships m ON m.space_id = s.id AND m.user_id = $1 JOIN users me ON me.id = m.user_id AND me.disabled_at IS NULL";

async fn read(db: &impl GenericClient, user: Uuid, id: Uuid, made: Option<Uuid>) -> Result<Marked> {
    let row = db.query_opt(&format!("SELECT b.name, s.id, s.kind, s.name, m.role <> 'member' FROM boards b {MINE} WHERE b.id = $2"), &[&user, &id]).await?.ok_or_else(gone)?;
    let space = Space { id: row.get(1), kind: row.get(2), name: row.get(3) };
    let people = db
        .query("SELECT u.id, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL WHERE m.space_id = $1 ORDER BY LOWER(u.display_name), u.id", &[&space.id])
        .await?
        .iter()
        .map(|r| Somebody { id: r.get(0), name: r.get(1) })
        .collect();
    let mut lists: Vec<List> = db
        .query("SELECT id, name, done FROM board_lists WHERE board_id = $1 ORDER BY position, id", &[&id])
        .await?
        .iter()
        .map(|r| List { id: r.get(0), name: r.get(1), done: r.get(2), cards: Vec::new() })
        .collect();
    let places: HashMap<Uuid, usize> = lists.iter().enumerate().map(|(i, l)| (l.id, i)).collect();
    // Whoever has left the workspace is not named any more
    let cards = db
        .query(
            "SELECT c.list_id, c.id, c.title, c.label, c.due::text, c.notes <> '', c.version,
               ARRAY(SELECT p.user_id FROM card_people p JOIN memberships m ON m.space_id = $2 AND m.user_id = p.user_id JOIN users u ON u.id = p.user_id AND u.disabled_at IS NULL
                     WHERE p.card_id = c.id ORDER BY LOWER(u.display_name), u.id)
             FROM cards c JOIN board_lists l ON l.id = c.list_id WHERE l.board_id = $1 ORDER BY c.position, c.id",
            &[&id, &space.id],
        )
        .await?;
    for r in cards {
        // Somebody may have made a list after they were read
        if let Some(at) = places.get(&r.get(0)) {
            lists[*at].cards.push(Card { id: r.get(1), title: r.get(2), label: r.get(3), due: r.get(4), has_notes: r.get(5), version: r.get(6), people: r.get(7) });
        }
    }
    let board = Board { id, name: row.get(0), space, can_manage: row.get(4), people, lists };
    let state = Sha256::digest(serde_json::to_vec(&board).map_err(crate::error::internal)?).iter().take(16).map(|b| format!("{b:02x}")).collect();
    Ok(Marked { state, made, board })
}

// ── Changing ──

/// Holds a board until the end, so that two people who move cards do it one after the other. The membership is held too:
/// whoever is removed from the workspace at this moment cannot finish anything afterwards.
async fn hold(tx: &Transaction<'_>, user: Uuid, id: Uuid) -> Result<bool> {
    // First the workspace, as everybody who deletes it or changes its members does. Otherwise each could wait for the other.
    tx.query_opt("SELECT 1 FROM spaces s JOIN boards b ON b.space_id = s.id WHERE b.id = $1 FOR KEY SHARE OF s", &[&id]).await?.ok_or_else(gone)?;
    let row = tx.query_opt(&format!("SELECT m.role <> 'member' FROM boards b {MINE} WHERE b.id = $2 FOR NO KEY UPDATE OF b FOR SHARE OF m"), &[&user, &id]).await?;
    Ok(row.ok_or_else(gone)?.get(0))
}
fn must_manage(may: bool) -> Result<()> {
    if may { Ok(()) } else { Err(fail(StatusCode::FORBIDDEN, "MANAGERS_ONLY", "Only owners and managers of this workspace can do this.")) }
}

/// The board of a card, and the list it lies in. Both are only known for sure once the board is held.
async fn hold_card(tx: &Transaction<'_>, user: Uuid, card: Uuid) -> Result<(Uuid, Uuid)> {
    let find = "SELECT l.board_id, c.list_id FROM cards c JOIN board_lists l ON l.id = c.list_id WHERE c.id = $1";
    let board: Uuid = tx.query_opt(find, &[&card]).await?.ok_or_else(no_card)?.get(0);
    hold(tx, user, board).await.map_err(|err| if err.status == StatusCode::NOT_FOUND { no_card() } else { err })?;
    let row = tx.query_opt(find, &[&card]).await?.ok_or_else(no_card)?;
    Ok((board, row.get(1)))
}

async fn lists_of(tx: &Transaction<'_>, board: Uuid) -> Result<Vec<Uuid>> {
    Ok(tx.query("SELECT id FROM board_lists WHERE board_id = $1 ORDER BY position, id", &[&board]).await?.iter().map(|r| r.get(0)).collect())
}
async fn has_list(tx: &Transaction<'_>, board: Uuid, list: Uuid) -> Result<()> {
    tx.query_opt("SELECT 1 FROM board_lists WHERE id = $1 AND board_id = $2", &[&list, &board]).await?.ok_or_else(no_list)?;
    Ok(())
}

/// Puts `what` before another one. If that one is not here any more, or none is named, it comes last.
fn place(all: &mut Vec<Uuid>, what: Uuid, before: Option<Uuid>) {
    if before == Some(what) && all.contains(&what) {
        return;
    }
    all.retain(|id| *id != what);
    let at = before.and_then(|b| all.iter().position(|id| *id == b)).unwrap_or(all.len());
    all.insert(at, what);
}

async fn set_people(tx: &Transaction<'_>, board: Uuid, card: Uuid, people: &[Uuid]) -> Result<()> {
    if people.len() > MOST_PEOPLE {
        return Err(invalid(format!("A card can have up to {MOST_PEOPLE} people.")));
    }
    tx.execute("DELETE FROM card_people WHERE card_id = $1", &[&card]).await?;
    let mut people = people.to_vec();
    people.sort_unstable();
    people.dedup();
    let put = tx
        .execute("INSERT INTO card_people (card_id, user_id) SELECT $1, m.user_id FROM boards b JOIN memberships m ON m.space_id = b.space_id WHERE b.id = $2 AND m.user_id = ANY($3)", &[&card, &board, &people])
        .await?;
    if put != people.len() as u64 {
        return Err(invalid("Choose people who belong to this workspace."));
    }
    Ok(())
}

impl Boards {
    async fn client(&self) -> Result<Object> {
        Ok(self.db.get().await?)
    }
}

async fn all(State(boards): App, Who(who): Who) -> Result<Json<serde_json::Value>> {
    let rows = boards
        .client()
        .await?
        .query(
            &format!(
                "SELECT b.id, b.name, s.id, s.kind, s.name, m.role <> 'member', (SELECT COUNT(*) FROM cards c JOIN board_lists l ON l.id = c.list_id WHERE l.board_id = b.id)
                 FROM boards b {MINE} ORDER BY s.kind <> 'personal', LOWER(s.name), s.id, LOWER(b.name), b.id"
            ),
            &[&who.user_id],
        )
        .await?;
    let items: Vec<Listed> =
        rows.iter().map(|r| Listed { id: r.get(0), name: r.get(1), space: Space { id: r.get(2), kind: r.get(3), name: r.get(4) }, can_manage: r.get(5), cards: r.get(6) }).collect();
    Ok(Json(serde_json::json!({ "items": items })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct New {
    name: String,
    /// Left out: in the personal space
    #[serde(default, rename = "spaceId")]
    space: Option<Uuid>,
}

async fn create(State(boards): App, Who(who): Who, input: Body<New>) -> Result<Response> {
    let New { name, space } = body(input)?;
    let name = line(&name, NAME, Some("Enter a name."))?;
    let mut client = boards.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    let missing = || fail(StatusCode::NOT_FOUND, "NOT_FOUND", "This workspace does not exist, or you are no member of it.");
    // Held, so that two at once cannot pass the limit together
    let row = tx
        .query_opt(
            "SELECT s.id, m.role <> 'member' FROM spaces s JOIN memberships m ON m.space_id = s.id AND m.user_id = $1 JOIN users me ON me.id = m.user_id AND me.disabled_at IS NULL
             WHERE CASE WHEN $2::uuid IS NULL THEN s.person_id = $1 ELSE s.id = $2 END FOR NO KEY UPDATE OF s FOR SHARE OF m",
            &[&who.user_id, &space],
        )
        .await?
        .ok_or_else(missing)?;
    let space: Uuid = row.get(0);
    must_manage(row.get(1))?;
    let count: i64 = tx.query_one("SELECT COUNT(*) FROM boards WHERE space_id = $1", &[&space]).await?.get(0);
    if count >= MOST_BOARDS {
        return Err(fail(StatusCode::UNPROCESSABLE_ENTITY, "TOO_MANY", format!("There can be up to {MOST_BOARDS} boards in one place. Delete some first.")));
    }
    let id = Uuid::new_v4();
    tx.execute("INSERT INTO boards (id, space_id, name) VALUES ($1, $2, $3)", &[&id, &space, &name]).await?;
    for (position, (name, done)) in (0_i32..).zip([("To do", false), ("Doing", false), ("Done", true)]) {
        tx.execute("INSERT INTO board_lists (id, board_id, name, position, done) VALUES ($1, $2, $3, $4, $5)", &[&Uuid::new_v4(), &id, &name, &position, &done]).await?;
    }
    let board = read(&tx, who.user_id, id, Some(id)).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(board)).into_response())
}

#[derive(Deserialize)]
struct Known {
    /// The state that the page has
    state: Option<String>,
}

async fn one(State(boards): App, Who(who): Who, id: Id, query: Asked<Known>) -> Result<Response> {
    let id = id.map_err(|_| gone())?.0;
    let board = read(&boards.client().await?, who.user_id, id, None).await?;
    if asked(query)?.state.as_deref() == Some(&board.state) {
        return Ok(StatusCode::NO_CONTENT.into_response());
    }
    Ok(Json(board).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Name {
    name: String,
}

async fn rename(State(boards): App, Who(who): Who, id: Id, input: Body<Name>) -> Result<Json<Marked>> {
    let id = id.map_err(|_| gone())?.0;
    let name = line(&body(input)?.name, NAME, Some("Enter a name."))?;
    let mut client = boards.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    must_manage(hold(&tx, who.user_id, id).await?)?;
    tx.execute("UPDATE boards SET name = $2 WHERE id = $1", &[&id, &name]).await?;
    let board = read(&tx, who.user_id, id, None).await?;
    tx.commit().await?;
    Ok(Json(board))
}

/// With everything on it. There is no trash for it.
async fn remove(State(boards): App, Who(who): Who, id: Id) -> Result<StatusCode> {
    let id = id.map_err(|_| gone())?.0;
    let mut client = boards.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    must_manage(hold(&tx, who.user_id, id).await?)?;
    tx.execute("DELETE FROM boards WHERE id = $1", &[&id]).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn add_list(State(boards): App, Who(who): Who, id: Id, input: Body<Name>) -> Result<Response> {
    let id = id.map_err(|_| gone())?.0;
    let name = line(&body(input)?.name, NAME, Some("Enter a name."))?;
    let mut client = boards.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    hold(&tx, who.user_id, id).await?;
    if lists_of(&tx, id).await?.len() >= MOST_LISTS {
        return Err(fail(StatusCode::UNPROCESSABLE_ENTITY, "TOO_MANY", format!("A board can have up to {MOST_LISTS} lists.")));
    }
    let list = Uuid::new_v4();
    tx.execute("INSERT INTO board_lists (id, board_id, name, position) SELECT $1, $2, $3, COALESCE(MAX(position) + 1, 0) FROM board_lists WHERE board_id = $2", &[&list, &id, &name]).await?;
    let board = read(&tx, who.user_id, id, Some(list)).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(board)).into_response())
}

/// Left out and `null` are two things: "stays as it is" and "none".
fn given<'de, T: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> std::result::Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

/// Only what changes.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListChange {
    name: Option<String>,
    done: Option<bool>,
    /// Goes before this list, or to the end
    #[serde(default, deserialize_with = "given")]
    before: Option<Option<Uuid>>,
}

async fn change_list(State(boards): App, Who(who): Who, path: Id<(Uuid, Uuid)>, input: Body<ListChange>) -> Result<Json<Marked>> {
    let (id, list) = path.map_err(|_| no_list())?.0;
    let input = body(input)?;
    let name = input.name.map(|n| line(&n, NAME, Some("Enter a name."))).transpose()?;
    let mut client = boards.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    hold(&tx, who.user_id, id).await?;
    has_list(&tx, id, list).await?;
    tx.execute("UPDATE board_lists SET name = COALESCE($2, name), done = COALESCE($3, done) WHERE id = $1", &[&list, &name, &input.done]).await?;
    if let Some(before) = input.before {
        let mut all = lists_of(&tx, id).await?;
        place(&mut all, list, before);
        tx.execute("UPDATE board_lists l SET position = o.n FROM UNNEST($1::uuid[]) WITH ORDINALITY o (id, n) WHERE l.id = o.id", &[&all]).await?;
    }
    let board = read(&tx, who.user_id, id, None).await?;
    tx.commit().await?;
    Ok(Json(board))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Seen {
    /// The cards that the person knows about, each as it was. If there are others by now, nothing is deleted.
    versions: Vec<Uuid>,
}

async fn remove_list(State(boards): App, Who(who): Who, path: Id<(Uuid, Uuid)>, input: Body<Seen>) -> Result<Json<Marked>> {
    let (id, list) = path.map_err(|_| no_list())?.0;
    let mut seen = body(input)?.versions;
    seen.sort_unstable();
    let mut client = boards.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    hold(&tx, who.user_id, id).await?;
    has_list(&tx, id, list).await?;
    let mut cards: Vec<Uuid> = tx.query("SELECT version FROM cards WHERE list_id = $1", &[&list]).await?.iter().map(|r| r.get(0)).collect();
    cards.sort_unstable();
    if cards != seen {
        return Err(meanwhile("Somebody has changed cards in this list in the meantime. Nothing was deleted."));
    }
    tx.execute("DELETE FROM board_lists WHERE id = $1", &[&list]).await?;
    let board = read(&tx, who.user_id, id, None).await?;
    tx.commit().await?;
    Ok(Json(board))
}

// ── Cards ──

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewCard {
    list: Uuid,
    title: String,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    label: String,
    #[serde(default)]
    due: Option<String>,
    #[serde(default)]
    people: Vec<Uuid>,
}

async fn add_card(State(boards): App, Who(who): Who, id: Id, input: Body<NewCard>) -> Result<Response> {
    let id = id.map_err(|_| gone())?.0;
    let input = body(input)?;
    let title = line(&input.title, TITLE, Some("Enter a title."))?;
    let (label, notes) = (line(&input.label, LABEL, None)?, long(input.notes)?);
    input.due.as_deref().map(day).transpose()?;
    let mut client = boards.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    hold(&tx, who.user_id, id).await?;
    has_list(&tx, id, input.list).await?;
    let count: i64 = tx.query_one("SELECT COUNT(*) FROM cards c JOIN board_lists l ON l.id = c.list_id WHERE l.board_id = $1", &[&id]).await?.get(0);
    if count >= MOST_CARDS {
        return Err(fail(StatusCode::UNPROCESSABLE_ENTITY, "TOO_MANY", format!("A board can have up to {MOST_CARDS} cards. Delete some first.")));
    }
    let card = Uuid::new_v4();
    tx.execute(
        "INSERT INTO cards (id, list_id, position, title, notes, label, due, version) SELECT $1, $2, COALESCE(MAX(position) + 1, 0), $3, $4, $5, $6::text::date, $7 FROM cards WHERE list_id = $2",
        &[&card, &input.list, &title, &notes, &label, &input.due, &Uuid::new_v4()],
    )
    .await?;
    set_people(&tx, id, card, &input.people).await?;
    let board = read(&tx, who.user_id, id, Some(card)).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(board)).into_response())
}

/// What is not on the board itself
#[derive(Serialize)]
struct Whole {
    id: Uuid,
    notes: String,
    version: Uuid,
}

async fn card(State(boards): App, Who(who): Who, id: Id) -> Result<Json<Whole>> {
    let id = id.map_err(|_| no_card())?.0;
    let row = boards
        .client()
        .await?
        .query_opt(&format!("SELECT c.notes, c.version FROM cards c JOIN board_lists l ON l.id = c.list_id JOIN boards b ON b.id = l.board_id {MINE} WHERE c.id = $2"), &[&who.user_id, &id])
        .await?
        .ok_or_else(no_card)?;
    Ok(Json(Whole { id, notes: row.get(0), version: row.get(1) }))
}

/// Only what changes.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CardChange {
    /// What the page has seen. Needed for a change of what stands on the card, not for moving it.
    version: Option<Uuid>,
    title: Option<String>,
    notes: Option<String>,
    label: Option<String>,
    #[serde(default, deserialize_with = "given")]
    due: Option<Option<String>>,
    people: Option<Vec<Uuid>>,
    /// Goes to this list, and there before this card, or to the end
    list: Option<Uuid>,
    before: Option<Uuid>,
}

async fn change_card(State(boards): App, Who(who): Who, id: Id, input: Body<CardChange>) -> Result<Json<Marked>> {
    let id = id.map_err(|_| no_card())?.0;
    let input = body(input)?;
    let title = input.title.map(|t| line(&t, TITLE, Some("Enter a title."))).transpose()?;
    let label = input.label.map(|t| line(&t, LABEL, None)).transpose()?;
    let notes = input.notes.map(long).transpose()?;
    if let Some(Some(due)) = &input.due {
        day(due)?;
    }
    let writes = title.is_some() || label.is_some() || notes.is_some() || input.due.is_some() || input.people.is_some();
    if input.before.is_some() && input.list.is_none() {
        return Err(invalid("list: Not as expected"));
    }
    let mut client = boards.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    let (board, _) = hold_card(&tx, who.user_id, id).await?;
    if writes {
        let version = input.version.ok_or_else(|| invalid("version: Not as expected"))?;
        let now: Uuid = tx.query_one("SELECT version FROM cards WHERE id = $1", &[&id]).await?.get(0);
        if now != version {
            return Err(meanwhile("Somebody changed this card in the meantime."));
        }
        let (dated, due) = (input.due.is_some(), input.due.flatten());
        tx.execute(
            "UPDATE cards SET title = COALESCE($2, title), label = COALESCE($3, label), notes = COALESCE($4, notes), due = CASE WHEN $5 THEN $6::text::date ELSE due END, version = $7 WHERE id = $1",
            &[&id, &title, &label, &notes, &dated, &due, &Uuid::new_v4()],
        )
        .await?;
        if let Some(people) = &input.people {
            set_people(&tx, board, id, people).await?;
        }
    }
    if let Some(list) = input.list {
        has_list(&tx, board, list).await?;
        let mut all: Vec<Uuid> = tx.query("SELECT id FROM cards WHERE list_id = $1 ORDER BY position, id", &[&list]).await?.iter().map(|r| r.get(0)).collect();
        place(&mut all, id, input.before);
        tx.execute("UPDATE cards c SET list_id = $2, position = o.n FROM UNNEST($1::uuid[]) WITH ORDINALITY o (id, n) WHERE c.id = o.id", &[&all, &list]).await?;
    }
    let board = read(&tx, who.user_id, board, None).await?;
    tx.commit().await?;
    Ok(Json(board))
}

#[derive(Deserialize)]
struct Version {
    version: Uuid,
}

async fn remove_card(State(boards): App, Who(who): Who, id: Id, query: Asked<Version>) -> Result<Json<Marked>> {
    let id = id.map_err(|_| no_card())?.0;
    let version = asked(query)?.version;
    let mut client = boards.client().await?;
    let tx = crate::db::begin(&mut client).await?;
    let (board, _) = hold_card(&tx, who.user_id, id).await?;
    if tx.execute("DELETE FROM cards WHERE id = $1 AND version = $2", &[&id, &version]).await? == 0 {
        return Err(meanwhile("Somebody changed this card in the meantime. It was not deleted."));
    }
    let board = read(&tx, who.user_id, board, None).await?;
    tx.commit().await?;
    Ok(Json(board))
}

#[cfg(test)]
mod tests {
    use super::{day, line, long, place};
    use uuid::Uuid;

    #[test]
    fn puts_things_in_their_place() {
        let [a, b, c, d] = [1, 2, 3, 4].map(Uuid::from_u128);
        let after = |what, before| {
            let mut all = vec![a, b, c];
            place(&mut all, what, before);
            all
        };
        assert_eq!(after(c, Some(a)), [c, a, b]);
        assert_eq!(after(a, Some(c)), [b, a, c]);
        assert_eq!(after(a, None), [b, c, a]);
        assert_eq!(after(d, Some(b)), [a, d, b, c]);
        // The other one is gone by now
        assert_eq!(after(a, Some(d)), [b, c, a]);
        assert_eq!(after(d, Some(d)), [a, b, c, d]);
        // Before itself: stays
        assert_eq!(after(b, Some(b)), [a, b, c]);
    }

    #[test]
    fn checks_what_is_typed() {
        assert_eq!(line("  a \n b ", 3, None).unwrap(), "a b");
        assert!(line(" ", 3, Some("x")).is_err());
        assert!(line("abcd", 3, None).is_err());
        assert!(line("a\0", 3, None).is_err());
        assert!(long("a\n\tb".into()).is_ok());
        assert!(long("\u{1b}".into()).is_err());
        assert!(day("2027-01-31").is_ok());
        for wrong in ["", "2027-1-31", "0001-01-01", "2027-01-31T10", "infinity", "20270-1-01"] {
            assert!(day(wrong).is_err(), "{wrong}");
        }
    }
}
