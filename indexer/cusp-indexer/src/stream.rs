//! A Carbon datasource over Yellowstone gRPC that resumes from the indexer's own durable cursor.
//!
//! Carbon's stock `carbon-yellowstone-grpc-datasource` 3.0.0 subscribes with `from_slot: None`: after a disconnect it
//! reports the missed slot range but cannot replay it. This datasource reads the cursor from Postgres on every
//! (re)connect and subscribes with `from_slot = cursor - margin`, so a gap (indexer down, stream dropped) is replayed
//! from the plugin's `replay_stored_slots` buffer. When the plugin no longer holds that slot it answers OutOfRange, and
//! the datasource takes a fresh `getProgramAccounts` snapshot (indexer side only) and resumes from the snapshot's slot.
//!
//! It emits three Carbon updates:
//! - `Account` for every CUSP-owned account write (`AccountDeletion` when the write leaves zero lamports);
//! - `AccountDeletion` for every account a successful CUSP transaction left at zero lamports. Anchor's `close` hands
//!   the account to the System program, so the owner filter never sees the close itself; the sink ignores accounts it
//!   does not hold;
//! - `SlotStatus` for confirmed slots, which arrive after all of a slot's messages and move the cursor.

use std::{collections::HashMap, sync::Arc, time::Duration};

use async_trait::async_trait;
use carbon_core::{
    datasource::{
        AccountDeletion, AccountUpdate, Datasource, DatasourceId, SlotStatus, SlotStatusUpdate,
        Update, UpdateType,
    },
    error::CarbonResult,
};
use futures::StreamExt;
use solana_account::Account;
use solana_pubkey::Pubkey;
use sqlx::PgPool;
use tokio::sync::mpsc::Sender;
use tokio_util::sync::CancellationToken;
use yellowstone_grpc_client::GeyserGrpcClient;
use yellowstone_grpc_proto::{
    geyser::{
        subscribe_update::UpdateOneof, CommitmentLevel, SlotStatus as ProtoSlotStatus,
        SubscribeRequest, SubscribeRequestFilterAccounts, SubscribeRequestFilterSlots,
        SubscribeRequestFilterTransactions,
    },
    tonic::Code,
};

use crate::{bootstrap, store};

pub struct ResumableYellowstone {
    pub endpoint: String,
    pub x_token: Option<String>,
    pub rpc: String,
    pub program: Pubkey,
    pub pool: PgPool,
    /// Slots to replay before the cursor on resume. Replays are idempotent, so this only costs bandwidth.
    pub margin: u64,
}

impl ResumableYellowstone {
    fn request(&self, from_slot: Option<u64>) -> SubscribeRequest {
        let program = self.program.to_string();
        SubscribeRequest {
            accounts: HashMap::from([(
                "cusp".to_string(),
                SubscribeRequestFilterAccounts {
                    owner: vec![program.clone()],
                    ..Default::default()
                },
            )]),
            transactions: HashMap::from([(
                "cusp".to_string(),
                SubscribeRequestFilterTransactions {
                    vote: Some(false),
                    failed: Some(false),
                    account_include: vec![program],
                    ..Default::default()
                },
            )]),
            slots: HashMap::from([(
                "cursor".to_string(),
                SubscribeRequestFilterSlots {
                    filter_by_commitment: Some(true),
                    interslot_updates: Some(false),
                },
            )]),
            commitment: Some(CommitmentLevel::Confirmed as i32),
            from_slot,
            ..Default::default()
        }
    }

    /// One connection: returns Ok(true) when the plugin no longer holds `from_slot` (a snapshot is needed).
    async fn run_once(
        &self,
        id: &DatasourceId,
        sender: &Sender<(Update, DatasourceId)>,
        cancel: &CancellationToken,
    ) -> Result<bool, String> {
        let cursor = store::cursor(&self.pool).await.map_err(|e| e.to_string())?;
        let cursor = match cursor {
            Some(c) => c,
            None => {
                let slot = bootstrap::snapshot(&self.rpc, &self.program, &self.pool)
                    .await
                    .map_err(|e| e.to_string())?;
                store::log_event(
                    &self.pool,
                    "snapshot",
                    None,
                    Some(slot),
                    "no cursor: initial snapshot",
                )
                .await
                .map_err(|e| e.to_string())?;
                slot
            }
        };
        let from_slot = cursor.saturating_sub(self.margin).max(1);
        let mut client = GeyserGrpcClient::build_from_shared(self.endpoint.clone())
            .map_err(|e| e.to_string())?
            .x_token(self.x_token.clone())
            .map_err(|e| e.to_string())?
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(10))
            .max_decoding_message_size(64 * 1024 * 1024)
            .connect()
            .await
            .map_err(|e| e.to_string())?;
        let (_sink, mut stream) = client
            .subscribe_with_request(Some(self.request(Some(from_slot))))
            .await
            .map_err(|e| e.to_string())?;
        store::log_event(
            &self.pool,
            "subscribe",
            Some(cursor),
            Some(from_slot),
            &self.endpoint,
        )
        .await
        .map_err(|e| e.to_string())?;
        log::info!(
            "subscribed to {} from slot {from_slot} (cursor {cursor})",
            self.endpoint
        );

