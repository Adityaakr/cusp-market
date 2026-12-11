//! LiteSVM harness: the built program, a local USDC mint, the protocol config, and a builder for every instruction
//! from the Anchor client types. Hermetic: no RPC, no validator. Run `anchor build` first.

#![allow(dead_code)]

use {
    anchor_lang::{
        prelude::{Clock, Pubkey},
        solana_program::{instruction::Instruction, program_pack::Pack, system_instruction, system_program},
        AccountDeserialize, InstructionData, ToAccountMetas,
    },
    anchor_spl::{
        associated_token::{get_associated_token_address_with_program_id, spl_associated_token_account},
        token::spl_token,
    },
    cusp::{
        events::Role,
        math::{bid_commitment, model_hash},
        state::*,
        voucher::voucher_message,
        AttestationInput, BatchVoucher, ConfigParams, ListBlockParams, Roles,
    },
    ed25519_dalek::{Signer as _, SigningKey},
    litesvm::{types::TransactionMetadata, LiteSVM},
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

pub const USDC: u64 = 1_000_000;
/// Inference tokens in one whole claim token; prices are per this many tokens.
pub const M: u64 = 1_000_000;
pub const T0: i64 = 1_800_000_000;
pub const DAY: i64 = 86_400;
pub const COMMIT_SECS: i64 = 100;
pub const REVEAL_SECS: i64 = 100;
pub const WINDOW_SECS: i64 = 30 * DAY;
pub const GRACE: i64 = 3_600;

pub fn token_program() -> Pubkey {
    spl_token::id()
}

pub fn send(svm: &mut LiteSVM, payer: &Keypair, signers: &[&Keypair], ixs: &[Instruction]) -> Result<(), String> {
    svm.expire_blockhash();
    let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
    match svm.send_transaction(tx) {
        Ok(_) => Ok(()),
        Err(e) => Err(format!("{:?}\n{}", e.err, e.meta.logs.join("\n"))),
    }
}

/// Like `send`, but returns the transaction's metadata: compute used, logs and the inner instructions that carry
/// the program's events (`emit_cpi!`).
pub fn send_meta(svm: &mut LiteSVM, payer: &Keypair, signers: &[&Keypair], ixs: &[Instruction]) -> Result<TransactionMetadata, String> {
    svm.expire_blockhash();
    let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
    svm.send_transaction(tx).map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")))
}

/// Serialized size of a transaction with these instructions and one signer, as the network counts it.
pub fn tx_size(payer: &Pubkey, ixs: &[Instruction]) -> usize {
    let msg = Message::new(ixs, Some(payer));
    let n = msg.header.num_required_signatures as usize;
    1 + 64 * n + VersionedMessage::Legacy(msg).serialize().len()
}

/// The program's events of type `T` in a transaction: `emit_cpi!` puts each in an inner instruction whose data is
/// the event-CPI tag, the event's discriminator and its Borsh body. Nothing goes through the logs.
pub fn events<T: anchor_lang::Event + anchor_lang::AnchorDeserialize + anchor_lang::Discriminator>(meta: &TransactionMetadata) -> Vec<T> {
    let tag = anchor_lang::event::EVENT_IX_TAG_LE;
    meta.inner_instructions
        .iter()
        .flatten()
        .filter_map(|ix| {
            let d = &ix.instruction.data;
            let disc = T::DISCRIMINATOR;
            (d.len() >= 8 + disc.len() && &d[..8] == tag && &d[8..8 + disc.len()] == disc).then(|| T::try_from_slice(&d[8 + disc.len()..]).unwrap())
        })
        .collect()
}

/// Assert a failure that carries the named error.
pub fn expect_err(r: Result<(), String>, name: &str) {
    match r {
        Ok(()) => panic!("expected {name}, got success"),
        Err(logs) => assert!(logs.contains(name), "expected {name} in logs:\n{logs}"),
    }
}

pub fn ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    get_associated_token_address_with_program_id(owner, mint, &token_program())
}

pub fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &cusp::id()).0
}

/// An ed25519 precompile instruction verifying `signer`'s signature over `msg`, all data inline.
pub fn ed25519_ix(signer: &SigningKey, msg: &[u8]) -> Instruction {
    ed25519_multi_ix(&[(signer, msg.to_vec())])
}

/// One ed25519 precompile instruction verifying several signatures, entry `i` for voucher `i`, all data inline.
pub fn ed25519_multi_ix(entries: &[(&SigningKey, Vec<u8>)]) -> Instruction {
    let n = entries.len();
    let mut data = vec![n as u8, 0u8];
    let mut body = Vec::new();
    let base = 2 + 14 * n;
    for (signer, msg) in entries {
        let pk_off = (base + body.len()) as u16;
        body.extend_from_slice(&signer.verifying_key().to_bytes());
        let sig_off = (base + body.len()) as u16;
        body.extend_from_slice(&signer.sign(msg).to_bytes());
        let msg_off = (base + body.len()) as u16;
        body.extend_from_slice(msg);
        for v in [sig_off, u16::MAX, pk_off, u16::MAX, msg_off, msg.len() as u16, u16::MAX] {
            data.extend_from_slice(&v.to_le_bytes());
        }
    }
    data.extend_from_slice(&body);
    Instruction { program_id: solana_sdk_ids::ed25519_program::ID, accounts: vec![], data }
}

/// The event-CPI authority every instruction carries.
pub fn event_authority() -> Pubkey {
    pda(&[b"__event_authority"])
}

/// A self-custody voucher key with no limits.
pub fn open_policy() -> SignerPolicy {
    SignerPolicy { mode: SignerMode::SelfCustody, max_settle_per_hour: 0, signer_expires_at: 0 }
}

pub struct VoucherKey {
    pub signing: SigningKey,
}

