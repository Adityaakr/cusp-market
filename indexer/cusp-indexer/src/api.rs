//! Read API: the indexed replacement for `getProgramAccounts`.
//!
//!   GET /v1/health                                  -> { program, slot, live, deleted }
//!   GET /v1/accounts?kind=Block&memcmp=8:<base58>&min_slot=N[&include_deleted=1]
//!                                                   -> { slot, accounts: [{ pubkey, lamports, slot, kind, data }] }
//!   GET /v1/accounts/<pubkey>?min_slot=N            -> { slot, account: {...} | null }
//!
//! `data` is the account's raw bytes in base64, exactly what RPC returns, so clients decode with the same coder.
//! `memcmp` (repeatable) has RPC's meaning: the bytes at `offset` equal the base58 value. `slot` is the cursor: every
//! slot up to it is fully applied. With `min_slot`, the API waits up to 2 s for the cursor to reach it, then answers
//! 503, so a client can read its own confirmed write. `include_deleted=1` also lists closed accounts (with
//! `"deleted": true`, empty data, and the slot of the close), which reconciliation needs.

use std::time::Duration;

use axum::{
    extract::{Path, RawQuery, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::json;
use solana_pubkey::Pubkey;
use sqlx::{PgPool, Postgres, QueryBuilder, Row};

use crate::store;

#[derive(Clone)]
pub struct Api {
    pub pool: PgPool,
    pub program: Pubkey,
}

pub fn router(api: Api) -> Router {
    Router::new()
        .route("/v1/health", get(health))
        .route("/v1/accounts", get(list))
        .route("/v1/accounts/{pubkey}", get(one))
        .with_state(api)
}

fn err(code: StatusCode, msg: impl Into<String>) -> Response {
    (code, Json(json!({ "error": msg.into() }))).into_response()
}

fn params(q: &Option<String>) -> Vec<(String, String)> {
    q.as_deref()
        .unwrap_or("")
        .split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            (k.to_string(), v.replace("%3A", ":").replace("%3a", ":"))
        })
        .collect()
}

/// The cursor, after waiting up to 2 s for it to reach `min_slot`. Err(503) if it does not.
async fn fresh_cursor(pool: &PgPool, min_slot: Option<u64>) -> Result<u64, Response> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    loop {
        let c = store::cursor(pool)
            .await
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        match (c, min_slot) {
            (Some(c), None) => return Ok(c),
            (Some(c), Some(m)) if c >= m => return Ok(c),
            _ if tokio::time::Instant::now() >= deadline => {
                return Err(err(
                    StatusCode::SERVICE_UNAVAILABLE,
                    format!(
                        "indexer at slot {}, behind min_slot {}",
                        c.map_or("none".into(), |c| c.to_string()),
                        min_slot.unwrap_or(0)
                    ),
                ))
            }
            _ => tokio::time::sleep(Duration::from_millis(50)).await,
        }
    }
}

async fn health(State(api): State<Api>) -> Response {
    let counts = sqlx::query("SELECT count(*) FILTER (WHERE NOT deleted), count(*) FILTER (WHERE deleted) FROM cusp_accounts").fetch_one(&api.pool).await;
    let slot = store::cursor(&api.pool).await;
    match (counts, slot) {
        (Ok(r), Ok(slot)) => Json(json!({ "program": api.program.to_string(), "slot": slot, "live": r.get::<i64, _>(0), "deleted": r.get::<i64, _>(1) })).into_response(),
        (Err(e), _) => err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        (_, Err(e)) => err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

fn account_json(r: &sqlx::postgres::PgRow) -> serde_json::Value {
    let pubkey: Vec<u8> = r.get("pubkey");
    let data: Vec<u8> = r.get("data");
    json!({
        "pubkey": bs58::encode(pubkey).into_string(),
        "lamports": r.get::<i64, _>("lamports"),
        "slot": r.get::<i64, _>("slot"),
        "kind": r.get::<Option<String>, _>("kind"),
        "data": B64.encode(data),
        "deleted": r.get::<bool, _>("deleted"),
    })
}

async fn list(State(api): State<Api>, RawQuery(q): RawQuery) -> Response {
    let mut kind: Option<String> = None;
    let mut min_slot: Option<u64> = None;
    let mut memcmp: Vec<(i32, Vec<u8>)> = vec![];
    let mut include_deleted = false;
    for (k, v) in params(&q) {
        match k.as_str() {
            "kind" => kind = Some(v),
            "include_deleted" => include_deleted = v == "1" || v == "true",
            "min_slot" => match v.parse() {
                Ok(s) => min_slot = Some(s),
                Err(_) => return err(StatusCode::BAD_REQUEST, "min_slot must be an integer"),
            },
            "memcmp" => {
                let Some((off, val)) = v.split_once(':') else {
                    return err(StatusCode::BAD_REQUEST, "memcmp is offset:base58");
                };
                let (Ok(off), Ok(bytes)) = (off.parse::<i32>(), bs58::decode(val).into_vec())
                else {
                    return err(StatusCode::BAD_REQUEST, "memcmp is offset:base58");
                };
                if off < 0 || bytes.is_empty() {
                    return err(
                        StatusCode::BAD_REQUEST,
                        "memcmp offset must be >= 0 and bytes non-empty",
                    );
                }
                memcmp.push((off, bytes));
            }
            _ => return err(StatusCode::BAD_REQUEST, format!("unknown parameter {k}")),
        }
    }
    // Read the cursor first: rows are at least as new as it.
    let slot = match fresh_cursor(&api.pool, min_slot).await {
        Ok(s) => s,
        Err(r) => return r,
    };
    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(
        "SELECT pubkey, lamports, slot, kind, data, deleted FROM cusp_accounts WHERE ",
    );
    qb.push(if include_deleted {
        "true"
    } else {
        "NOT deleted"
    });
    if let Some(k) = &kind {
        qb.push(" AND kind = ").push_bind(k.clone());
    }
    for (off, bytes) in &memcmp {
        qb.push(" AND substring(data from ")
            .push_bind(off + 1)
            .push(" for ")
            .push_bind(bytes.len() as i32)
            .push(") = ")
            .push_bind(bytes.clone());
    }
    qb.push(" ORDER BY pubkey");
    match qb.build().fetch_all(&api.pool).await {
        Ok(rows) => {
            log::debug!(
                "list kind={kind:?} memcmp={} min_slot={min_slot:?} at cursor {slot}: {} rows",
                memcmp.len(),
                rows.len()
            );
            Json(json!({ "slot": slot, "accounts": rows.iter().map(account_json).collect::<Vec<_>>() })).into_response()
        }
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn one(
    State(api): State<Api>,
    Path(pubkey): Path<String>,
    RawQuery(q): RawQuery,
) -> Response {
    let Ok(key) = pubkey.parse::<Pubkey>() else {
        return err(StatusCode::BAD_REQUEST, "bad pubkey");
    };
    let min_slot = params(&q)
        .into_iter()
        .find(|(k, _)| k == "min_slot")
        .and_then(|(_, v)| v.parse().ok());
    let slot = match fresh_cursor(&api.pool, min_slot).await {
        Ok(s) => s,
        Err(r) => return r,
    };
    match sqlx::query("SELECT pubkey, lamports, slot, kind, data, deleted FROM cusp_accounts WHERE pubkey = $1 AND NOT deleted")
        .bind(key.as_ref())
        .fetch_optional(&api.pool)
        .await
    {
        Ok(row) => Json(json!({ "slot": slot, "account": row.as_ref().map(account_json) })).into_response(),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}