        loop {
            let next = tokio::select! {
                _ = cancel.cancelled() => return Ok(false),
                n = tokio::time::timeout(Duration::from_secs(30), stream.next()) => n,
            };
            let msg = match next {
                Err(_) => return Err("no message for 30s".into()),
                Ok(None) => return Err("stream closed".into()),
                Ok(Some(Err(status))) if status.code() == Code::OutOfRange => {
                    log::warn!(
                        "plugin no longer holds slot {from_slot}: {}",
                        status.message()
                    );
                    return Ok(true);
                }
                Ok(Some(Err(status))) => return Err(format!("stream error: {status}")),
                Ok(Some(Ok(m))) => m,
            };
            for update in convert(msg.update_oneof) {
                if sender.send((update, id.clone())).await.is_err() {
                    return Ok(false);
                }
            }
        }
    }
}

fn convert(update: Option<UpdateOneof>) -> Vec<Update> {
    match update {
        Some(UpdateOneof::Account(a)) => {
            let Some(info) = a.account else { return vec![] };
            let (Ok(pubkey), Ok(owner)) = (
                Pubkey::try_from(info.pubkey.as_slice()),
                Pubkey::try_from(info.owner.as_slice()),
            ) else {
                return vec![];
            };
            let account = Account {
                lamports: info.lamports,
                data: info.data,
                owner,
                executable: info.executable,
                rent_epoch: info.rent_epoch,
            };
            vec![AccountUpdate {
                pubkey,
                account,
                slot: a.slot,
                transaction_signature: None,
                bank_id: None,
            }
            .into_update()]
        }
        Some(UpdateOneof::Transaction(t)) => {
            let Some(info) = t.transaction else {
                return vec![];
            };
            let (Some(tx), Some(meta)) = (info.transaction, info.meta) else {
                return vec![];
            };
            if meta.err.is_some() {
                return vec![];
            }
            let Some(message) = tx.message else {
                return vec![];
            };
            let keys = message
                .account_keys
                .iter()
                .chain(meta.loaded_writable_addresses.iter())
                .chain(meta.loaded_readonly_addresses.iter());
            keys.zip(meta.post_balances.iter())
                .filter(|(_, bal)| **bal == 0)
                .filter_map(|(k, _)| Pubkey::try_from(k.as_slice()).ok())
                .map(|pubkey| {
                    Update::AccountDeletion(AccountDeletion {
                        pubkey,
                        account: Account::default(),
                        slot: t.slot,
                        transaction_signature: None,
                        bank_id: None,
                    })
                })
                .collect()
        }
        Some(UpdateOneof::Slot(s)) if s.status == ProtoSlotStatus::SlotConfirmed as i32 => {
            vec![Update::SlotStatus(SlotStatusUpdate {
                slot: s.slot,
                bank_id: None,
                status: SlotStatus::Confirmed,
                parent: s.parent,
            })]
        }
        _ => vec![],
    }
}