impl VoucherKey {
    pub fn new() -> Self {
        let seed = Keypair::new().to_bytes();
        VoucherKey { signing: SigningKey::from_bytes(seed[..32].try_into().unwrap()) }
    }
    pub fn pubkey(&self) -> Pubkey {
        Pubkey::new_from_array(self.signing.verifying_key().to_bytes())
    }
    pub fn voucher(&self, channel: &Pubkey, cumulative: u64) -> Instruction {
        self.voucher_exp(channel, cumulative, 0)
    }
    pub fn voucher_exp(&self, channel: &Pubkey, cumulative: u64, expires_at: i64) -> Instruction {
        ed25519_ix(&self.signing, &voucher_message(channel, cumulative, expires_at))
    }
    pub fn msg(&self, channel: &Pubkey, cumulative: u64, expires_at: i64) -> (&SigningKey, Vec<u8>) {
        (&self.signing, voucher_message(channel, cumulative, expires_at).to_vec())
    }
}

pub struct Model {
    pub key: Pubkey,
    pub developer: Keypair,
    pub dev_usdc: Pubkey,
}

pub struct Prov {
    pub kp: Keypair,
    pub key: Pubkey,
    pub bond_vault: Pubkey,
    pub usdc: Pubkey,
}

#[derive(Clone, Copy)]
pub struct Blk {
    pub key: Pubkey,
    pub id: u64,
    pub provider: Pubkey,
    pub authority: Pubkey,
    pub model: Pubkey,
    pub claim_mint: Pubkey,
    pub escrow: Pubkey,
    pub book: Pubkey,
}

pub struct Env {
    pub svm: LiteSVM,
    /// The program's upgrade authority, which initializes the config and stays its admin in these tests.
    pub admin: Keypair,
    pub guardian: Keypair,
    pub attestor: Keypair,
    pub fee_recipient: Keypair,
    pub emergency: Keypair,
    pub usdc: Pubkey,
    pub config: Pubkey,
    pub treasury: Pubkey,
}

pub const MIN_BID_DEPOSIT: u64 = USDC;

/// Test parameters. Bond, margin and throughput cover follow the shape of decision K8's option (a): the bond covers
/// the advance net of the fee plus 10 points. The numbers themselves come with K8.
pub fn default_params() -> ConfigParams {
    ConfigParams {
        primary_fee_bps: 500,
        resale_fee_bps: 100,
        advance_bps: 3_000,
        bond_bps: 3_500,
        penalty_bps: 5_000,
        max_dev_share_bps: 5_000,
        bond_margin_bps: 1_000,
        min_tpm_coverage_bps: 15_000,
        default_availability_bps: 10_000,
        min_provider_bond: 10 * USDC,
        min_bid_deposit: MIN_BID_DEPOSIT,
        channel_dispute_secs: 3_600,
        settle_grace_secs: GRACE,
        clear_grace_secs: GRACE,
        max_clock_stop_secs: MAX_CLOCK_STOP,
        expiry_claim_secs: 30 * DAY,
    }
}

pub const MAX_CLOCK_STOP: i64 = 7 * DAY;

pub fn program_data_address() -> Pubkey {
    Pubkey::find_program_address(&[cusp::id().as_ref()], &solana_sdk_ids::bpf_loader_upgradeable::ID).0
}

impl Env {
    /// The program deployed with `admin` as its upgrade authority, a local 6-decimal USDC mint, no config yet.
    pub fn deployed() -> Env {
        let mut svm = LiteSVM::new().with_precompiles();
        let bytes = include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/cusp.so"));
        svm.add_program(cusp::id(), bytes).unwrap();
        let admin = Keypair::new();
        let guardian = Keypair::new();
        let attestor = Keypair::new();
        let fee_recipient = Keypair::new();
        let emergency = Keypair::new();
        for k in [&admin, &guardian, &attestor, &fee_recipient, &emergency] {
            svm.airdrop(&k.pubkey(), 1_000_000_000_000).unwrap();
        }
        let mut env = Env {
            svm,
            admin,
            guardian,
            attestor,
            fee_recipient,
            emergency,
            usdc: Pubkey::default(),
            config: pda(&[Config::SEED]),
            treasury: pda(&[Config::TREASURY_SEED]),
        };
        let authority = env.admin.pubkey();
        env.set_upgrade_authority(Some(authority));
        env.warp(T0);
        env.usdc = env.create_mint(6);
        env
    }

    pub fn new() -> Env {
        let mut env = Env::deployed();
        let ix = env.ix_init_config(&env.admin.pubkey(), env.admin.pubkey(), env.params());
        env.exec(&env.admin.insecure_clone(), ix).unwrap();
        env
    }

    pub fn params(&self) -> ConfigParams {
        default_params()
    }

    pub fn roles(&self) -> Roles {
        Roles { guardian: self.guardian.pubkey(), attestor: self.attestor.pubkey(), fee_recipient: self.fee_recipient.pubkey(), emergency: self.emergency.pubkey() }
    }

    pub fn config_account(&self) -> Config {
        self.load(&self.config)
    }

    /// LiteSVM deploys with no upgrade authority; rewrite the ProgramData header (bincode: u32 tag, u64 slot,
    /// Option<Pubkey>) the way `solana program deploy` or `set-upgrade-authority` would leave it.
    pub fn set_upgrade_authority(&mut self, authority: Option<Pubkey>) {
        let key = program_data_address();
        let mut acct = self.svm.get_account(&key).unwrap();
        assert_eq!(u32::from_le_bytes(acct.data[..4].try_into().unwrap()), 3, "not a ProgramData account");
        acct.data[12..45].fill(0);
        if let Some(a) = authority {
            acct.data[12] = 1;
            acct.data[13..45].copy_from_slice(a.as_ref());
        }
        self.svm.set_account(key, acct).unwrap();
    }

    // Time.

    pub fn warp(&mut self, unix: i64) {
        let mut clock: Clock = self.svm.get_sysvar();
        let delta = (unix - clock.unix_timestamp).max(0) as u64;
        clock.slot += delta * 2 + 1;
        clock.unix_timestamp = unix;
        self.svm.set_sysvar(&clock);
    }

    pub fn now(&self) -> i64 {
        let clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp
    }

    // Transactions.

    pub fn exec(&mut self, signer: &Keypair, ix: Instruction) -> Result<(), String> {
        send(&mut self.svm, signer, &[signer], &[ix])
    }

    pub fn exec_many(&mut self, signer: &Keypair, ixs: &[Instruction]) -> Result<(), String> {
        send(&mut self.svm, signer, &[signer], ixs)
    }

