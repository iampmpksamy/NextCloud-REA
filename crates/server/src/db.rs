//! Changes in the database.

use crate::error::Result;
use deadpool_postgres::{Object, Transaction};

/// The same number as `SERVER_GATE` in apps/api/src/database/database.service.ts. Whoever replaces the whole server with a
/// backup holds it alone, so nothing is written meanwhile that would then be lost.
const SERVER_GATE: i64 = 620_114_008;

pub async fn begin(client: &mut Object) -> Result<Transaction<'_>> {
    let tx = client.transaction().await?;
    tx.execute("SELECT pg_advisory_xact_lock_shared($1)", &[&SERVER_GATE]).await?;
    Ok(tx)
}
