//! CUSP indexer (M8 prototype): Yellowstone gRPC -> Carbon -> Postgres, plus the read API apps use instead of
//! `getProgramAccounts`.
//!
//!   cusp-indexer [run|ingest|serve] --db postgres://localhost/cusp
//!     ingest, run: --grpc http://127.0.0.1:10000 --rpc http://127.0.0.1:8899 [--program <id>] [--margin 32] [--x-token T]
//!     serve, run:  [--listen 127.0.0.1:8787]
//!
//! `run` (the default) does both in one process. Running `ingest` and `serve` separately keeps the read API up while
//! ingestion restarts; reads that need a newer slot than the cursor wait, then get 503.
//! Environment equivalents: CUSP_GRPC, CUSP_RPC, DATABASE_URL, CUSP_INDEXER_LISTEN, CUSP_PROGRAM_ID, X_TOKEN.

mod api;
mod bootstrap;
mod sink;
mod store;
mod stream;

use std::{collections::HashMap, env, str::FromStr};

use carbon_core::pipeline::{Pipeline, ShutdownStrategy};
use carbon_cusp_decoder::{CuspDecoder, PROGRAM_ID};
use solana_pubkey::Pubkey;

fn args() -> (String, HashMap<String, String>) {
    let mut out = HashMap::new();
    let mut it = env::args().skip(1).peekable();
    let mode = match it.peek() {
        Some(m) if !m.starts_with("--") => it.next().unwrap(),
        _ => "run".to_string(),
    };
    while let Some(a) = it.next() {
        if let Some(k) = a.strip_prefix("--") {
            let v = it.next().unwrap_or_else(|| panic!("--{k} needs a value"));
            out.insert(k.to_string(), v);
        } else {
            panic!("unexpected argument {a}");
        }
    }
    (mode, out)
}

fn pick(a: &HashMap<String, String>, flag: &str, var: &str) -> Option<String> {
    a.get(flag).cloned().or_else(|| env::var(var).ok())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info,sqlx=warn"))
        .init();
    let (mode, a) = args();
    let (ingest, serve) = match mode.as_str() {
        "run" => (true, true),
        "ingest" => (true, false),
        "serve" => (false, true),
        m => panic!("unknown mode {m}: run, ingest or serve"),
    };
    let need = |flag: &str, var: &str| {
        pick(&a, flag, var).unwrap_or_else(|| panic!("--{flag} (or {var}) is required"))
    };
    let db = need("db", "DATABASE_URL");
    let listen =
        pick(&a, "listen", "CUSP_INDEXER_LISTEN").unwrap_or_else(|| "127.0.0.1:8787".into());
    let program = match pick(&a, "program", "CUSP_PROGRAM_ID") {
        Some(p) => Pubkey::from_str(&p).map_err(|e| format!("bad program id: {e:?}"))?,
        None => PROGRAM_ID,
    };
    let margin: u64 = pick(&a, "margin", "CUSP_REPLAY_MARGIN")
        .map(|m| m.parse().expect("--margin"))
        .unwrap_or(32);

    let pool = store::connect(&db).await?;
    log::info!(
        "program {program}; cursor {:?}",
        store::cursor(&pool).await?
    );

    if serve {
        let listener = tokio::net::TcpListener::bind(&listen).await?;
        log::info!("read API on http://{listen}");
        let router = api::router(api::Api {
            pool: pool.clone(),
            program,
        });
        let server = async move {
            if let Err(e) = axum::serve(listener, router).await {
                log::error!("read API stopped: {e}");
                std::process::exit(71);
            }
        };
        if !ingest {
            server.await;
            return Ok(());
        }
        tokio::spawn(server);
    }

    let grpc = need("grpc", "CUSP_GRPC");
    let rpc = need("rpc", "CUSP_RPC");
    let datasource = stream::ResumableYellowstone {
        endpoint: grpc,
        x_token: pick(&a, "x-token", "X_TOKEN"),
        rpc,
        program,
        pool: pool.clone(),
        margin,
    };
    Pipeline::builder()
        .datasource(datasource)
        .account(CuspDecoder, sink::AccountSink { pool: pool.clone() })
        .account_deletions(sink::DeletionSink { pool: pool.clone() })
        .slot_status(sink::CursorSink { pool: pool.clone() })
        .shutdown_strategy(ShutdownStrategy::Immediate)
        .channel_buffer_size(100_000)
        .build()?
        .run()
        .await?;
    Ok(())
}