    /// Run instructions paid by the admin and return the metadata (events, compute).
    pub fn run(&mut self, ixs: &[Instruction]) -> Result<TransactionMetadata, String> {
        let admin = self.admin.insecure_clone();
        send_meta(&mut self.svm, &admin, &[&admin], ixs)
    }

    /// Run one instruction signed by `signer` and return the metadata.
    pub fn run_as(&mut self, signer: &Keypair, ix: Instruction) -> Result<TransactionMetadata, String> {
        send_meta(&mut self.svm, signer, &[signer], &[ix])
    }

    // Tokens.

    pub fn create_mint(&mut self, decimals: u8) -> Pubkey {
        let mint = Keypair::new();
        let rent = self.svm.minimum_balance_for_rent_exemption(spl_token::state::Mint::LEN);
        let admin = self.admin.insecure_clone();
        let ixs = [
            system_instruction::create_account(&admin.pubkey(), &mint.pubkey(), rent, spl_token::state::Mint::LEN as u64, &spl_token::id()),
            spl_token::instruction::initialize_mint2(&spl_token::id(), &mint.pubkey(), &admin.pubkey(), None, decimals).unwrap(),
        ];
        send(&mut self.svm, &admin, &[&admin, &mint], &ixs).unwrap();
        mint.pubkey()
    }

    pub fn create_ata(&mut self, owner: &Pubkey, mint: &Pubkey) -> Pubkey {
        let admin = self.admin.insecure_clone();
        let ix = spl_associated_token_account::instruction::create_associated_token_account_idempotent(&admin.pubkey(), owner, mint, &spl_token::id());
        send(&mut self.svm, &admin, &[&admin], &[ix]).unwrap();
        ata(owner, mint)
    }

