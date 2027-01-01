//! Limits how much of something happens at once: for everybody together, and for each person, so that one
//! whose mail server does not answer does not keep the others waiting.

use crate::error::{fail, Result};
use axum::http::StatusCode;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use uuid::Uuid;

pub struct Turns {
    all: Arc<Semaphore>,
    own: Mutex<HashMap<Uuid, Arc<Semaphore>>>,
    each: usize,
    patience: Duration,
}

pub struct Turn {
    _own: OwnedSemaphorePermit,
    _all: OwnedSemaphorePermit,
}

impl Turns {
    pub fn new(all: usize, each: usize, patience: Duration) -> Self {
        Self { all: Arc::new(Semaphore::new(all)), own: Mutex::default(), each, patience }
    }

    pub async fn take(&self, user: Uuid) -> Result<Turn> {
        let own = self.own.lock().expect("turns").entry(user).or_insert_with(|| Arc::new(Semaphore::new(self.each))).clone();
        // First the own one: whoever waits for it must not hold a place that others could use
        let both = async { Some(Turn { _own: own.acquire_owned().await.ok()?, _all: self.all.clone().acquire_owned().await.ok()? }) };
        tokio::time::timeout(self.patience, both).await.ok().flatten().ok_or_else(|| fail(StatusCode::SERVICE_UNAVAILABLE, "BUSY", "Too much is going on at once. Try again in a moment."))
    }

    pub fn tidy(&self) {
        self.own.lock().expect("turns").retain(|_, own| Arc::strong_count(own) > 1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn one_person_does_not_take_every_place() {
        let turns = Turns::new(3, 2, Duration::from_millis(20));
        let (busy, other) = (Uuid::new_v4(), Uuid::new_v4());
        let held = (turns.take(busy).await.unwrap(), turns.take(busy).await.unwrap());
        assert!(turns.take(busy).await.is_err());
        let last = turns.take(other).await.unwrap();
        drop(held);
        assert!(turns.take(busy).await.is_ok());
        drop(last);
        turns.tidy();
        assert!(turns.own.lock().unwrap().is_empty());
    }
}
