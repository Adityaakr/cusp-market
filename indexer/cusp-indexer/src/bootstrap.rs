//! Snapshot of every CUSP-owned account through RPC `getProgramAccounts`, with the slot it was read at.
//!
//! Only the indexer calls this: on first start (no cursor) and when the plugin can no longer replay a gap. Apps read
//! the indexer instead. The snapshot is written at its context slot, so stream updates older than it are ignored and
//! newer ones apply; rows the snapshot does not list are marked deleted.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use carbon_core::account::AccountDecoder;
use carbon_cusp_decoder::CuspDecoder;
use serde_json::{json, Value};
use solana_account::Account;
use solana_pubkey::Pubkey;
use sqlx::PgPool;

use crate::{
    sink::{kind_and_json, row_for},
    store::{self, anyhow_lite::Result},
};

pub async fn snapshot(rpc: &str, program: &Pubkey, pool: &PgPool) -> Result<u64> {
    let body = json!({
        "jsonrpc": "2.0", "id": 1, "method": "getProgramAccounts",
        "params": [program.to_string(), { "encoding": "base64", "commitment": "confirmed", "withContext": true }]
    });
    let res: Value = reqwest::Client::new()
        .post(rpc)
        .json(&body)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    if let Some(err) = res.get("error") {
        return Err(format!("getProgramAccounts: {err}").into());
    }
    let slot = res["result"]["context"]["slot"]
        .as_u64()
        .ok_or("getProgramAccounts: no context slot")?;
    let list = res["result"]["value"]
        .as_array()
        .ok_or("getProgramAccounts: no value")?;
    let mut present = Vec::with_capacity(list.len());
    let mut tx = pool.begin().await?;
    for item in list {
        let pubkey: Pubkey = item["pubkey"]
            .as_str()
            .ok_or("no pubkey")?
            .parse()
            .map_err(|e| format!("{e:?}"))?;
        let acc = &item["account"];
        let data = B64.decode(acc["data"][0].as_str().ok_or("no data")?)?;
        let account = Account {
            lamports: acc["lamports"].as_u64().ok_or("no lamports")?,
            data,
            owner: *program,
            executable: false,
            rent_epoch: 0,
        };
        let decoded = CuspDecoder.decode_account(&account);
        let (kind, json) = kind_and_json(decoded.as_ref().map(|d| &d.data));
        store::upsert(&mut *tx, &row_for(&pubkey, kind, slot, &account, json)).await?;
        present.push(pubkey.to_bytes().to_vec());
    }
    tx.commit().await?;
    let removed = store::delete_absent(pool, &present, slot).await?;
    store::advance_cursor(pool, slot).await?;
    log::info!(
        "snapshot at slot {slot}: {} accounts, {removed} rows no longer on chain",
        present.len()
    );
    Ok(slot)
}
