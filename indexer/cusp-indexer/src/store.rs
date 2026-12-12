//! Postgres storage: one row per CUSP-owned account (raw bytes plus the decoded body), and a cursor.
//!
//! Ordering rules, so replays and out-of-order arrivals converge to the chain's state:
//! - an update at slot `s` applies over a row at slot `< s`, or over a live row at slot `s` (later writes in the same
//!   slot arrive later on the stream and replay in the same order);
//! - a deletion at slot `s` applies over any row at slot `<= s`, so within one slot a close wins;
//! - the cursor only moves forward, and only on a confirmed slot status, which Yellowstone sends after every message
//!   of that slot: `cursor >= s` means slot `s` is fully applied.

use sqlx::{postgres::PgPoolOptions, PgPool, Row};

pub const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS cusp_accounts (
  pubkey     bytea PRIMARY KEY,
  kind       text,
  slot       bigint NOT NULL,
  lamports   bigint NOT NULL,
  data       bytea NOT NULL,
  decoded    jsonb,
  deleted    boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cusp_accounts_live_kind ON cusp_accounts (kind) WHERE NOT deleted;
CREATE TABLE IF NOT EXISTS cusp_cursor (
  id         int PRIMARY KEY CHECK (id = 1),
  slot       bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cusp_stream_log (
  id        bigserial PRIMARY KEY,
  at        timestamptz NOT NULL DEFAULT now(),
  event     text NOT NULL,
  cursor    bigint,
  from_slot bigint,
  detail    text
);
"#;

pub async fn connect(url: &str) -> anyhow_lite::Result<PgPool> {
    let pool = PgPoolOptions::new().max_connections(8).connect(url).await?;
    // `serve` and `ingest` may start together; CREATE ... IF NOT EXISTS is not safe concurrently in Postgres.
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(727431)")
        .execute(&mut *tx)
        .await?;
    sqlx::raw_sql(SCHEMA).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(pool)
}

pub async fn cursor(pool: &PgPool) -> anyhow_lite::Result<Option<u64>> {
    let row = sqlx::query("SELECT slot FROM cusp_cursor WHERE id = 1")
        .fetch_optional(pool)
        .await?;
    Ok(row.map(|r| r.get::<i64, _>(0) as u64))
}

pub async fn advance_cursor(pool: &PgPool, slot: u64) -> anyhow_lite::Result<()> {
    sqlx::query(
        "INSERT INTO cusp_cursor (id, slot) VALUES (1, $1)
         ON CONFLICT (id) DO UPDATE SET slot = GREATEST(cusp_cursor.slot, excluded.slot), updated_at = now()",
    )
    .bind(slot as i64)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn log_event(
    pool: &PgPool,
    event: &str,
    cursor: Option<u64>,
    from_slot: Option<u64>,
    detail: &str,
) -> anyhow_lite::Result<()> {
    sqlx::query(
        "INSERT INTO cusp_stream_log (event, cursor, from_slot, detail) VALUES ($1, $2, $3, $4)",
    )
    .bind(event)
    .bind(cursor.map(|c| c as i64))
    .bind(from_slot.map(|c| c as i64))
    .bind(detail)
    .execute(pool)
    .await?;
    Ok(())
}

pub struct AccountRow<'a> {
    pub pubkey: &'a [u8],
    pub kind: Option<&'a str>,
    pub slot: u64,
    pub lamports: u64,
    pub data: &'a [u8],
    pub decoded: Option<serde_json::Value>,
}

/// Returns whether the row changed (false when a newer state is already stored).
pub async fn upsert<'e, E: sqlx::PgExecutor<'e>>(
    ex: E,
    a: &AccountRow<'_>,
) -> anyhow_lite::Result<bool> {
    let r = sqlx::query(
        "INSERT INTO cusp_accounts (pubkey, kind, slot, lamports, data, decoded, deleted) VALUES ($1, $2, $3, $4, $5, $6, false)
         ON CONFLICT (pubkey) DO UPDATE SET kind = excluded.kind, slot = excluded.slot, lamports = excluded.lamports,
           data = excluded.data, decoded = excluded.decoded, deleted = false, updated_at = now()
         WHERE cusp_accounts.slot < excluded.slot OR (cusp_accounts.slot = excluded.slot AND NOT cusp_accounts.deleted)",
    )
    .bind(a.pubkey)
    .bind(a.kind)
    .bind(a.slot as i64)
    .bind(a.lamports as i64)
    .bind(a.data)
    .bind(&a.decoded)
    .execute(ex)
    .await?;
    Ok(r.rows_affected() > 0)
}

/// Marks an account closed at `slot`. Unknown accounts are ignored: deletions are derived from every zero-balance
/// account a CUSP transaction touched, most of which (temporary token accounts) were never CUSP-owned.
pub async fn delete(pool: &PgPool, pubkey: &[u8], slot: u64) -> anyhow_lite::Result<bool> {
    let r = sqlx::query(
        "UPDATE cusp_accounts SET deleted = true, slot = $2, lamports = 0, data = '\\x'::bytea, decoded = NULL, updated_at = now()
         WHERE pubkey = $1 AND slot <= $2 AND NOT (deleted AND slot = $2)",
    )
    .bind(pubkey)
    .bind(slot as i64)
    .execute(pool)
    .await?;
    Ok(r.rows_affected() > 0)
}

/// After a snapshot at `slot` that listed exactly `present`, every other older row is gone from the chain.
pub async fn delete_absent(
    pool: &PgPool,
    present: &[Vec<u8>],
    slot: u64,
) -> anyhow_lite::Result<u64> {
    let r = sqlx::query(
        "UPDATE cusp_accounts SET deleted = true, slot = $2, lamports = 0, data = '\\x'::bytea, decoded = NULL, updated_at = now()
         WHERE NOT deleted AND slot < $2 AND NOT (pubkey = ANY($1))",
    )
    .bind(present)
    .bind(slot as i64)
    .execute(pool)
    .await?;
    Ok(r.rows_affected())
}

/// A tiny error type so the crate does not need anyhow.
pub mod anyhow_lite {
    pub type Error = Box<dyn std::error::Error + Send + Sync + 'static>;
    pub type Result<T> = std::result::Result<T, Error>;
}

/// Ordering rules against a real Postgres. Set CUSP_TEST_DATABASE_URL to an empty scratch database to run them.
#[cfg(test)]
mod tests {
    use super::*;

    async fn pool() -> Option<PgPool> {
        let url = std::env::var("CUSP_TEST_DATABASE_URL").ok()?;
        let pool = connect(&url).await.expect("connect");
        sqlx::raw_sql("TRUNCATE cusp_accounts, cusp_cursor, cusp_stream_log")
            .execute(&pool)
            .await
            .unwrap();
        Some(pool)
    }

    async fn state(pool: &PgPool, k: u8) -> Option<(i64, bool, Vec<u8>)> {
        sqlx::query("SELECT slot, deleted, data FROM cusp_accounts WHERE pubkey = $1")
            .bind(vec![k; 32])
            .fetch_optional(pool)
            .await
            .unwrap()
            .map(|r| (r.get(0), r.get(1), r.get(2)))
    }

    fn row(k: &[u8], slot: u64, data: &'static [u8]) -> AccountRow<'static> {
        AccountRow {
            pubkey: Box::leak(k.to_vec().into_boxed_slice()),
            kind: Some("Block"),
            slot,
            lamports: 1,
            data,
            decoded: None,
        }
    }

    // One test, so the two scenarios never truncate the shared scratch database under each other.
    #[tokio::test]
    async fn ordering_rules() {
        let Some(p) = pool().await else {
            return eprintln!("CUSP_TEST_DATABASE_URL not set: skipped");
        };
        replays_and_out_of_order_arrivals_converge(&p).await;
        sqlx::raw_sql("TRUNCATE cusp_accounts, cusp_cursor")
            .execute(&p)
            .await
            .unwrap();
        snapshot_removes_what_it_does_not_list_and_cursor_only_moves_forward(&p).await;
    }

    async fn replays_and_out_of_order_arrivals_converge(p: &PgPool) {
        let k = [1u8; 32];
        assert!(upsert(p, &row(&k, 10, b"a")).await.unwrap());
        assert!(upsert(p, &row(&k, 12, b"b")).await.unwrap());
        assert!(
            !upsert(p, &row(&k, 11, b"stale")).await.unwrap(),
            "an older write never overwrites a newer one"
        );
        assert!(
            upsert(p, &row(&k, 12, b"c")).await.unwrap(),
            "a later write in the same slot does"
        );
        assert_eq!(state(p, 1).await, Some((12, false, b"c".to_vec())));
        // A close at slot 12 wins over any write at slot 12, in either arrival order.
        assert!(delete(p, &k, 12).await.unwrap());
        assert!(!upsert(p, &row(&k, 12, b"late")).await.unwrap());
        assert!(
            !delete(p, &k, 12).await.unwrap(),
            "replaying the close is a no-op"
        );
        assert_eq!(state(p, 1).await, Some((12, true, vec![])));
        // Recreated later (a PDA reused): live again.
        assert!(upsert(p, &row(&k, 13, b"d")).await.unwrap());
        assert!(
            !delete(p, &k, 12).await.unwrap(),
            "an older close never deletes a newer account"
        );
        assert_eq!(state(p, 1).await, Some((13, false, b"d".to_vec())));
        assert!(
            !delete(p, &[9u8; 32], 20).await.unwrap(),
            "closes of accounts never held are ignored"
        );
    }

    async fn snapshot_removes_what_it_does_not_list_and_cursor_only_moves_forward(p: &PgPool) {
        upsert(p, &row(&[2u8; 32], 5, b"x")).await.unwrap();
        upsert(p, &row(&[3u8; 32], 5, b"y")).await.unwrap();
        upsert(p, &row(&[4u8; 32], 40, b"newer than the snapshot"))
            .await
            .unwrap();
        assert_eq!(delete_absent(p, &[vec![2u8; 32]], 30).await.unwrap(), 1);
        assert_eq!(state(p, 3).await.map(|s| s.1), Some(true));
        assert_eq!(state(p, 2).await.map(|s| s.1), Some(false));
        assert_eq!(
            state(p, 4).await.map(|s| s.1),
            Some(false),
            "rows newer than the snapshot are kept"
        );
        advance_cursor(p, 50).await.unwrap();
        advance_cursor(p, 45).await.unwrap();
        assert_eq!(cursor(p).await.unwrap(), Some(50));
    }
}