#[async_trait]
impl Datasource for ResumableYellowstone {
    async fn consume(
        &self,
        id: DatasourceId,
        sender: Sender<(Update, DatasourceId)>,
        cancel: CancellationToken,
    ) -> CarbonResult<()> {
        let this = Arc::new(ResumableYellowstone {
            endpoint: self.endpoint.clone(),
            x_token: self.x_token.clone(),
            rpc: self.rpc.clone(),
            program: self.program,
            pool: self.pool.clone(),
            margin: self.margin,
        });
        tokio::spawn(async move {
            let mut delay = Duration::from_millis(200);
            while !cancel.is_cancelled() {
                match this.run_once(&id, &sender, &cancel).await {
                    Ok(false) => break,
                    Ok(true) => {
                        // The plugin cannot replay our gap: re-snapshot, then resume from the snapshot's slot.
                        match bootstrap::snapshot(&this.rpc, &this.program, &this.pool).await {
                            Ok(slot) => {
                                let _ = store::log_event(
                                    &this.pool,
                                    "snapshot",
                                    None,
                                    Some(slot),
                                    "replay unavailable",
                                )
                                .await;
                                delay = Duration::from_millis(200);
                                continue;
                            }
                            Err(e) => log::error!("snapshot failed: {e}"),
                        }
                    }
                    Err(e) => {
                        log::warn!("stream ended: {e}; resuming from the cursor");
                        let _ = store::log_event(
                            &this.pool,
                            "disconnect",
                            store::cursor(&this.pool).await.ok().flatten(),
                            None,
                            &e,
                        )
                        .await;
                    }
                }
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep(delay) => {}
                }
                delay = (delay * 2).min(Duration::from_secs(5));
            }
        });
        Ok(())
    }

    fn update_types(&self) -> Vec<UpdateType> {
        vec![
            UpdateType::AccountUpdate,
            UpdateType::AccountDeletion,
            UpdateType::SlotStatus,
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use yellowstone_grpc_proto::{
        geyser::{
            SubscribeUpdateAccount, SubscribeUpdateAccountInfo, SubscribeUpdateSlot,
            SubscribeUpdateTransaction, SubscribeUpdateTransactionInfo,
        },
        prelude::{Message, Transaction, TransactionError, TransactionStatusMeta},
    };

    fn key(b: u8) -> Vec<u8> {
        vec![b; 32]
    }

    fn tx(
        slot: u64,
        keys: Vec<Vec<u8>>,
        post: Vec<u64>,
        loaded_w: Vec<Vec<u8>>,
        failed: bool,
    ) -> Option<UpdateOneof> {
        Some(UpdateOneof::Transaction(SubscribeUpdateTransaction {
            slot,
            bank_id: Default::default(),
            transaction: Some(SubscribeUpdateTransactionInfo {
                transaction: Some(Transaction {
                    message: Some(Message {
                        account_keys: keys,
                        ..Default::default()
                    }),
                    ..Default::default()
                }),
                meta: Some(TransactionStatusMeta {
                    post_balances: post,
                    loaded_writable_addresses: loaded_w,
                    err: failed.then(|| TransactionError { err: vec![1] }),
                    ..Default::default()
                }),
                ..Default::default()
            }),
        }))
    }

    #[test]
    fn closes_are_derived_from_zero_post_balances_including_loaded_addresses() {
        let out = convert(tx(
            9,
            vec![key(1), key(2)],
            vec![5, 0, 0],
            vec![key(3)],
            false,
        ));
        let closed: Vec<(Pubkey, u64)> = out
            .iter()
            .map(|u| match u {
                Update::AccountDeletion(d) => (d.pubkey, d.slot),
                other => panic!("unexpected {other:?}"),
            })
            .collect();
        assert_eq!(
            closed,
            vec![
                (Pubkey::new_from_array([2; 32]), 9),
                (Pubkey::new_from_array([3; 32]), 9)
            ]
        );
        assert!(
            convert(tx(9, vec![key(1)], vec![0], vec![], true)).is_empty(),
            "a failed transaction changes no account"
        );
    }

    #[test]
    fn account_writes_and_confirmed_slots() {
        let acc = |lamports| {
            convert(Some(UpdateOneof::Account(SubscribeUpdateAccount {
                slot: 7,
                account: Some(SubscribeUpdateAccountInfo {
                    pubkey: key(4),
                    owner: key(5),
                    lamports,
                    data: vec![1, 2],
                    ..Default::default()
                }),
                ..Default::default()
            })))
        };
        assert!(
            matches!(&acc(10)[..], [Update::Account(a)] if a.slot == 7 && a.account.data == vec![1, 2])
        );
        assert!(
            matches!(&acc(0)[..], [Update::AccountDeletion(d)] if d.slot == 7),
            "a zero-lamport write is a close"
        );
        let slot = |status: ProtoSlotStatus| {
            convert(Some(UpdateOneof::Slot(SubscribeUpdateSlot {
                slot: 11,
                status: status as i32,
                ..Default::default()
            })))
        };
        assert!(
            matches!(&slot(ProtoSlotStatus::SlotConfirmed)[..], [Update::SlotStatus(s)] if s.slot == 11)
        );
        assert!(
            slot(ProtoSlotStatus::SlotProcessed).is_empty(),
            "only confirmed slots move the cursor"
        );
    }
}
