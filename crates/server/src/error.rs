//! Errors as the API sends them, so that the pages treat both the same.

use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};
use std::borrow::Cow;

pub type Result<T> = std::result::Result<T, Failure>;

#[derive(Debug, Clone)]
pub struct Failure {
    pub status: StatusCode,
    pub code: Cow<'static, str>,
    pub message: Cow<'static, str>,
    /// An answer of the API, passed on as it came
    pub answer: Option<Value>,
}

pub fn fail(status: StatusCode, code: &'static str, message: impl Into<Cow<'static, str>>) -> Failure {
    Failure { status, code: code.into(), message: message.into(), answer: None }
}

pub fn invalid(message: impl Into<Cow<'static, str>>) -> Failure {
    fail(StatusCode::BAD_REQUEST, "VALIDATION_ERROR", message)
}

/// The cause goes to the log, the person gets a number to find it there.
pub fn internal(cause: impl std::fmt::Display) -> Failure {
    let mut failure = fail(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR", "An unexpected error occurred.");
    let id = request_id();
    eprintln!("{id}: {cause}");
    failure.answer = Some(body(&failure, &id));
    failure
}

fn request_id() -> String {
    format!("req_{}", &uuid::Uuid::new_v4().simple().to_string()[..12])
}

fn body(f: &Failure, id: &str) -> Value {
    json!({ "code": f.code, "message": f.message, "statusCode": f.status.as_u16(), "requestId": id, "timestamp": crate::time::now_iso() })
}

impl From<deadpool_postgres::PoolError> for Failure {
    fn from(err: deadpool_postgres::PoolError) -> Self {
        internal(format!("The database cannot be reached: {err}"))
    }
}

impl From<tokio_postgres::Error> for Failure {
    fn from(err: tokio_postgres::Error) -> Self {
        // The account was deleted a moment ago
        if err.code() == Some(&tokio_postgres::error::SqlState::FOREIGN_KEY_VIOLATION) {
            return fail(StatusCode::CONFLICT, "CHANGED_MEANWHILE", "Something that this needs was removed a moment ago. Reload the page.");
        }
        if err.code() == Some(&tokio_postgres::error::SqlState::T_R_DEADLOCK_DETECTED) {
            return fail(StatusCode::SERVICE_UNAVAILABLE, "BUSY", "Two changes got in the way of each other. Try again.");
        }
        if err.code() == Some(&tokio_postgres::error::SqlState::DATETIME_FIELD_OVERFLOW) {
            return invalid("This date does not exist.");
        }
        // Without the details: they can name the values of a row
        internal(format!("Database: {}", err.as_db_error().map_or_else(|| err.to_string(), |e| format!("{} {}", e.code().code(), e.message()))))
    }
}

impl IntoResponse for Failure {
    fn into_response(mut self) -> Response {
        let answer = self.answer.take().unwrap_or_else(|| body(&self, &request_id()));
        let mut response = (self.status, Json(answer)).into_response();
        response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        response
    }
}