    /// A funded wallet with a USDC account holding `usdc` whole dollars.
    pub fn wallet(&mut self, usdc: u64) -> Keypair {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), 100_000_000_000).unwrap();
        let acct = self.create_ata(&kp.pubkey(), &self.usdc.clone());
        if usdc > 0 {
            let admin = self.admin.insecure_clone();
            let ix = spl_token::instruction::mint_to(&spl_token::id(), &self.usdc, &acct, &admin.pubkey(), &[], usdc * USDC).unwrap();
            send(&mut self.svm, &admin, &[&admin], &[ix]).unwrap();
        }
        kp
    }

    pub fn balance(&self, account: &Pubkey) -> u64 {
        match self.svm.get_account(account) {
            Some(a) if a.data.len() >= 72 => u64::from_le_bytes(a.data[64..72].try_into().unwrap()),
            _ => 0,
        }
    }

    pub fn usdc_of(&self, owner: &Pubkey) -> u64 {
        self.balance(&ata(owner, &self.usdc))
    }

    pub fn supply(&self, mint: &Pubkey) -> u64 {
        let data = self.svm.get_account(mint).unwrap().data;
        u64::from_le_bytes(data[36..44].try_into().unwrap())
    }

    pub fn exists(&self, key: &Pubkey) -> bool {
        self.svm.get_account(key).map(|a| a.lamports > 0).unwrap_or(false)
    }

    pub fn load<T: AccountDeserialize>(&self, key: &Pubkey) -> T {
        let data = self.svm.get_account(key).unwrap().data;
        T::try_deserialize(&mut data.as_slice()).unwrap()
    }

    pub fn block(&self, b: &Blk) -> Block {
        self.load(&b.key)
    }

    pub fn provider(&self, p: &Pubkey) -> Provider {
        self.load(p)
    }

    // Setup shortcuts.

    /// A registered model whose developer route the admin has verified.
    pub fn model(&mut self, model_id: &str, dev_share_bps: u16) -> Model {
        let developer = self.wallet(0);
        let key = pda(&[ModelEntry::SEED, &model_hash(model_id)]);
        let ix = self.ix_register_model(&self.admin.pubkey(), model_id, [7; 32], developer.pubkey(), dev_share_bps);
        self.exec(&self.admin.insecure_clone(), ix).unwrap();
        let ix = self.ix_verify_model(&self.admin.pubkey(), &key, true);
        self.exec(&self.admin.insecure_clone(), ix).unwrap();
        let dev_usdc = ata(&developer.pubkey(), &self.usdc);
        Model { key, developer, dev_usdc }
    }

    pub fn provider_with_bond(&mut self, bond: u64) -> Prov {
        let kp = self.wallet(bond + 1_000);
        let ix = self.ix_register_provider(&kp.pubkey(), "node", [5; 32], vec![kp.pubkey()], bond * USDC);
        self.exec(&kp, ix).unwrap();
        let key = pda(&[Provider::SEED, kp.pubkey().as_ref()]);
        Prov { key, bond_vault: pda(&[Provider::BOND_SEED, key.as_ref()]), usdc: ata(&kp.pubkey(), &self.usdc), kp }
    }

    pub fn blk(&self, p: &Prov, model: &Pubkey, id: u64) -> Blk {
        let key = pda(&[Block::SEED, p.key.as_ref(), &id.to_le_bytes()]);
        Blk {
            key,
            id,
            provider: p.key,
            authority: p.kp.pubkey(),
            model: *model,
            claim_mint: pda(&[Block::MINT_SEED, key.as_ref()]),
            escrow: pda(&[Block::ESCROW_SEED, key.as_ref()]),
            book: pda(&[BidBook::SEED, key.as_ref()]),
        }
    }

    pub fn schedule(&self, quantity: u64, reserve_price: u64) -> ListBlockParams {
        let now = self.now();
        ListBlockParams {
            quantity,
            reserve_price,
            min_tpm: 100_000,
            delivery_month: 202_701,
            commit_end: now + COMMIT_SECS,
            reveal_end: now + COMMIT_SECS + REVEAL_SECS,
            window_start: now + COMMIT_SECS + REVEAL_SECS,
            window_end: now + COMMIT_SECS + REVEAL_SECS + WINDOW_SECS,
        }
    }

    pub fn list(&mut self, p: &Prov, model: &Pubkey, quantity: u64, reserve_price: u64) -> Blk {
        let id = self.provider(&p.key).next_block_id;
        let b = self.blk(p, model, id);
        let params = self.schedule(quantity, reserve_price);
        let ix = self.ix_list_block(&b, params);
        self.exec(&p.kp, ix).unwrap();
        b
    }

    pub fn commit(&mut self, b: &Blk, bidder: &Keypair, price: u64, qty: u64, deposit: u64) -> [u8; 32] {
        let salt = Keypair::new().pubkey().to_bytes();
        let commitment = bid_commitment(&b.key, &bidder.pubkey(), price, qty, &salt);
        let ix = self.ix_commit_bid(b, &bidder.pubkey(), commitment, deposit);
        self.exec(bidder, ix).unwrap();
        salt
    }

    pub fn reveal(&mut self, b: &Blk, bidder: &Keypair, price: u64, qty: u64, salt: [u8; 32]) -> Result<(), String> {
        let ix = self.ix_reveal_bid(b, &bidder.pubkey(), price, qty, salt);
        self.exec(bidder, ix)
    }

    pub fn to_reveal(&mut self, b: &Blk) {
        let at = self.block(b).commit_end;
        self.warp(at);
    }

    pub fn to_clear(&mut self, b: &Blk) {
        let at = self.block(b).reveal_end;
        self.warp(at);
    }

    pub fn to_settle(&mut self, b: &Blk) {
        let at = self.block(b).window_end + GRACE + 1;
        self.warp(at);
    }

    pub fn clear(&mut self, b: &Blk) -> Result<(), String> {
        let ix = self.ix_clear_auction(b);
        self.exec(&self.admin.insecure_clone(), ix)
    }

    pub fn settle_bid(&mut self, b: &Blk, bidder: &Pubkey) -> Result<(), String> {
        let ix = self.ix_settle_bid(b, bidder);
        self.exec(&self.admin.insecure_clone(), ix)
    }

    pub fn channel_key(&self, b: &Blk, owner: &Pubkey) -> Pubkey {
        pda(&[Channel::SEED, b.key.as_ref(), owner.as_ref()])
    }

    pub fn settle_voucher(&mut self, b: &Blk, channel: &Pubkey, key: &VoucherKey, cumulative: u64) -> Result<(), String> {
        self.settle_voucher_exp(b, channel, key, cumulative, 0)
    }

    pub fn settle_voucher_exp(&mut self, b: &Blk, channel: &Pubkey, key: &VoucherKey, cumulative: u64, expires_at: i64) -> Result<(), String> {
        let ixs = [key.voucher_exp(channel, cumulative, expires_at), self.ix_settle_channel_exp(b, channel, cumulative, expires_at)];
        self.exec_many(&self.admin.insecure_clone(), &ixs)
    }

    /// The two instructions of a `settle_batch` over `(key, channel, cumulative, expires_at)` entries.
    pub fn batch_ixs(&self, b: &Blk, entries: &[(&VoucherKey, Pubkey, u64, i64)]) -> Vec<Instruction> {
        let sigs: Vec<_> = entries.iter().map(|(k, ch, c, e)| k.msg(ch, *c, *e)).collect();
        vec![ed25519_multi_ix(&sigs), self.ix_settle_batch(b, &entries.iter().map(|(_, ch, c, e)| (*ch, *c, *e)).collect::<Vec<_>>())]
    }

    /// `settle_batch` over `(key, channel, cumulative, expires_at)` entries signed by the given keys.
    pub fn settle_batch(&mut self, b: &Blk, entries: &[(&VoucherKey, Pubkey, u64, i64)]) -> Result<TransactionMetadata, String> {
        let ixs = self.batch_ixs(b, entries);
        self.run(&ixs)
    }

    /// Open a channel for `owner` over `amount` claims with a fresh self-custody key and no limits.
    pub fn open(&mut self, b: &Blk, owner: &Keypair, amount: u64) -> (Pubkey, VoucherKey) {
        let k = VoucherKey::new();
        let ix = self.ix_open_channel(b, &owner.pubkey(), amount, k.pubkey());
        self.exec(owner, ix).unwrap();
        (self.channel_key(b, &owner.pubkey()), k)
    }

    /// Move to the block's delivery window.
    pub fn to_window(&mut self, b: &Blk) {
        let at = self.block(b).window_start;
        if self.now() < at {
            self.warp(at);
        }
    }

    // Instruction builders, one per instruction. Every instruction carries the event-CPI accounts.

    fn ix<A: ToAccountMetas>(&self, data: Vec<u8>, accounts: A) -> Instruction {
        Instruction::new_with_bytes(cusp::id(), &data, accounts.to_account_metas(None))
    }

    pub fn ix_init_config(&self, authority: &Pubkey, admin: Pubkey, params: ConfigParams) -> Instruction {
        self.ix(
            cusp::instruction::InitConfig { admin, roles: self.roles(), params }.data(),
            cusp::accounts::InitConfig {
                authority: *authority,
                cusp_program: cusp::id(),
                program_data: program_data_address(),
                config: self.config,
                usdc_mint: self.usdc,
                treasury: self.treasury,
                token_program: token_program(),
                system_program: system_program::ID,
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    fn admin_only(&self, admin: &Pubkey) -> cusp::accounts::AdminOnly {
        cusp::accounts::AdminOnly { admin: *admin, config: self.config, event_authority: event_authority(), program: cusp::id() }
    }

    pub fn ix_update_config(&self, admin: &Pubkey, params: ConfigParams) -> Instruction {
        self.ix(cusp::instruction::UpdateConfig { params }.data(), self.admin_only(admin))
    }

    pub fn ix_set_role(&self, admin: &Pubkey, role: Role, key: Pubkey) -> Instruction {
        self.ix(cusp::instruction::SetRole { role, key }.data(), self.admin_only(admin))
    }

    pub fn ix_propose_admin(&self, admin: &Pubkey, new_admin: Pubkey) -> Instruction {
        self.ix(cusp::instruction::ProposeAdmin { new_admin }.data(), self.admin_only(admin))
    }

    pub fn ix_accept_admin(&self, pending_admin: &Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::AcceptAdmin {}.data(),
            cusp::accounts::AcceptAdmin { pending_admin: *pending_admin, config: self.config, event_authority: event_authority(), program: cusp::id() },
        )
    }

    pub fn ix_set_paused(&self, signer: &Pubkey, paused: bool) -> Instruction {
        self.ix(
            cusp::instruction::SetPaused { paused }.data(),
            cusp::accounts::SetPaused { signer: *signer, config: self.config, event_authority: event_authority(), program: cusp::id() },
        )
    }

    fn emergency_only(&self, signer: &Pubkey) -> cusp::accounts::EmergencyOnly {
        cusp::accounts::EmergencyOnly { signer: *signer, config: self.config, event_authority: event_authority(), program: cusp::id() }
    }

    pub fn ix_freeze(&self, signer: &Pubkey) -> Instruction {
        self.ix(cusp::instruction::Freeze {}.data(), self.emergency_only(signer))
    }

    pub fn ix_unfreeze(&self, signer: &Pubkey) -> Instruction {
        self.ix(cusp::instruction::Unfreeze {}.data(), self.emergency_only(signer))
    }

    pub fn ix_remove_role(&self, signer: &Pubkey, role: Role) -> Instruction {
        self.ix(cusp::instruction::RemoveRole { role }.data(), self.emergency_only(signer))
    }

    pub fn ix_withdraw_treasury(&self, admin: &Pubkey, destination: &Pubkey, amount: u64) -> Instruction {
        self.ix(
            cusp::instruction::WithdrawTreasury { amount }.data(),
            cusp::accounts::WithdrawTreasury {
                admin: *admin,
                config: self.config,
                usdc_mint: self.usdc,
                treasury: self.treasury,
                destination: *destination,
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_verify_model(&self, admin: &Pubkey, model: &Pubkey, verified: bool) -> Instruction {
        self.ix(
            cusp::instruction::VerifyModel { verified }.data(),
            cusp::accounts::VerifyModel { admin: *admin, config: self.config, model: *model, event_authority: event_authority(), program: cusp::id() },
        )
    }

    pub fn ix_claim_dev_fees(&self, model: &Pubkey, developer_usdc: &Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::ClaimDevFees {}.data(),
            cusp::accounts::ClaimDevFees {
                config: self.config,
                usdc_mint: self.usdc,
                model: *model,
                treasury: self.treasury,
                developer_usdc: *developer_usdc,
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_register_model(&self, registrar: &Pubkey, model_id: &str, weights_hash: [u8; 32], developer: Pubkey, dev_share_bps: u16) -> Instruction {
        let h = model_hash(model_id);
        self.ix(
            cusp::instruction::RegisterModel { model_hash: h, model_id: model_id.to_string(), weights_hash, developer, dev_share_bps }.data(),
            cusp::accounts::RegisterModel {
                registrar: *registrar,
                config: self.config,
                model: pda(&[ModelEntry::SEED, &h]),
                system_program: system_program::ID,
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_update_model(&self, developer: &Pubkey, model: &Pubkey, new_developer: Pubkey, dev_share_bps: u16) -> Instruction {
        self.ix(
            cusp::instruction::UpdateModel { new_developer, dev_share_bps }.data(),
            cusp::accounts::UpdateModel { developer: *developer, config: self.config, model: *model },
        )
    }

    pub fn ix_register_provider(&self, authority: &Pubkey, name: &str, manifest_hash: [u8; 32], receipt_signers: Vec<Pubkey>, bond: u64) -> Instruction {
        let provider = pda(&[Provider::SEED, authority.as_ref()]);
        self.ix(
            cusp::instruction::RegisterProvider { name: name.into(), manifest_hash, receipt_signers, statement_signer: *authority, bond }.data(),
            cusp::accounts::RegisterProvider {
                authority: *authority,
                config: self.config,
                usdc_mint: self.usdc,
                provider,
                bond_vault: pda(&[Provider::BOND_SEED, provider.as_ref()]),
                authority_usdc: ata(authority, &self.usdc),
                token_program: token_program(),
                system_program: system_program::ID,
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    fn bond_accounts(&self, p: &Prov) -> cusp::accounts::ProviderBond {
        cusp::accounts::ProviderBond {
            authority: p.kp.pubkey(),
            config: self.config,
            usdc_mint: self.usdc,
            provider: p.key,
            bond_vault: p.bond_vault,
            authority_usdc: p.usdc,
            token_program: token_program(),
            event_authority: event_authority(),
            program: cusp::id(),
        }
    }

    pub fn ix_top_up_bond(&self, p: &Prov, amount: u64) -> Instruction {
        self.ix(cusp::instruction::TopUpBond { amount }.data(), self.bond_accounts(p))
    }

    pub fn ix_withdraw_bond(&self, p: &Prov, amount: u64) -> Instruction {
        self.ix(cusp::instruction::WithdrawBond { amount }.data(), self.bond_accounts(p))
    }

    pub fn ix_update_provider(&self, p: &Prov, manifest_hash: Option<[u8; 32]>, receipt_signers: Option<Vec<Pubkey>>, statement_signer: Option<Pubkey>) -> Instruction {
        self.ix(
            cusp::instruction::UpdateProvider { name: None, manifest_hash, receipt_signers, statement_signer }.data(),
            cusp::accounts::UpdateProvider { authority: p.kp.pubkey(), provider: p.key, event_authority: event_authority(), program: cusp::id() },
        )
    }

    pub fn ix_list_block(&self, b: &Blk, params: ListBlockParams) -> Instruction {
        self.ix(
            cusp::instruction::ListBlock { block_id: b.id, params }.data(),
            cusp::accounts::ListBlock {
                authority: b.authority,
                config: self.config,
                usdc_mint: self.usdc,
                provider: b.provider,
                model: b.model,
                block: b.key,
                claim_mint: b.claim_mint,
                escrow: b.escrow,
                book: b.book,
                token_program: token_program(),
                system_program: system_program::ID,
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_commit_bid(&self, b: &Blk, bidder: &Pubkey, commitment: [u8; 32], deposit: u64) -> Instruction {
        self.ix_commit_bid_paid(b, bidder, bidder, commitment, deposit)
    }

    /// `payer` sponsors the bid's rent and the bidder's claim account.
    pub fn ix_commit_bid_paid(&self, b: &Blk, payer: &Pubkey, bidder: &Pubkey, commitment: [u8; 32], deposit: u64) -> Instruction {
        self.ix(
            cusp::instruction::CommitBid { commitment, deposit }.data(),
            cusp::accounts::CommitBid {
                payer: *payer,
                bidder: *bidder,
                config: self.config,
                usdc_mint: self.usdc,
                block: b.key,
                bid: pda(&[Bid::SEED, b.key.as_ref(), bidder.as_ref()]),
                escrow: b.escrow,
                bidder_usdc: ata(bidder, &self.usdc),
                claim_mint: b.claim_mint,
                bidder_claims: ata(bidder, &b.claim_mint),
                token_program: token_program(),
                associated_token_program: spl_associated_token_account::program::ID,
                system_program: system_program::ID,
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_reveal_bid(&self, b: &Blk, bidder: &Pubkey, price: u64, qty: u64, salt: [u8; 32]) -> Instruction {
        self.ix(
            cusp::instruction::RevealBid { price, qty, salt }.data(),
            cusp::accounts::RevealBid {
                bidder: *bidder,
                config: self.config,
                block: b.key,
                bid: pda(&[Bid::SEED, b.key.as_ref(), bidder.as_ref()]),
                book: b.book,
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_clear_auction(&self, b: &Blk) -> Instruction {
        self.ix(
            cusp::instruction::ClearAuction {}.data(),
            cusp::accounts::ClearAuction {
                cranker: self.admin.pubkey(),
                config: self.config,
                usdc_mint: self.usdc,
                provider: b.provider,
                bond_vault: pda(&[Provider::BOND_SEED, b.provider.as_ref()]),
                model: b.model,
                block: b.key,
                book: b.book,
                escrow: b.escrow,
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_settle_bid(&self, b: &Blk, bidder: &Pubkey) -> Instruction {
        let bid = pda(&[Bid::SEED, b.key.as_ref(), bidder.as_ref()]);
        let rent_payer = self.svm.get_account(&bid).map(|_| self.load::<Bid>(&bid).rent_payer).unwrap_or(*bidder);
        self.ix(
            cusp::instruction::SettleBid {}.data(),
            cusp::accounts::SettleBid {
                payer: self.admin.pubkey(),
                config: self.config,
                usdc_mint: self.usdc,
                block: b.key,
                book: b.book,
                bid,
                bidder: *bidder,
                rent_payer,
                escrow: b.escrow,
                claim_mint: b.claim_mint,
                bidder_usdc: ata(bidder, &self.usdc),
                bidder_claims: ata(bidder, &b.claim_mint),
                token_program: token_program(),
                associated_token_program: spl_associated_token_account::program::ID,
                system_program: system_program::ID,
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_cancel_block(&self, b: &Blk, signer: &Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::CancelBlock {}.data(),
            cusp::accounts::CancelBlock { signer: *signer, config: self.config, provider: b.provider, block: b.key, event_authority: event_authority(), program: cusp::id() },
        )
    }

    pub fn ix_open_channel(&self, b: &Blk, owner: &Pubkey, amount: u64, signer: Pubkey) -> Instruction {
        self.ix_open_channel_with(b, owner, owner, amount, signer, open_policy())
    }

    pub fn ix_open_channel_with(&self, b: &Blk, payer: &Pubkey, owner: &Pubkey, amount: u64, signer: Pubkey, policy: SignerPolicy) -> Instruction {
        let channel = self.channel_key(b, owner);
        self.ix(
            cusp::instruction::OpenChannel { amount, signer, policy }.data(),
            cusp::accounts::OpenChannel {
                payer: *payer,
                owner: *owner,
                config: self.config,
                block: b.key,
                channel,
                channel_vault: pda(&[Channel::VAULT_SEED, channel.as_ref()]),
                claim_mint: b.claim_mint,
                owner_claims: ata(owner, &b.claim_mint),
                token_program: token_program(),
                system_program: system_program::ID,
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_fund_channel(&self, b: &Blk, owner: &Pubkey, amount: u64) -> Instruction {
        let channel = self.channel_key(b, owner);
        self.ix(
            cusp::instruction::FundChannel { amount }.data(),
            cusp::accounts::FundChannel {
                owner: *owner,
                config: self.config,
                block: b.key,
                channel,
                channel_vault: pda(&[Channel::VAULT_SEED, channel.as_ref()]),
                claim_mint: b.claim_mint,
                owner_claims: ata(owner, &b.claim_mint),
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_settle_channel(&self, b: &Blk, channel: &Pubkey, cumulative: u64) -> Instruction {
        self.ix_settle_channel_exp(b, channel, cumulative, 0)
    }

    pub fn ix_settle_channel_exp(&self, b: &Blk, channel: &Pubkey, cumulative: u64, expires_at: i64) -> Instruction {
        self.ix(
            cusp::instruction::SettleChannel { cumulative, expires_at }.data(),
            cusp::accounts::SettleChannel {
                relayer: self.admin.pubkey(),
                config: self.config,
                usdc_mint: self.usdc,
                provider: b.provider,
                bond_vault: pda(&[Provider::BOND_SEED, b.provider.as_ref()]),
                block: b.key,
                channel: *channel,
                channel_vault: pda(&[Channel::VAULT_SEED, channel.as_ref()]),
                claim_mint: b.claim_mint,
                escrow: b.escrow,
                instructions: solana_sdk_ids::sysvar::instructions::ID,
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    /// `settle_batch` over `(channel, cumulative, expires_at)`; the channel pairs go in the remaining accounts.
    pub fn ix_settle_batch(&self, b: &Blk, entries: &[(Pubkey, u64, i64)]) -> Instruction {
        let mut ix = self.ix(
            cusp::instruction::SettleBatch { vouchers: entries.iter().map(|(_, c, e)| BatchVoucher { cumulative: *c, expires_at: *e }).collect() }.data(),
            cusp::accounts::SettleBatch {
                relayer: self.admin.pubkey(),
                config: self.config,
                usdc_mint: self.usdc,
                provider: b.provider,
                bond_vault: pda(&[Provider::BOND_SEED, b.provider.as_ref()]),
                block: b.key,
                claim_mint: b.claim_mint,
                escrow: b.escrow,
                instructions: solana_sdk_ids::sysvar::instructions::ID,
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        );
        for (ch, _, _) in entries {
            ix.accounts.push(anchor_lang::solana_program::instruction::AccountMeta::new(*ch, false));
            ix.accounts.push(anchor_lang::solana_program::instruction::AccountMeta::new(pda(&[Channel::VAULT_SEED, ch.as_ref()]), false));
        }
        ix
    }

    pub fn ix_finalize_settlement(&self, b: &Blk, channel: &Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::FinalizeSettlement {}.data(),
            cusp::accounts::FinalizeSettlement {
                cranker: self.admin.pubkey(),
                config: self.config,
                usdc_mint: self.usdc,
                provider: b.provider,
                bond_vault: pda(&[Provider::BOND_SEED, b.provider.as_ref()]),
                block: b.key,
                channel: *channel,
                channel_vault: pda(&[Channel::VAULT_SEED, channel.as_ref()]),
                claim_mint: b.claim_mint,
                escrow: b.escrow,
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_cancel_settlement(&self, signer: &Pubkey, b: &Blk, channel: &Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::CancelSettlement {}.data(),
            cusp::accounts::CancelSettlement { signer: *signer, config: self.config, block: b.key, channel: *channel, event_authority: event_authority(), program: cusp::id() },
        )
    }

    pub fn ix_set_signer(&self, owner: &Pubkey, channel: &Pubkey, signer: Pubkey, policy: SignerPolicy) -> Instruction {
        self.ix(
            cusp::instruction::SetSigner { signer, policy }.data(),
            cusp::accounts::SetSigner { owner: *owner, channel: *channel, event_authority: event_authority(), program: cusp::id() },
        )
    }

    pub fn ix_revoke_signer(&self, owner: &Pubkey, channel: &Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::RevokeSigner {}.data(),
            cusp::accounts::SetSigner { owner: *owner, channel: *channel, event_authority: event_authority(), program: cusp::id() },
        )
    }

    pub fn ix_request_close(&self, b: &Blk, owner: &Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::RequestCloseChannel {}.data(),
            cusp::accounts::RequestCloseChannel {
                owner: *owner,
                config: self.config,
                block: b.key,
                channel: self.channel_key(b, owner),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_close_channel(&self, b: &Blk, owner: &Pubkey) -> Instruction {
        self.ix_close_channel_by(b, owner, owner, true)
    }

    /// `closer` may differ from the owner once the block is settled; `return_claims` passes the owner's claim account.
    pub fn ix_close_channel_by(&self, b: &Blk, closer: &Pubkey, owner: &Pubkey, return_claims: bool) -> Instruction {
        let channel = self.channel_key(b, owner);
        let rent_payer = self.svm.get_account(&channel).map(|_| self.load::<Channel>(&channel).rent_payer).unwrap_or(*owner);
        self.ix(
            cusp::instruction::CloseChannel {}.data(),
            cusp::accounts::CloseChannel {
                closer: *closer,
                owner: *owner,
                rent_payer,
                config: self.config,
                block: b.key,
                channel,
                channel_vault: pda(&[Channel::VAULT_SEED, channel.as_ref()]),
                claim_mint: b.claim_mint,
                owner_claims: return_claims.then(|| ata(owner, &b.claim_mint)),
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_report_miss(&self, attestor: &Pubkey, b: &Blk, channel: &Pubkey, tokens: u64) -> Instruction {
        self.ix(
            cusp::instruction::ReportMiss { tokens, evidence: [9; 32] }.data(),
            cusp::accounts::ReportMiss {
                attestor: *attestor,
                config: self.config,
                provider: b.provider,
                block: b.key,
                channel: *channel,
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_attest(&self, attestor: &Pubkey, provider: &Pubkey, input: AttestationInput) -> Instruction {
        self.ix(
            cusp::instruction::AttestProvider { input }.data(),
            cusp::accounts::AttestProvider { attestor: *attestor, config: self.config, provider: *provider, event_authority: event_authority(), program: cusp::id() },
        )
    }

    pub fn ix_attest_availability(&self, attestor: &Pubkey, b: &Blk, availability_bps: u16) -> Instruction {
        self.ix(
            cusp::instruction::AttestAvailability { availability_bps, evidence: [4; 32] }.data(),
            cusp::accounts::AttestAvailability { attestor: *attestor, config: self.config, block: b.key, event_authority: event_authority(), program: cusp::id() },
        )
    }

    pub fn listing_key(&self, b: &Blk, seller: &Pubkey, id: u64) -> Pubkey {
        pda(&[Listing::SEED, b.key.as_ref(), seller.as_ref(), &id.to_le_bytes()])
    }

    pub fn ix_list_resale(&self, b: &Blk, seller: &Pubkey, id: u64, qty: u64, price: u64) -> Instruction {
        let listing = self.listing_key(b, seller, id);
        self.ix(
            cusp::instruction::ListResale { listing_id: id, qty, price }.data(),
            cusp::accounts::ListResale {
                payer: *seller,
                seller: *seller,
                config: self.config,
                block: b.key,
                listing,
                listing_vault: pda(&[Listing::VAULT_SEED, listing.as_ref()]),
                claim_mint: b.claim_mint,
                seller_claims: ata(seller, &b.claim_mint),
                token_program: token_program(),
                system_program: system_program::ID,
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn ix_buy_resale(&self, b: &Blk, buyer: &Pubkey, seller: &Pubkey, id: u64, qty: u64, max_price: u64) -> Instruction {
        let listing = self.listing_key(b, seller, id);
        self.ix(
            cusp::instruction::BuyResale { qty, max_price }.data(),
            cusp::accounts::BuyResale {
                buyer: *buyer,
                config: self.config,
                usdc_mint: self.usdc,
                block: b.key,
                model: b.model,
                listing,
                listing_vault: pda(&[Listing::VAULT_SEED, listing.as_ref()]),
                claim_mint: b.claim_mint,
                buyer_claims: ata(buyer, &b.claim_mint),
                buyer_usdc: ata(buyer, &self.usdc),
                seller_usdc: ata(seller, &self.usdc),
                escrow: b.escrow,
                token_program: token_program(),
                associated_token_program: spl_associated_token_account::program::ID,
                system_program: system_program::ID,
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_cancel_resale(&self, b: &Blk, seller: &Pubkey, id: u64) -> Instruction {
        self.ix_cancel_resale_by(b, seller, seller, id, true)
    }

    pub fn ix_cancel_resale_by(&self, b: &Blk, closer: &Pubkey, seller: &Pubkey, id: u64, return_claims: bool) -> Instruction {
        let listing = self.listing_key(b, seller, id);
        let rent_payer = self.svm.get_account(&listing).map(|_| self.load::<Listing>(&listing).rent_payer).unwrap_or(*seller);
        self.ix(
            cusp::instruction::CancelResale {}.data(),
            cusp::accounts::CancelResale {
                closer: *closer,
                seller: *seller,
                rent_payer,
                config: self.config,
                block: b.key,
                listing,
                listing_vault: pda(&[Listing::VAULT_SEED, listing.as_ref()]),
                claim_mint: b.claim_mint,
                seller_claims: return_claims.then(|| ata(seller, &b.claim_mint)),
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_settle_block(&self, b: &Blk) -> Instruction {
        self.ix(
            cusp::instruction::SettleBlock {}.data(),
            cusp::accounts::SettleBlock {
                cranker: self.admin.pubkey(),
                config: self.config,
                usdc_mint: self.usdc,
                provider: b.provider,
                bond_vault: pda(&[Provider::BOND_SEED, b.provider.as_ref()]),
                block: b.key,
                escrow: b.escrow,
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_claim_refund(&self, b: &Blk, owner: &Pubkey) -> Instruction {
        self.ix_claim_refund_by(b, owner, owner)
    }

    pub fn ix_claim_refund_by(&self, b: &Blk, cranker: &Pubkey, owner: &Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::ClaimRefund {}.data(),
            cusp::accounts::ClaimRefund {
                cranker: *cranker,
                config: self.config,
                usdc_mint: self.usdc,
                block: b.key,
                channel: self.channel_key(b, owner),
                escrow: b.escrow,
                owner_usdc: ata(owner, &self.usdc),
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_close_block(&self, b: &Blk) -> Instruction {
        self.ix(
            cusp::instruction::CloseBlock {}.data(),
            cusp::accounts::CloseBlock {
                cranker: self.admin.pubkey(),
                config: self.config,
                usdc_mint: self.usdc,
                provider_authority: b.authority,
                block: b.key,
                book: b.book,
                escrow: b.escrow,
                treasury: self.treasury,
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_sweep_fees(&self, b: &Blk) -> Instruction {
        self.ix(
            cusp::instruction::SweepFees {}.data(),
            cusp::accounts::SweepFees {
                cranker: self.admin.pubkey(),
                config: self.config,
                usdc_mint: self.usdc,
                block: b.key,
                model: b.model,
                escrow: b.escrow,
                treasury: self.treasury,
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    pub fn ix_redeem_expired(&self, b: &Blk, holder: &Pubkey, tokens: u64) -> Instruction {
        self.ix(
            cusp::instruction::RedeemExpired { tokens }.data(),
            cusp::accounts::RedeemExpired {
                holder: *holder,
                config: self.config,
                usdc_mint: self.usdc,
                block: b.key,
                escrow: b.escrow,
                claim_mint: b.claim_mint,
                holder_claims: ata(holder, &b.claim_mint),
                holder_usdc: ata(holder, &self.usdc),
                token_program: token_program(),
                event_authority: event_authority(),
                program: cusp::id(),
            },
        )
    }

    /// Sweep a block's fees and counters (any time; required before `close_block`).
    pub fn sweep(&mut self, b: &Blk) {
        let ix = self.ix_sweep_fees(b);
        self.exec(&self.admin.insecure_clone(), ix).unwrap();
    }

    pub fn pause(&mut self, paused: bool) {
        let admin = self.admin.insecure_clone();
        let ix = self.ix_set_paused(&admin.pubkey(), paused);
        self.exec(&admin, ix).unwrap();
    }

    /// The provider's free bond, which is where its sale proceeds land.
    pub fn free_bond(&self, p: &Prov) -> u64 {
        self.provider(&p.key).free_bond()
    }
}

/// A block sold to several buyers, `each` tokens apiece at `price`, bids settled and fees swept.
pub fn shared_block(env: &mut Env, p: &Prov, m: &Model, buyers: &[Keypair], each: u64, price: u64) -> Blk {
    let b = env.list(p, &m.key, each * buyers.len() as u64, price);
    let deposit = cusp::math::value_ceil(each, price).unwrap();
    let salts: Vec<_> = buyers.iter().map(|w| env.commit(&b, w, price, each, deposit)).collect();
    env.to_reveal(&b);
    for (w, s) in buyers.iter().zip(salts) {
        env.reveal(&b, w, price, each, s).unwrap();
    }
    env.to_clear(&b);
    env.clear(&b).unwrap();
    for w in buyers {
        env.settle_bid(&b, &w.pubkey()).unwrap();
    }
    env.sweep(&b);
    b
}

/// A block of `quantity` tokens sold entirely to `buyer` at `price`: listed, bid, cleared, settled.
pub fn sold_block(env: &mut Env, p: &Prov, m: &Model, buyer: &Keypair, quantity: u64, price: u64) -> Blk {
    let b = env.list(p, &m.key, quantity, price);
    let deposit = cusp::math::value_ceil(quantity, price).unwrap();
    let salt = env.commit(&b, buyer, price, quantity, deposit);
    env.to_reveal(&b);
    env.reveal(&b, buyer, price, quantity, salt).unwrap();
    env.to_clear(&b);
    env.clear(&b).unwrap();
    env.settle_bid(&b, &buyer.pubkey()).unwrap();
    // A keeper sweeps the primary fee to the treasury (P-3); tests that look at the unswept state build their own.
    env.sweep(&b);
    b
}
