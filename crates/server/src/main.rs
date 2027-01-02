//! The part of the 6DAiNAS Cloud server that is written in Rust. nginx sends it the addresses it is
//! responsible for, and it asks the API who a request comes from. See docs/adr/ADR-027.

mod boards;
mod config;
mod connect;
mod db;
mod error;
mod guard;
mod key;
mod mail;
mod office;
mod talk;
mod time;
mod turns;
mod who;

use axum::extract::State;
use axum::http::{header, HeaderValue, StatusCode};
use axum::middleware::map_response;
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use std::future::IntoFuture;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

/// The same as those of the API, see apps/api/src/common/security-headers.ts.
async fn headers(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert("cross-origin-resource-policy", HeaderValue::from_static("same-site"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.entry(header::CONTENT_SECURITY_POLICY).or_insert(HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"));
    response
}

async fn health(State(db): State<deadpool_postgres::Pool>) -> StatusCode {
    let ask = async { db.get().await.ok()?.query_opt("SELECT 1 FROM talk_rooms LIMIT 1", &[]).await.ok() };
    match tokio::time::timeout(Duration::from_secs(4), ask).await {
        Ok(Some(_)) => StatusCode::NO_CONTENT,
        _ => StatusCode::SERVICE_UNAVAILABLE,
    }
}

/// For the health check of the container, which has no other program for it.
async fn ask_health(port: u16) -> Result<(), String> {
    let answer = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(4)).build().map_err(|e| e.to_string())?.get(format!("http://127.0.0.1:{port}/health")).send().await.map_err(|e| e.to_string())?;
    if answer.status().is_success() { Ok(()) } else { Err("The service is not ready.".into()) }
}

async fn stop_signal() {
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("signals");
    tokio::select! {
        _ = term.recv() => {}
        _ = tokio::signal::ctrl_c() => {}
    }
}

async fn run() -> Result<(), String> {
    // Two libraries could bring their own encryption, so it is chosen here
    let _ = connect::provider().install_default();
    let config = config::Config::from_env()?;
    if std::env::args().nth(1).as_deref() == Some("health") {
        return ask_health(config.port).await;
    }
    let manager = deadpool_postgres::Manager::from_config(
        config.database.clone(),
        tokio_postgres::NoTls,
        deadpool_postgres::ManagerConfig { recycling_method: deadpool_postgres::RecyclingMethod::Verified },
    );
    let db = deadpool_postgres::Pool::builder(manager)
        .max_size(8)
        .runtime(deadpool_postgres::Runtime::Tokio1)
        .wait_timeout(Some(Duration::from_secs(5)))
        .create_timeout(Some(Duration::from_secs(5)))
        .recycle_timeout(Some(Duration::from_secs(5)))
        .build()
        .map_err(|err| format!("FATAL: {err}"))?;
    let api = Arc::new(who::Api::new(&config.api)?);
    let dialer = Arc::new(connect::Dialer::new(guard::Guard::new(&config.allowed_private_hosts))?);
    let key = Arc::new(key::ServerKey::new(&config.data_dir));
    let office = office::Offices::new(config.office, db.clone(), key.clone(), api.clone())?;
    let boards = boards::routes(db.clone(), api.clone());
    let talk = talk::routes(db.clone(), api.clone(), config.talk_check, config.talk_rings, config.talk_away, config.turn);
    let mail = mail::Mail::new(db.clone(), key, api, dialer, guard::Guard::new(&config.picture_hosts));

    let tidy = mail.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            tidy.tidy();
        }
    });

    let app = Router::new()
        .route("/health", get(health).with_state(db))
        .nest("/api/v1/mail", mail::routes(mail.clone()))
        .nest("/api/v1/office", office::routes(office.clone()))
        .nest("/api/v1/talk", talk)
        .nest("/api/v1", boards)
        // For the office server alone. nginx does not pass these addresses on.
        .nest("/wopi", office::wopi::routes(office.clone()))
        // From nginx, which passes on only this one
        .route("/office-line", get(office::socket::open).with_state(office))
        .fallback(|| async { error::fail(StatusCode::NOT_FOUND, "NOT_FOUND", "This address does not exist.") })
        .layer(map_response(headers));
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", config.port)).await.map_err(|err| format!("FATAL: Port {}: {err}", config.port))?;
    println!("The services listen on port {}", listener.local_addr().map_or(config.port, |a| a.port()));
    let (stopped, stop) = tokio::sync::oneshot::channel();
    let server = tokio::spawn(axum::serve(listener, app).with_graceful_shutdown(async { let _ = stop.await; }).into_future());
    stop_signal().await;
    // Whoever pressed "Send" counts on it, so no mail waits any longer, and one that is just being put together
    // still gets its turn. docker-compose.yml gives 40 seconds for this.
    mail.outbox.hurry();
    let _ = stopped.send(());
    let _ = tokio::time::timeout(Duration::from_secs(15), server).await;
    mail.outbox.finish(Duration::from_secs(20)).await;
    Ok(())
}

fn main() -> ExitCode {
    let done = if std::env::args().nth(1).as_deref() == Some(mail::reader::ARGUMENT) {
        mail::reader::work()
    } else {
        tokio::runtime::Builder::new_multi_thread().enable_all().build().map_err(|err| format!("FATAL: {err}")).and_then(|runtime| runtime.block_on(run()))
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
