//! Calls. Voice and pictures go from browser to browser and are encrypted there; they never come through this program.
//! It only knows who is in a call, rings, and passes on what two browsers need to find each other. A call is nowhere but
//! in the memory of this program: when it starts anew, the pages that are in a call say so again. What stays is one line
//! in the conversation.

use super::{gone, hold, news, note, people_of, App, Body, Id, Somebody, Talk, Who};
use crate::config::Turn;
use crate::error::{fail, Result};
use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use base64::Engine;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

/// Everybody sends to everybody, so the line of each of them sets a limit long before this one
const MOST: usize = 8;
/// So long after its start this program believes a page that it was in a call
const REMEMBERS: Duration = Duration::from_secs(90);
/// A browser can use the access to the TURN server for so long. It gets a new one each time it joins.
const TURN_LASTS: Duration = Duration::from_secs(6 * 3600);

#[derive(Serialize, Clone)]
pub(super) struct Part {
    /// Chosen by the page, and the same when it comes back after a lost line
    peer: Uuid,
    /// Grows with everybody who joins. Of two, the one with the higher number begins to connect.
    place: u64,
    id: Uuid,
    name: String,
    muted: bool,
    camera: bool,
    sharing: bool,
    hand: bool,
    /// Its line is lost, and it may come back
    away: bool,
    #[serde(skip)]
    line: Uuid,
    #[serde(skip)]
    lost: Option<Instant>,
}
pub(super) struct Call {
    id: Uuid,
    by: Somebody,
    since: String,
    /// Since somebody else is there
    talks: Option<Instant>,
    people: Vec<Part>,
    ringing: Vec<Uuid>,
    places: u64,
    group: bool,
}
impl Call {
    fn shown(&self, room: Uuid) -> Value {
        json!({ "room": room, "id": self.id, "by": self.by, "since": self.since, "answered": self.talks.is_some(), "people": self.people, "ringing": self.ringing })
    }
    /// Nobody is left who could talk with each other, or nobody has come.
    fn over(&self) -> bool {
        self.people.is_empty() || (self.talks.is_none() && self.ringing.is_empty()) || (!self.group && self.talks.is_some() && self.people.len() < 2)
    }
}
pub(super) type Calls = Mutex<HashMap<Uuid, Call>>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Join {
    peer: Uuid,
    /// The open line of this page
    line: Uuid,
    muted: bool,
    camera: bool,
    /// The call that the page knows of, for whoever answers. Without it, one begins or the one that is there is joined.
    call: Option<Uuid>,
    /// The page was in that call already, and only its line was lost
    #[serde(default)]
    again: bool,
}

/// What a page says on its open line
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Said {
    Signal { room: Uuid, to: Uuid, data: Value },
    Me { room: Uuid, muted: bool, camera: bool, sharing: bool, hand: bool },
}

