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
        math::{bid_commitment, model_hash},
        state::*,
        voucher::voucher_message,
        AttestationInput, ConfigParams, ListBlockParams,
    },
    ed25519_dalek::{Signer as _, SigningKey},
    litesvm::LiteSVM,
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
    let pk = signer.verifying_key().to_bytes();
    let sig = signer.sign(msg).to_bytes();
    let pk_off = 16u16;
    let sig_off = pk_off + 32;
    let msg_off = sig_off + 64;
    let mut data = vec![1u8, 0u8];
    for v in [sig_off, u16::MAX, pk_off, u16::MAX, msg_off, msg.len() as u16, u16::MAX] {
        data.extend_from_slice(&v.to_le_bytes());
    }
    data.extend_from_slice(&pk);
    data.extend_from_slice(&sig);
    data.extend_from_slice(msg);
    Instruction { program_id: solana_sdk_ids::ed25519_program::ID, accounts: vec![], data }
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
        ed25519_ix(&self.signing, &voucher_message(channel, cumulative))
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
    pub usdc: Pubkey,
    pub config: Pubkey,
    pub treasury: Pubkey,
}

pub const MIN_BID_DEPOSIT: u64 = USDC;

pub fn default_params(guardian: Pubkey, attestor: Pubkey, fee_recipient: Pubkey) -> ConfigParams {
    ConfigParams {
        guardian,
        attestor,
        fee_recipient,
        primary_fee_bps: 500,
        resale_fee_bps: 100,
        advance_bps: 3_000,
        bond_bps: 2_000,
        penalty_bps: 5_000,
        max_dev_share_bps: 5_000,
        min_provider_bond: 10 * USDC,
        min_bid_deposit: MIN_BID_DEPOSIT,
        channel_dispute_secs: 3_600,
        settle_grace_secs: GRACE,
        clear_grace_secs: GRACE,
    }
}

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
        for k in [&admin, &guardian, &attestor, &fee_recipient] {
            svm.airdrop(&k.pubkey(), 1_000_000_000_000).unwrap();
        }
        let mut env = Env {
            svm,
            admin,
            guardian,
            attestor,
            fee_recipient,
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
        default_params(self.guardian.pubkey(), self.attestor.pubkey(), self.fee_recipient.pubkey())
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
        let ix = self.ix_register_provider(&kp.pubkey(), "node", "http://127.0.0.1:9001", kp.pubkey(), bond * USDC);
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
        let ixs = [key.voucher(channel, cumulative), self.ix_settle_channel(b, channel, cumulative)];
        self.exec_many(&self.admin.insecure_clone(), &ixs)
    }

    // Instruction builders, one per instruction.

    pub fn ix_init_config(&self, authority: &Pubkey, admin: Pubkey, params: ConfigParams) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::InitConfig { admin, params }.data(),
            cusp::accounts::InitConfig {
                authority: *authority,
                program: cusp::id(),
                program_data: program_data_address(),
                config: self.config,
                usdc_mint: self.usdc,
                treasury: self.treasury,
                token_program: token_program(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_update_config(&self, admin: &Pubkey, params: ConfigParams) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::UpdateConfig { params }.data(),
            cusp::accounts::AdminOnly { admin: *admin, config: self.config }.to_account_metas(None),
        )
    }

    pub fn ix_propose_admin(&self, admin: &Pubkey, new_admin: Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::ProposeAdmin { new_admin }.data(),
            cusp::accounts::AdminOnly { admin: *admin, config: self.config }.to_account_metas(None),
        )
    }

    pub fn ix_accept_admin(&self, pending_admin: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::AcceptAdmin {}.data(),
            cusp::accounts::AcceptAdmin { pending_admin: *pending_admin, config: self.config }.to_account_metas(None),
        )
    }

    pub fn ix_set_paused(&self, signer: &Pubkey, paused: bool) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::SetPaused { paused }.data(),
            cusp::accounts::SetPaused { signer: *signer, config: self.config }.to_account_metas(None),
        )
    }

    pub fn ix_withdraw_treasury(&self, admin: &Pubkey, destination: &Pubkey, amount: u64) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::WithdrawTreasury { amount }.data(),
            cusp::accounts::WithdrawTreasury {
                admin: *admin,
                config: self.config,
                usdc_mint: self.usdc,
                treasury: self.treasury,
                destination: *destination,
                token_program: token_program(),
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_verify_model(&self, admin: &Pubkey, model: &Pubkey, verified: bool) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::VerifyModel { verified }.data(),
            cusp::accounts::VerifyModel { admin: *admin, config: self.config, model: *model }.to_account_metas(None),
        )
    }

    pub fn ix_claim_dev_fees(&self, model: &Pubkey, developer_usdc: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::ClaimDevFees {}.data(),
            cusp::accounts::ClaimDevFees {
                config: self.config,
                usdc_mint: self.usdc,
                model: *model,
                treasury: self.treasury,
                developer_usdc: *developer_usdc,
                token_program: token_program(),
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_register_model(&self, registrar: &Pubkey, model_id: &str, weights_hash: [u8; 32], developer: Pubkey, dev_share_bps: u16) -> Instruction {
        let h = model_hash(model_id);
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::RegisterModel { model_hash: h, model_id: model_id.to_string(), weights_hash, developer, dev_share_bps }.data(),
            cusp::accounts::RegisterModel { registrar: *registrar, config: self.config, model: pda(&[ModelEntry::SEED, &h]), system_program: system_program::ID }
                .to_account_metas(None),
        )
    }

    pub fn ix_update_model(&self, developer: &Pubkey, model: &Pubkey, new_developer: Pubkey, dev_share_bps: u16) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::UpdateModel { new_developer, dev_share_bps }.data(),
            cusp::accounts::UpdateModel { developer: *developer, config: self.config, model: *model }.to_account_metas(None),
        )
    }

    pub fn ix_register_provider(&self, authority: &Pubkey, name: &str, endpoint: &str, receipt_signer: Pubkey, bond: u64) -> Instruction {
        let provider = pda(&[Provider::SEED, authority.as_ref()]);
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::RegisterProvider { name: name.into(), endpoint: endpoint.into(), receipt_signer, bond }.data(),
            cusp::accounts::RegisterProvider {
                authority: *authority,
                config: self.config,
                usdc_mint: self.usdc,
                provider,
                bond_vault: pda(&[Provider::BOND_SEED, provider.as_ref()]),
                authority_usdc: ata(authority, &self.usdc),
                token_program: token_program(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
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
        }
    }

    pub fn ix_top_up_bond(&self, p: &Prov, amount: u64) -> Instruction {
        Instruction::new_with_bytes(cusp::id(), &cusp::instruction::TopUpBond { amount }.data(), self.bond_accounts(p).to_account_metas(None))
    }

    pub fn ix_withdraw_bond(&self, p: &Prov, amount: u64) -> Instruction {
        Instruction::new_with_bytes(cusp::id(), &cusp::instruction::WithdrawBond { amount }.data(), self.bond_accounts(p).to_account_metas(None))
    }

    pub fn ix_update_provider(&self, p: &Prov, endpoint: Option<String>, receipt_signer: Option<Pubkey>) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::UpdateProvider { name: None, endpoint, receipt_signer }.data(),
            cusp::accounts::UpdateProvider { authority: p.kp.pubkey(), provider: p.key }.to_account_metas(None),
        )
    }

    pub fn ix_list_block(&self, b: &Blk, params: ListBlockParams) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::ListBlock { block_id: b.id, params }.data(),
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
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_commit_bid(&self, b: &Blk, bidder: &Pubkey, commitment: [u8; 32], deposit: u64) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::CommitBid { commitment, deposit }.data(),
            cusp::accounts::CommitBid {
                bidder: *bidder,
                config: self.config,
                usdc_mint: self.usdc,
                block: b.key,
                bid: pda(&[Bid::SEED, b.key.as_ref(), bidder.as_ref()]),
                escrow: b.escrow,
                bidder_usdc: ata(bidder, &self.usdc),
                token_program: token_program(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_reveal_bid(&self, b: &Blk, bidder: &Pubkey, price: u64, qty: u64, salt: [u8; 32]) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::RevealBid { price, qty, salt }.data(),
            cusp::accounts::RevealBid { bidder: *bidder, config: self.config, block: b.key, bid: pda(&[Bid::SEED, b.key.as_ref(), bidder.as_ref()]), book: b.book }.to_account_metas(None),
        )
    }

    pub fn ix_clear_auction(&self, b: &Blk) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::ClearAuction {}.data(),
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
                treasury: self.treasury,
                token_program: token_program(),
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_settle_bid(&self, b: &Blk, bidder: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::SettleBid {}.data(),
            cusp::accounts::SettleBid {
                payer: self.admin.pubkey(),
                config: self.config,
                usdc_mint: self.usdc,
                block: b.key,
                book: b.book,
                bid: pda(&[Bid::SEED, b.key.as_ref(), bidder.as_ref()]),
                bidder: *bidder,
                escrow: b.escrow,
                claim_mint: b.claim_mint,
                bidder_usdc: ata(bidder, &self.usdc),
                bidder_claims: ata(bidder, &b.claim_mint),
                token_program: token_program(),
                associated_token_program: spl_associated_token_account::program::ID,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_cancel_block(&self, b: &Blk, signer: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::CancelBlock {}.data(),
            cusp::accounts::CancelBlock { signer: *signer, config: self.config, provider: b.provider, block: b.key }.to_account_metas(None),
        )
    }

    pub fn ix_open_channel(&self, b: &Blk, owner: &Pubkey, amount: u64, signer: Pubkey) -> Instruction {
        let channel = self.channel_key(b, owner);
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::OpenChannel { amount, signer }.data(),
            cusp::accounts::OpenChannel {
                owner: *owner,
                config: self.config,
                block: b.key,
                channel,
                channel_vault: pda(&[Channel::VAULT_SEED, channel.as_ref()]),
                claim_mint: b.claim_mint,
                owner_claims: ata(owner, &b.claim_mint),
                token_program: token_program(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_fund_channel(&self, b: &Blk, owner: &Pubkey, amount: u64) -> Instruction {
        let channel = self.channel_key(b, owner);
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::FundChannel { amount }.data(),
            cusp::accounts::FundChannel {
                owner: *owner,
                config: self.config,
                block: b.key,
                channel,
                channel_vault: pda(&[Channel::VAULT_SEED, channel.as_ref()]),
                claim_mint: b.claim_mint,
                owner_claims: ata(owner, &b.claim_mint),
                token_program: token_program(),
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_settle_channel(&self, b: &Blk, channel: &Pubkey, cumulative: u64) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::SettleChannel { cumulative }.data(),
            cusp::accounts::SettleChannel {
                relayer: self.admin.pubkey(),
                config: self.config,
                usdc_mint: self.usdc,
                provider: b.provider,
                bond_vault: pda(&[Provider::BOND_SEED, b.provider.as_ref()]),
                model: b.model,
                block: b.key,
                channel: *channel,
                channel_vault: pda(&[Channel::VAULT_SEED, channel.as_ref()]),
                claim_mint: b.claim_mint,
                escrow: b.escrow,
                instructions: solana_sdk_ids::sysvar::instructions::ID,
                token_program: token_program(),
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_request_close(&self, b: &Blk, owner: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::RequestCloseChannel {}.data(),
            cusp::accounts::RequestCloseChannel { owner: *owner, channel: self.channel_key(b, owner) }.to_account_metas(None),
        )
    }

    pub fn ix_close_channel(&self, b: &Blk, owner: &Pubkey) -> Instruction {
        self.ix_close_channel_by(b, owner, owner, true)
    }

    /// `closer` may differ from the owner once the block is settled; `return_claims` passes the owner's claim account.
    pub fn ix_close_channel_by(&self, b: &Blk, closer: &Pubkey, owner: &Pubkey, return_claims: bool) -> Instruction {
        let channel = self.channel_key(b, owner);
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::CloseChannel {}.data(),
            cusp::accounts::CloseChannel {
                closer: *closer,
                owner: *owner,
                block: b.key,
                channel,
                channel_vault: pda(&[Channel::VAULT_SEED, channel.as_ref()]),
                claim_mint: b.claim_mint,
                owner_claims: return_claims.then(|| ata(owner, &b.claim_mint)),
                token_program: token_program(),
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_report_miss(&self, attestor: &Pubkey, b: &Blk, channel: &Pubkey, tokens: u64) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::ReportMiss { tokens, evidence: [9; 32] }.data(),
            cusp::accounts::ReportMiss { attestor: *attestor, config: self.config, provider: b.provider, block: b.key, channel: *channel }.to_account_metas(None),
        )
    }

    pub fn ix_attest(&self, attestor: &Pubkey, provider: &Pubkey, input: AttestationInput) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::AttestProvider { input }.data(),
            cusp::accounts::AttestProvider { attestor: *attestor, config: self.config, provider: *provider }.to_account_metas(None),
        )
    }

    pub fn listing_key(&self, b: &Blk, seller: &Pubkey, id: u64) -> Pubkey {
        pda(&[Listing::SEED, b.key.as_ref(), seller.as_ref(), &id.to_le_bytes()])
    }

    pub fn ix_list_resale(&self, b: &Blk, seller: &Pubkey, id: u64, qty: u64, price: u64) -> Instruction {
        let listing = self.listing_key(b, seller, id);
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::ListResale { listing_id: id, qty, price }.data(),
            cusp::accounts::ListResale {
                seller: *seller,
                config: self.config,
                block: b.key,
                listing,
                listing_vault: pda(&[Listing::VAULT_SEED, listing.as_ref()]),
                claim_mint: b.claim_mint,
                seller_claims: ata(seller, &b.claim_mint),
                token_program: token_program(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn ix_buy_resale(&self, b: &Blk, buyer: &Pubkey, seller: &Pubkey, id: u64, qty: u64, max_price: u64) -> Instruction {
        let listing = self.listing_key(b, seller, id);
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::BuyResale { qty, max_price }.data(),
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
                treasury: self.treasury,
                token_program: token_program(),
                associated_token_program: spl_associated_token_account::program::ID,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_cancel_resale(&self, b: &Blk, seller: &Pubkey, id: u64) -> Instruction {
        self.ix_cancel_resale_by(b, seller, seller, id, true)
    }

    pub fn ix_cancel_resale_by(&self, b: &Blk, closer: &Pubkey, seller: &Pubkey, id: u64, return_claims: bool) -> Instruction {
        let listing = self.listing_key(b, seller, id);
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::CancelResale {}.data(),
            cusp::accounts::CancelResale {
                closer: *closer,
                seller: *seller,
                block: b.key,
                listing,
                listing_vault: pda(&[Listing::VAULT_SEED, listing.as_ref()]),
                claim_mint: b.claim_mint,
                seller_claims: return_claims.then(|| ata(seller, &b.claim_mint)),
                token_program: token_program(),
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_settle_block(&self, b: &Blk) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::SettleBlock {}.data(),
            cusp::accounts::SettleBlock {
                cranker: self.admin.pubkey(),
                config: self.config,
                usdc_mint: self.usdc,
                provider: b.provider,
                bond_vault: pda(&[Provider::BOND_SEED, b.provider.as_ref()]),
                block: b.key,
                escrow: b.escrow,
                token_program: token_program(),
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_claim_refund(&self, b: &Blk, owner: &Pubkey) -> Instruction {
        self.ix_claim_refund_by(b, owner, owner)
    }

    pub fn ix_claim_refund_by(&self, b: &Blk, cranker: &Pubkey, owner: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::ClaimRefund {}.data(),
            cusp::accounts::ClaimRefund {
                cranker: *cranker,
                config: self.config,
                usdc_mint: self.usdc,
                block: b.key,
                channel: self.channel_key(b, owner),
                escrow: b.escrow,
                owner_usdc: ata(owner, &self.usdc),
                token_program: token_program(),
            }
            .to_account_metas(None),
        )
    }

    pub fn ix_close_block(&self, b: &Blk) -> Instruction {
        Instruction::new_with_bytes(
            cusp::id(),
            &cusp::instruction::CloseBlock {}.data(),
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
            }
            .to_account_metas(None),
        )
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
    b
}
