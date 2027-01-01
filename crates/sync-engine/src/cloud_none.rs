//! Files that are fetched only when somebody opens them: Windows alone can do that (see `cloud.rs`). Here no folder can
//! be set to it, so most of this is never reached.

use crate::api::Api;
use crate::journal::Journal;
pub use crate::known::*;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const POSSIBLE: bool = false;

pub struct Connection;
pub type Give = ();

fn no<T>() -> io::Result<T> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "only Windows can do that",
    ))
}

pub fn register(_: &Path) -> io::Result<()> {
    no()
}
pub fn registered(_: &Path) -> bool {
    false
}
pub fn unregister(_: &Path) -> io::Result<()> {
    no()
}
pub fn connect(_: &Path, _: Arc<Give>) -> io::Result<Connection> {
    no()
}
pub fn from_server(_: Api, _: PathBuf) -> Arc<Give> {
    Arc::new(())
}
pub fn begin(_: &Path, _: &Journal, _: &Api) -> Option<Connection> {
    None
}
pub fn bring(_: &Path) -> io::Result<()> {
    no()
}
pub fn create(_: &Path, _: i64, _: &Known) -> io::Result<()> {
    no()
}
pub fn known(_: &Path) -> io::Result<Known> {
    no()
}
pub fn free(_: &Path, _: &Known) -> io::Result<()> {
    no()
}