/// A name and a password that the TURN server can check by itself and that end soon. Within an hour a person always gets
/// the same, because the TURN server counts the connections of each name. Who it is can only be told with the secret.
fn access(turn: &Turn, user: Uuid, now: u64) -> Value {
    let seal = |what: &[u8]| {
        let mut mac = Hmac::<sha1::Sha1>::new_from_slice(turn.secret.as_bytes()).expect("any length");
        mac.update(what);
        mac.finalize().into_bytes()
    };
    let who: String = seal(user.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect();
    let name = format!("{}:{who}", (now / 3600 + 1) * 3600 + TURN_LASTS.as_secs());
    json!([{ "urls": turn.urls, "username": name, "credential": base64::engine::general_purpose::STANDARD.encode(seal(name.as_bytes())) }])
}

/// The calls in the conversations of this person
pub(super) async fn all(State(talk): App, Who(who, _): Who) -> Result<Json<Value>> {
    let rooms: Vec<Uuid> = talk.client().await?.query("SELECT room_id FROM talk_members WHERE user_id = $1", &[&who.user_id]).await?.iter().map(|r| r.get(0)).collect();
    let calls = talk.calls.lock().expect("calls");
    Ok(Json(json!({ "items": rooms.iter().filter_map(|id| calls.get(id).map(|c| c.shown(*id))).collect::<Vec<_>>() })))
}

/// Begins a call, or joins the one that is there.
pub(super) async fn join(State(talk): App, Who(who, _): Who, id: Id, input: Body<Join>) -> Result<Json<Value>> {
    let room = id.map_err(|_| gone())?.0;
    let input = super::body(input)?;
    let found = talk.read(&talk.client().await?, who.user_id, room).await?;
    if !found.active {
        return Err(fail(StatusCode::CONFLICT, "NOBODY_THERE", "This person's account is not active any more."));
    }
    if !talk.hub.has(who.user_id, input.line) {
        return Err(fail(StatusCode::CONFLICT, "LINE_REQUIRED", "The connection to the server was lost. Try again in a moment."));
    }
    let me = found.people.iter().find(|p| p.id == who.user_id).ok_or_else(gone)?;
    let others: Vec<Uuid> = found.people.iter().map(|p| p.id).filter(|p| *p != who.user_id).collect();
    if others.is_empty() {
        return Err(fail(StatusCode::CONFLICT, "NOBODY_THERE", "Nobody else is in this conversation."));
    }
    let (call, rings, goes_on) = {
        let mut calls = talk.calls.lock().expect("calls");
        let over = || Err(fail(StatusCode::CONFLICT, "CALL_OVER", "This call is over."));
        match calls.get(&room) {
            Some(there) if input.call.is_some_and(|id| id != there.id) => return over(),
            // It was away for too long and was taken out. A microphone does not turn itself on again after that.
            Some(there) if input.again && !there.people.iter().any(|p| p.peer == input.peer && p.id == who.user_id) => {
                let why = if there.people.iter().any(|p| p.id == who.user_id) { "You are in this call on another device." } else { "You were away for too long. You can join again." };
                // After a new start, whoever is first has made the call anew, and the others come back one by one
                if talk.started.elapsed() > REMEMBERS || there.people.iter().any(|p| p.id == who.user_id) {
                    return Err(fail(StatusCode::CONFLICT, "CALL_LEFT", why));
                }
            }
            // Only if this program has forgotten it
            None if input.again && talk.started.elapsed() > REMEMBERS => return over(),
            None if input.call.is_some() && !input.again => return over(),
            _ => {}
        }
        let new = !calls.contains_key(&room);
        let call = calls.entry(room).or_insert_with(|| Call {
            id: input.call.unwrap_or_else(Uuid::new_v4),
            by: Somebody { id: me.id, name: me.name.clone() },
            since: crate::time::now_iso(),
            talks: input.again.then(Instant::now),
            people: Vec::new(),
            ringing: if input.again { Vec::new() } else { others },
            // Never a number from before this program started anew, so that the pages notice
            places: SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64,
            group: found.group,
        });
        let here = call.id;
        if let Some(own) = call.people.iter_mut().find(|p| p.peer == input.peer && p.id == who.user_id) {
            (own.line, own.lost, own.away) = (input.line, None, false);
            (own.muted, own.camera) = (input.muted, input.camera);
        } else {
            if call.people.iter().filter(|p| p.id != who.user_id).count() >= MOST {
                return Err(fail(StatusCode::CONFLICT, "CALL_FULL", format!("Up to {MOST} people can be in a call.")));
            }
            if call.people.iter().any(|p| p.peer == input.peer) {
                return Err(fail(StatusCode::CONFLICT, "ID_TAKEN", "Somebody else has this id."));
            }
            // On another device: this one takes its place
            call.people.retain(|p| p.id != who.user_id);
            call.places += 1;
            call.people.push(Part { peer: input.peer, place: call.places, id: me.id, name: me.name.clone(), muted: input.muted, camera: input.camera, sharing: false, hand: false, away: false, line: input.line, lost: None });
        }
        call.ringing.retain(|p| *p != who.user_id);
        if call.talks.is_none() && call.people.len() > 1 {
            call.talks = Some(Instant::now());
        }
        (here, new && !input.again, new && input.again)
    };
    // Whoever was removed from the conversation at this moment was not found in the call
    if let Err(err) = talk.must_be_in(room, who.user_id).await {
        talk.out_of_call(room, who.user_id).await;
        return Err(err);
    }
    // And so was a line that ended
    if !talk.hub.has(who.user_id, input.line) {
        talk.line_ended(who.user_id, input.line, false).await;
    }
    // Somebody is in one call at a time
    let others: Vec<Uuid> = talk.calls.lock().expect("calls").iter().filter(|(id, c)| **id != room && c.people.iter().any(|p| p.id == who.user_id)).map(|(id, _)| *id).collect();
    for other in others {
        talk.change_call(other, None, "ended", |c| c.people.retain(|p| p.id != who.user_id)).await;
    }
    talk.tell_call(room, "").await;
    if rings {
        let talk = talk.clone();
        tokio::spawn(async move {
            tokio::time::sleep(talk.rings).await;
            talk.change_call(room, Some(call), "missed", |c| c.ringing.clear()).await;
        });
    }
    if goes_on {
        // This program started anew. If nobody else comes back, the call is over.
        let talk = talk.clone();
        tokio::spawn(async move {
            tokio::time::sleep(talk.away).await;
            let alone = |c: &mut Call| {
                if c.people.len() < 2 {
                    c.people.clear();
                }
            };
            talk.change_call(room, Some(call), "ended", alone).await;
        });
    }
    let ice = talk.turn.as_ref().map_or_else(|| json!([]), |turn| access(turn, who.user_id, SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()));
    let now = talk.calls.lock().expect("calls").get(&room).map(|c| c.shown(room));
    Ok(Json(json!({ "call": now, "ice": ice })))
}

/// This page leaves. The others go on.
pub(super) async fn leave(State(talk): App, Who(who, _): Who, path: Id<(Uuid, Uuid)>) -> Result<StatusCode> {
    let (room, peer) = path.map_err(|_| gone())?.0;
    talk.must_be_in(room, who.user_id).await?;
    talk.change_call(room, None, "ended", |c| c.people.retain(|p| p.peer != peer || p.id != who.user_id)).await;
    Ok(StatusCode::NO_CONTENT)
}

/// It stops ringing for this person, on every device.
pub(super) async fn decline(State(talk): App, Who(who, _): Who, id: Id) -> Result<StatusCode> {
    let room = id.map_err(|_| gone())?.0;
    talk.must_be_in(room, who.user_id).await?;
    talk.change_call(room, None, "declined", |c| c.ringing.retain(|p| *p != who.user_id)).await;
    Ok(StatusCode::NO_CONTENT)
}

impl Talk {
    async fn must_be_in(&self, room: Uuid, user: Uuid) -> Result<()> {
        self.client().await?.query_opt("SELECT 1 FROM talk_members WHERE room_id = $1 AND user_id = $2", &[&room, &user]).await?.map(|_| ()).ok_or_else(gone)
    }

    /// Changes a call, if it is still this one, and tells everybody. `why`: said if it is over because of this.
    async fn change_call(self: &Arc<Self>, room: Uuid, only: Option<Uuid>, why: &str, change: impl FnOnce(&mut Call)) {
        let ended = {
            let mut calls = self.calls.lock().expect("calls");
            let Some(call) = calls.get_mut(&room).filter(|c| only.is_none_or(|id| c.id == id)) else { return };
            let before = (call.people.len(), call.ringing.len());
            change(call);
            if before == (call.people.len(), call.ringing.len()) {
                return;
            }
            if call.over() { calls.remove(&room) } else { None }
        };
        self.tell_call(room, if ended.is_some() { why } else { "" }).await;
        if let Some(call) = ended {
            if let Err(err) = self.write_down(room, &call).await {
                eprintln!("A call was not written down: {err:?}");
            }
        }
    }

    /// The one line that stays: how long it was, or that nobody came.
    async fn write_down(&self, room: Uuid, call: &Call) -> Result<()> {
        let mut client = self.client().await?;
        let tx = crate::db::begin(&mut client).await?;
        // Whoever has begun it may have left the conversation since, or it may be gone
        if hold(&tx, call.by.id, room).await.is_err() {
            return Ok(());
        }
        let said = match call.talks {
            Some(since) => note(&tx, room, call.by.id, "call", None, &since.elapsed().as_secs().to_string()).await?,
            None => note(&tx, room, call.by.id, "missed", None, "").await?,
        };
        let people = people_of(&tx, room, said.number).await?;
        tx.commit().await?;
        self.tell(&people, &news(room, &said));
        Ok(())
    }

    /// Tells everybody in the conversation how the call is now. The lock is held until it is said, so that the last one
    /// that arrives is the newest.
    async fn tell_call(self: &Arc<Self>, room: Uuid, why: &str) {
        if self.try_to_tell(room, why).await {
            return;
        }
        // Otherwise it would go on ringing for a call that is over
        let (talk, why) = (self.clone(), why.to_owned());
        tokio::spawn(async move {
            for wait in [1, 2, 5, 10, 30, 60] {
                tokio::time::sleep(Duration::from_secs(wait)).await;
                if talk.try_to_tell(room, &why).await {
                    return;
                }
            }
        });
    }
    async fn try_to_tell(&self, room: Uuid, why: &str) -> bool {
        let ask = async { people_of(&self.client().await?, room, i64::MAX).await };
        // Why not is in the log
        let Ok(people) = ask.await else { return false };
        let calls = self.calls.lock().expect("calls");
        self.tell(&people, &json!({ "type": "call", "room": room, "call": calls.get(&room).map(|c| c.shown(room)), "why": why }));
        true
    }

    /// Somebody is not in the conversation any more.
    pub(super) async fn out_of_call(self: &Arc<Self>, room: Uuid, user: Uuid) {
        self.change_call(room, None, "ended", |c| {
            c.people.retain(|p| p.id != user);
            c.ringing.retain(|p| *p != user);
        })
        .await;
    }
    /// The conversation is gone.
    pub(super) fn no_call(&self, room: Uuid) {
        self.calls.lock().expect("calls").remove(&room);
    }

    /// `out`: the person was signed out. Otherwise the page may come back.
    pub(super) async fn line_ended(self: &Arc<Self>, user: Uuid, line: Uuid, out: bool) {
        let rooms: Vec<Uuid> = {
            let calls = self.calls.lock().expect("calls");
            calls.iter().filter(|(_, c)| c.people.iter().any(|p| p.id == user && p.line == line)).map(|(id, _)| *id).collect()
        };
        for room in rooms {
            if out {
                self.change_call(room, None, "ended", |c| c.people.retain(|p| p.line != line)).await;
                continue;
            }
            let lost = Instant::now();
            if let Some(part) = self.calls.lock().expect("calls").get_mut(&room).and_then(|c| c.people.iter_mut().find(|p| p.line == line)) {
                (part.away, part.lost) = (true, Some(lost));
            }
            self.tell_call(room, "").await;
            let talk = self.clone();
            tokio::spawn(async move {
                tokio::time::sleep(talk.away).await;
                talk.change_call(room, None, "ended", |c| c.people.retain(|p| p.line != line || p.lost != Some(lost))).await;
            });
        }
    }

    /// What a page says on its line counts only for the call that this line is in.
    pub(super) async fn said(&self, line: Uuid, text: &str) {
        let Ok(said) = serde_json::from_str::<Said>(text) else { return };
        match said {
            Said::Signal { room, to, data } => {
                let calls = self.calls.lock().expect("calls");
                let Some(call) = calls.get(&room) else { return };
                let (Some(from), Some(to)) = (call.people.iter().find(|p| p.line == line), call.people.iter().find(|p| p.peer == to)) else { return };
                self.hub.send_line(to.id, to.line, &json!({ "type": "signal", "room": room, "from": from.peer, "place": from.place, "data": data }));
            }
            Said::Me { room, muted, camera, sharing, hand } => {
                {
                    let mut calls = self.calls.lock().expect("calls");
                    let Some(own) = calls.get_mut(&room).and_then(|c| c.people.iter_mut().find(|p| p.line == line)) else { return };
                    (own.muted, own.camera, own.sharing, own.hand) = (muted, camera, sharing, hand);
                }
                self.try_to_tell(room, "").await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_turn_server_can_check_the_access() {
        // The name must be a time and something, and the password HMAC-SHA1 of it: that is what coturn expects
        let turn = Turn { urls: vec!["turn:talk.example.com:3478".into()], secret: "north".into() };
        let (tom, lena) = (Uuid::new_v4(), Uuid::new_v4());
        let one = access(&turn, tom, 1_000_000);
        let name = one[0]["username"].as_str().unwrap();
        assert!(name.starts_with("1022400:"));
        let mut mac = Hmac::<sha1::Sha1>::new_from_slice(b"north").unwrap();
        mac.update(name.as_bytes());
        let code = base64::engine::general_purpose::STANDARD.decode(one[0]["credential"].as_str().unwrap()).unwrap();
        mac.verify_slice(&code).unwrap();
        // One person cannot get many names, and no two people get the same
        assert_eq!(one, access(&turn, tom, 1_000_700));
        assert_ne!(name, access(&turn, lena, 1_000_000)[0]["username"].as_str().unwrap());
        assert!(!name.contains(&tom.simple().to_string()[..8]));
    }
}
