//! Carbon processors that write the stream into Postgres.
//!
//! Carbon's pipeline processes updates one at a time, in stream order, but only logs a processor error and moves on.
//! A skipped write would leave the store behind the cursor, so a failed write stops the process (exit code 70) before
//! anything later is committed; on restart the stream resumes from the cursor, which never passed the failed update.

use carbon_core::{
    account::AccountProcessorInputType,
    datasource::{AccountDeletion, SlotStatus, SlotStatusUpdate},
    error::CarbonResult,
    processor::Processor,
};
use carbon_cusp_decoder::accounts::CuspAccount;
use solana_account::Account;
use solana_pubkey::Pubkey;
use sqlx::PgPool;

use crate::store::{self, AccountRow};

fn fatal(what: &str, e: impl std::fmt::Display) -> ! {
    log::error!("{what}: {e}; stopping so the stream resumes from the durable cursor");
    std::process::exit(70)
}

pub fn kind_and_json(
    decoded: Option<&CuspAccount>,
) -> (Option<&'static str>, Option<serde_json::Value>) {
    let Some(d) = decoded else {
        return (None, None);
    };
    let kind = match d {
        CuspAccount::Bid(_) => "Bid",
        CuspAccount::BidBook(_) => "BidBook",
        CuspAccount::Block(_) => "Block",
        CuspAccount::Channel(_) => "Channel",
        CuspAccount::Config(_) => "Config",
        CuspAccount::Listing(_) => "Listing",
        CuspAccount::ModelEntry(_) => "ModelEntry",
        CuspAccount::Provider(_) => "Provider",
    };
    // `{"type": kind, "data": {...}}` from the decoder's serde derive; keep only the body.
    let json = serde_json::to_value(d)
        .ok()
        .and_then(|mut v| v.get_mut("data").map(serde_json::Value::take));
    (Some(kind), json)
}

pub fn row_for<'a>(
    pubkey: &'a Pubkey,
    kind: Option<&'a str>,
    slot: u64,
    account: &'a Account,
    decoded: Option<serde_json::Value>,
) -> AccountRow<'a> {
    AccountRow {
        pubkey: pubkey.as_ref(),
        kind,
        slot,
        lamports: account.lamports,
        data: &account.data,
        decoded,
    }
}

pub struct AccountSink {
    pub pool: PgPool,
}

impl Processor<AccountProcessorInputType<'_, CuspAccount>> for AccountSink {
    async fn process(
        &mut self,
        input: &AccountProcessorInputType<'_, CuspAccount>,
    ) -> CarbonResult<()> {
        let (kind, json) = kind_and_json(Some(&input.decoded_account.data));
        let row = row_for(
            &input.metadata.pubkey,
            kind,
            input.metadata.slot,
            input.raw_account,
            json,
        );
        match store::upsert(&self.pool, &row).await {
            Err(e) => fatal("account write failed", e),
            Ok(applied) => log::debug!(
                "{} {} at slot {}: {}",
                kind.unwrap_or("?"),
                input.metadata.pubkey,
                input.metadata.slot,
                if applied { "applied" } else { "older, skipped" }
            ),
        }
        Ok(())
    }
}

pub struct DeletionSink {
    pub pool: PgPool,
}

impl Processor<AccountDeletion> for DeletionSink {
    async fn process(&mut self, d: &AccountDeletion) -> CarbonResult<()> {
        match store::delete(&self.pool, d.pubkey.as_ref(), d.slot).await {
            Ok(true) => log::debug!("closed {} at slot {}", d.pubkey, d.slot),
            Ok(false) => {}
            Err(e) => fatal("deletion write failed", e),
        }
        Ok(())
    }
}

pub struct CursorSink {
    pub pool: PgPool,
}

impl Processor<SlotStatusUpdate> for CursorSink {
    async fn process(&mut self, s: &SlotStatusUpdate) -> CarbonResult<()> {
        if matches!(s.status, SlotStatus::Confirmed) {
            if let Err(e) = store::advance_cursor(&self.pool, s.slot).await {
                fatal("cursor write failed", e);
            }
            log::debug!("confirmed {}", s.slot);
        }
        Ok(())
    }
}
