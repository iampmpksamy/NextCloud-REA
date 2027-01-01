//! Keeps a folder in step with a 6DAiNAS Cloud server (ADR-006). `engine` holds the rules.

pub mod api;
pub mod autostart;
pub mod choice;
#[cfg_attr(not(windows), path = "cloud_none.rs")]
pub mod cloud;
pub mod disk;
pub mod engine;
pub mod journal;
pub mod keyring;
pub mod known;
pub mod line;
pub mod os;
pub mod runner;
pub mod scan;
pub mod setup;
