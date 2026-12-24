//! LiteSVM harness: the built program, a local 6-decimal USDC mint, the protocol config, and a builder for every
//! instruction from the Anchor client types. Hermetic: no RPC, no validator. Build the program first
//! (`protocol/scripts/build.sh`, or `protocol/scripts/test.sh`, which builds when needed).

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
    cusp::{events::Role, merkle::ScoreLeaf, state::*, ConfigParams, FundEntry, OfferTerms, RegisterModelArgs, Roles},
    anchor_lang::prelude::AccountMeta,
    litesvm::{types::TransactionMetadata, LiteSVM},
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

pub const USDC: u64 = 1_000_000;
pub const T0: i64 = 1_800_000_000;
pub const MIN_STAKE: u64 = 10 * USDC;
pub const UNBONDING: i64 = 7 * DAY;
pub const CLAIM_WINDOW: i64 = 7 * DAY;
pub const SWEEP: i64 = 30 * DAY;

pub fn token_program() -> Pubkey {
    spl_token::id()
}

pub fn send(svm: &mut LiteSVM, payer: &Keypair, signers: &[&Keypair], ixs: &[Instruction]) -> Result<(), String> {
    send_meta(svm, payer, signers, ixs).map(|_| ())
}

/// Returns the transaction's metadata: compute used, logs and the inner instructions that carry the program's events.
pub fn send_meta(svm: &mut LiteSVM, payer: &Keypair, signers: &[&Keypair], ixs: &[Instruction]) -> Result<TransactionMetadata, String> {
    svm.expire_blockhash();
    let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &svm.latest_blockhash());
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
    svm.send_transaction(tx).map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")))
}

fn base64(s: &str) -> Vec<u8> {
    let val = |c: u8| match c {
        b'A'..=b'Z' => c - b'A',
        b'a'..=b'z' => c - b'a' + 26,
        b'0'..=b'9' => c - b'0' + 52,
        b'+' => 62,
        b'/' => 63,
        _ => 0,
    };
    let b: Vec<u8> = s.bytes().filter(|c| *c != b'=').collect();
    let mut out = Vec::new();
    for chunk in b.chunks(4) {
        let mut n = 0u32;
        for (i, c) in chunk.iter().enumerate() {
            n |= (val(*c) as u32) << (18 - 6 * i);
        }
        let bytes = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        out.extend_from_slice(&bytes[..chunk.len().saturating_sub(1)]);
    }
    out
}

/// The program's events of type `T` in a transaction (`emit!` writes each as a `Program data:` log line).
pub fn events<T: anchor_lang::Event + anchor_lang::AnchorDeserialize + anchor_lang::Discriminator>(meta: &TransactionMetadata) -> Vec<T> {
    meta.logs
        .iter()
        .filter_map(|l| l.strip_prefix("Program data: "))
        .filter_map(|b| {
            let d = base64(b);
            let disc = T::DISCRIMINATOR;
            (d.len() >= disc.len() && &d[..disc.len()] == disc).then(|| T::try_from_slice(&d[disc.len()..]).unwrap())
        })
        .collect()
}

/// Assert a failure that carries the named error.
pub fn expect_err<T>(r: Result<T, String>, name: &str) {
    match r {
        Ok(_) => panic!("expected {name}, got success"),
        Err(logs) => assert!(logs.contains(name), "expected {name} in logs:\n{logs}"),
    }
}

pub fn ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    get_associated_token_address_with_program_id(owner, mint, &token_program())
}

pub fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &cusp::id()).0
}

pub fn program_data_address() -> Pubkey {
    Pubkey::find_program_address(&[cusp::id().as_ref()], &solana_sdk_ids::bpf_loader_upgradeable::ID).0
}

pub fn provider_pda(authority: &Pubkey) -> Pubkey {
    pda(&[Provider::SEED, authority.as_ref()])
}
pub fn stake_vault_pda(authority: &Pubkey) -> Pubkey {
    pda(&[Provider::STAKE_SEED, authority.as_ref()])
}
pub fn rkey_pda(key: &Pubkey) -> Pubkey {
    pda(&[ReceiptKey::SEED, key.as_ref()])
}
pub fn model_pda(root: &[u8; 32]) -> Pubkey {
    pda(&[ModelEntry::SEED, root])
}
pub fn dev_vault_pda(root: &[u8; 32]) -> Pubkey {
    pda(&[DevVault::SEED, root])
}
pub fn dev_vault_usdc(root: &[u8; 32]) -> Pubkey {
    pda(&[DevVault::VAULT_SEED, root])
}
pub fn offer_pda(provider: &Pubkey, root: &[u8; 32]) -> Pubkey {
    pda(&[Offer::SEED, provider.as_ref(), root])
}
pub fn anchor_pda(kind: AnchorKind, epoch: u64) -> Pubkey {
    pda(&[EpochAnchor::SEED, &[kind.seed()], &epoch.to_le_bytes()])
}
pub fn stats_pda(provider: &Pubkey, root: &[u8; 32]) -> Pubkey {
    pda(&[ProviderModelStats::SEED, provider.as_ref(), root])
}

/// Devnet parameters (`docs/spec.md` section 8).
pub fn devnet_params() -> ConfigParams {
    ConfigParams { fee_bps: 200, dev_share_bps: 100, max_royalty_bps: 1_000, min_stake: MIN_STAKE, unbonding_secs: UNBONDING, claim_window_secs: CLAIM_WINDOW, unclaimed_sweep_secs: SWEEP }
}

pub fn model_args(root: [u8; 32], slug: &str) -> RegisterModelArgs {
    RegisterModelArgs { manifest_root: root, slug: slug.into(), hf_repo: "Qwen/Qwen3-8B".into(), hf_commit: [9; 20], weights_root: [8; 32], licence_class: LICENCE_PERMISSIVE, quantization: "bf16".into(), base_manifest: [0; 32] }
}

pub fn terms(price_in: u64, price_out: u64) -> OfferTerms {
    OfferTerms { price_in, price_out, price_cached: price_in / 2, context_length: 32_768, max_output: 8_192, quantization: "bf16".into(), flags: OFFER_TOOLS | OFFER_JSON | OFFER_STREAMING }
}

/// A registered provider: its authority wallet and one receipt key.
pub struct Prov {
    pub kp: Keypair,
    pub rkey: Keypair,
}

impl Prov {
    pub fn authority(&self) -> Pubkey {
        self.kp.pubkey()
    }
    pub fn pda(&self) -> Pubkey {
        provider_pda(&self.kp.pubkey())
    }
}

pub struct Env {
    pub svm: LiteSVM,
    /// The program's upgrade authority, which initializes the config and stays its admin in these tests.
    pub admin: Keypair,
    pub operator: Keypair,
    pub attestor: Keypair,
    pub claim_verifier: Keypair,
    pub pauser: Keypair,
    pub usdc: Pubkey,
    pub config: Pubkey,
    pub pool: Pubkey,
    pub pool_vault: Pubkey,
}

impl Env {
    /// The program deployed with `admin` as its upgrade authority, a local 6-decimal USDC mint, no config yet.
    pub fn deployed() -> Env {
        let mut svm = LiteSVM::new().with_precompiles();
        let bytes = include_bytes!(concat!(env!("CARGO_TARGET_TMPDIR"), "/../deploy/cusp.so"));
        svm.add_program(cusp::id(), bytes).unwrap();
        let admin = Keypair::new();
        let operator = Keypair::new();
        let attestor = Keypair::new();
        let claim_verifier = Keypair::new();
        let pauser = Keypair::new();
        for k in [&admin, &operator, &attestor, &claim_verifier, &pauser] {
            svm.airdrop(&k.pubkey(), 1_000_000_000_000).unwrap();
        }
        let mut env = Env {
            svm,
            admin,
            operator,
            attestor,
            claim_verifier,
            pauser,
            usdc: Pubkey::default(),
            config: pda(&[Config::SEED]),
            pool: pda(&[OpenWeightsPool::SEED]),
            pool_vault: pda(&[OpenWeightsPool::VAULT_SEED]),
        };
        let authority = env.admin.pubkey();
        env.set_upgrade_authority(Some(authority));
        env.warp(T0);
        env.usdc = env.create_mint(6);
        env
    }

    pub fn new() -> Env {
        let mut env = Env::deployed();
        let ix = env.ix_init_config(&env.admin.pubkey(), env.admin.pubkey(), devnet_params());
        env.exec(&env.admin.insecure_clone(), ix).unwrap();
        env
    }

    pub fn roles(&self) -> Roles {
        Roles { operator: self.operator.pubkey(), attestors: [self.attestor.pubkey(), Pubkey::default(), Pubkey::default()], claim_verifier: self.claim_verifier.pubkey(), pauser: self.pauser.pubkey() }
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

    pub fn advance(&mut self, secs: i64) {
        let t = self.now() + secs;
        self.warp(t);
    }

    pub fn now(&self) -> i64 {
        let clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp
    }

    // Transactions.

    pub fn exec(&mut self, signer: &Keypair, ix: Instruction) -> Result<(), String> {
        send(&mut self.svm, signer, &[signer], &[ix])
    }

    pub fn exec_with(&mut self, payer: &Keypair, signers: &[&Keypair], ixs: &[Instruction]) -> Result<(), String> {
        send(&mut self.svm, payer, signers, ixs)
    }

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

    pub fn mint_to(&mut self, account: &Pubkey, amount: u64) {
        let admin = self.admin.insecure_clone();
        let ix = spl_token::instruction::mint_to(&spl_token::id(), &self.usdc, account, &admin.pubkey(), &[], amount).unwrap();
        send(&mut self.svm, &admin, &[&admin], &[ix]).unwrap();
    }

    /// A funded wallet with a USDC account holding `usdc` whole dollars.
    pub fn wallet(&mut self, usdc: u64) -> Keypair {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), 100_000_000_000).unwrap();
        let acct = self.create_ata(&kp.pubkey(), &self.usdc.clone());
        if usdc > 0 {
            self.mint_to(&acct, usdc * USDC);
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

    pub fn exists(&self, key: &Pubkey) -> bool {
        self.svm.get_account(key).map(|a| a.lamports > 0).unwrap_or(false)
    }

    pub fn load<T: AccountDeserialize>(&self, key: &Pubkey) -> T {
        let data = self.svm.get_account(key).unwrap().data;
        T::try_deserialize(&mut data.as_slice()).unwrap()
    }

    pub fn provider(&self, authority: &Pubkey) -> Provider {
        self.load(&provider_pda(authority))
    }

    // Setup shortcuts.

    /// A model build registered by a fresh wallet.
    pub fn model(&mut self, root: [u8; 32], slug: &str) {
        let payer = self.wallet(0);
        let ix = self.ix_register_model(&payer.pubkey(), model_args(root, slug));
        self.exec(&payer, ix).unwrap();
    }

    /// A provider registered with `stake` whole USDC and one receipt key, in one transaction.
    pub fn provider_with_stake(&mut self, stake: u64) -> Prov {
        let kp = self.wallet(stake + 1_000);
        let rkey = Keypair::new();
        let ixs = [self.ix_register_provider(&kp.pubkey(), "node", "https://node.example/.well-known/cusp-node.json", stake * USDC), self.ix_add_receipt_key(&kp.pubkey(), &rkey.pubkey())];
        self.exec_with(&kp, &[&kp, &rkey], &ixs).unwrap();
        Prov { kp, rkey }
    }

    // Instruction builders, one per instruction.

    pub fn ix<A: ToAccountMetas>(&self, data: Vec<u8>, accounts: A) -> Instruction {
        Instruction::new_with_bytes(cusp::id(), &data, accounts.to_account_metas(None))
    }

    pub fn ix_init_config(&self, authority: &Pubkey, admin: Pubkey, params: ConfigParams) -> Instruction {
        self.ix(
            cusp::instruction::InitConfig { admin, roles: self.roles(), params }.data(),
            cusp::accounts::InitConfig {
                authority: *authority,
                program_data: program_data_address(),
                config: self.config,
                usdc_mint: self.usdc,
                pool: self.pool,
                pool_vault: self.pool_vault,
                token_program: token_program(),
                system_program: system_program::ID,
            },
        )
    }

    fn admin_only(&self, admin: &Pubkey) -> cusp::accounts::AdminOnly {
        cusp::accounts::AdminOnly { admin: *admin, config: self.config }
    }

    pub fn ix_set_usdc_mint(&self, admin: &Pubkey, mint: Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::SetUsdcMint {}.data(),
            cusp::accounts::SetUsdcMint {
                admin: *admin,
                config: self.config,
                usdc_mint: mint,
                pool: self.pool,
                pool_vault: pda(&[b"pool_usdc", mint.as_ref()]),
                token_program: token_program(),
                system_program: solana_sdk_ids::system_program::ID,
            },
        )
    }

    pub fn ix_allow_stake_mint(&self, admin: &Pubkey, mint: Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::AllowStakeMint {}.data(),
            cusp::accounts::AllowStakeMint { admin: *admin, config: self.config, mint, stake_mint: pda(&[b"stake_mint", mint.as_ref()]), system_program: solana_sdk_ids::system_program::ID },
        )
    }

    pub fn ix_disallow_stake_mint(&self, admin: &Pubkey, mint: Pubkey) -> Instruction {
        self.ix(cusp::instruction::DisallowStakeMint {}.data(), cusp::accounts::DisallowStakeMint { admin: *admin, config: self.config, stake_mint: pda(&[b"stake_mint", mint.as_ref()]) })
    }

    pub fn ix_update_config(&self, admin: &Pubkey, params: ConfigParams) -> Instruction {
        self.ix(cusp::instruction::UpdateConfig { params }.data(), self.admin_only(admin))
    }

    pub fn ix_set_role(&self, admin: &Pubkey, role: Role, slot: u8, key: Pubkey) -> Instruction {
        self.ix(cusp::instruction::SetRole { role, slot, key }.data(), self.admin_only(admin))
    }

    pub fn ix_propose_admin(&self, admin: &Pubkey, new_admin: Pubkey) -> Instruction {
        self.ix(cusp::instruction::ProposeAdmin { new_admin }.data(), self.admin_only(admin))
    }

    pub fn ix_accept_admin(&self, pending_admin: &Pubkey) -> Instruction {
        self.ix(cusp::instruction::AcceptAdmin {}.data(), cusp::accounts::AcceptAdmin { pending_admin: *pending_admin, config: self.config })
    }

    pub fn ix_set_paused(&self, signer: &Pubkey, paused: bool) -> Instruction {
        self.ix(cusp::instruction::SetPaused { paused }.data(), cusp::accounts::SetPaused { signer: *signer, config: self.config })
    }

    pub fn ix_register_model(&self, payer: &Pubkey, args: RegisterModelArgs) -> Instruction {
        let root = args.manifest_root;
        self.ix(
            cusp::instruction::RegisterModel { args }.data(),
            cusp::accounts::RegisterModel {
                payer: *payer,
                config: self.config,
                model: model_pda(&root),
                dev_vault: dev_vault_pda(&root),
                vault: dev_vault_usdc(&root),
                usdc_mint: self.usdc,
                token_program: token_program(),
                system_program: system_program::ID,
            },
        )
    }

    pub fn ix_correct_model(&self, signer: &Pubkey, args: RegisterModelArgs) -> Instruction {
        let root = args.manifest_root;
        self.ix(cusp::instruction::CorrectModel { args }.data(), cusp::accounts::CorrectModel { claim_verifier: *signer, config: self.config, model: model_pda(&root) })
    }

    pub fn ix_register_provider(&self, authority: &Pubkey, name: &str, manifest_uri: &str, stake: u64) -> Instruction {
        self.ix(
            cusp::instruction::RegisterProvider { name: name.into(), manifest_uri: manifest_uri.into(), manifest_hash: [5; 32], stake }.data(),
            cusp::accounts::RegisterProvider {
                authority: *authority,
                config: self.config,
                provider: provider_pda(authority),
                stake_vault: stake_vault_pda(authority),
                authority_usdc: ata(authority, &self.usdc),
                usdc_mint: self.usdc,
                token_program: token_program(),
                system_program: system_program::ID,
            },
        )
    }

    pub fn ix_update_provider(&self, authority: &Pubkey, name: Option<String>, manifest_uri: Option<String>, agent_asset: Option<Pubkey>) -> Instruction {
        self.ix(
            cusp::instruction::UpdateProvider { name, manifest_uri, manifest_hash: None, agent_asset }.data(),
            cusp::accounts::UpdateProvider { authority: *authority, provider: provider_pda(authority) },
        )
    }

    pub fn ix_add_receipt_key(&self, authority: &Pubkey, key: &Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::AddReceiptKey {}.data(),
            cusp::accounts::AddReceiptKey {
                authority: *authority,
                key: *key,
                config: self.config,
                provider: provider_pda(authority),
                receipt_key: rkey_pda(key),
                system_program: system_program::ID,
            },
        )
    }

    pub fn ix_remove_receipt_key(&self, authority: &Pubkey, key: &Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::RemoveReceiptKey {}.data(),
            cusp::accounts::RemoveReceiptKey { authority: *authority, provider: provider_pda(authority), receipt_key: rkey_pda(key) },
        )
    }

    fn provider_stake(&self, authority: &Pubkey) -> cusp::accounts::ProviderStake {
        cusp::accounts::ProviderStake {
            authority: *authority,
            config: self.config,
            provider: provider_pda(authority),
            stake_vault: stake_vault_pda(authority),
            authority_usdc: ata(authority, &self.usdc),
            usdc_mint: self.usdc,
            token_program: token_program(),
        }
    }

    pub fn ix_add_stake(&self, authority: &Pubkey, amount: u64) -> Instruction {
        self.ix(cusp::instruction::AddStake { amount }.data(), self.provider_stake(authority))
    }

    pub fn ix_request_unstake(&self, authority: &Pubkey, amount: u64) -> Instruction {
        self.ix(cusp::instruction::RequestUnstake { amount }.data(), self.provider_stake(authority))
    }

    pub fn ix_withdraw_stake(&self, authority: &Pubkey) -> Instruction {
        self.ix(cusp::instruction::WithdrawStake {}.data(), self.provider_stake(authority))
    }

    pub fn ix_set_provider_status(&self, signer: &Pubkey, authority: &Pubkey, status: ProviderStatus) -> Instruction {
        self.ix(
            cusp::instruction::SetProviderStatus { status, reason_hash: [3; 32] }.data(),
            cusp::accounts::SetProviderStatus { signer: *signer, config: self.config, provider: provider_pda(authority) },
        )
    }

    pub fn ix_set_leg2_channel(&self, operator: &Pubkey, authority: &Pubkey, channel: Pubkey) -> Instruction {
        self.ix(
            cusp::instruction::SetLeg2Channel { channel }.data(),
            cusp::accounts::SetLeg2Channel { operator: *operator, config: self.config, provider: provider_pda(authority) },
        )
    }

    pub fn ix_upsert_offer(&self, authority: &Pubkey, root: [u8; 32], terms: OfferTerms) -> Instruction {
        self.ix(
            cusp::instruction::UpsertOffer { manifest_root: root, terms }.data(),
            cusp::accounts::UpsertOffer {
                authority: *authority,
                config: self.config,
                provider: provider_pda(authority),
                model: model_pda(&root),
                offer: offer_pda(authority, &root),
                system_program: system_program::ID,
            },
        )
    }

    pub fn ix_close_offer(&self, authority: &Pubkey, root: [u8; 32]) -> Instruction {
        self.ix(
            cusp::instruction::CloseOffer {}.data(),
            cusp::accounts::CloseOffer { authority: *authority, provider: provider_pda(authority), offer: offer_pda(authority, &root) },
        )
    }

    // Claims and developer vaults.

    fn claim_action(&self, signer: &Pubkey, root: &[u8; 32]) -> cusp::accounts::ClaimAction {
        cusp::accounts::ClaimAction { signer: *signer, config: self.config, model: model_pda(root) }
    }

    pub fn ix_attest_claim(&self, signer: &Pubkey, root: [u8; 32], payout: Pubkey, royalty_bps: u16) -> Instruction {
        self.ix(cusp::instruction::AttestModelClaim { payout, royalty_bps, evidence_hash: [6; 32] }.data(), self.claim_action(signer, &root))
    }

    pub fn ix_challenge_claim(&self, signer: &Pubkey, root: [u8; 32]) -> Instruction {
        self.ix(cusp::instruction::ChallengeModelClaim { evidence_hash: [7; 32] }.data(), self.claim_action(signer, &root))
    }

    pub fn ix_resolve_claim(&self, signer: &Pubkey, root: [u8; 32], uphold_claim: bool) -> Instruction {
        self.ix(cusp::instruction::ResolveModelClaim { uphold_claim }.data(), self.claim_action(signer, &root))
    }

    pub fn ix_finalize_claim(&self, signer: &Pubkey, root: [u8; 32]) -> Instruction {
        self.ix(cusp::instruction::FinalizeModelClaim {}.data(), self.claim_action(signer, &root))
    }

    pub fn ix_set_royalty(&self, signer: &Pubkey, root: [u8; 32], royalty_bps: u16) -> Instruction {
        self.ix(cusp::instruction::SetRoyalty { royalty_bps }.data(), self.claim_action(signer, &root))
    }

    fn vault_action(&self, signer: &Pubkey, root: &[u8; 32], destination: Pubkey) -> cusp::accounts::VaultAction {
        cusp::accounts::VaultAction {
            signer: *signer,
            config: self.config,
            model: model_pda(root),
            dev_vault: dev_vault_pda(root),
            vault: dev_vault_usdc(root),
            destination,
            pool: self.pool,
            usdc_mint: self.usdc,
            token_program: token_program(),
        }
    }

    pub fn ix_withdraw_royalty(&self, signer: &Pubkey, root: [u8; 32], destination: Pubkey, amount: u64) -> Instruction {
        self.ix(cusp::instruction::WithdrawRoyalty { amount }.data(), self.vault_action(signer, &root, destination))
    }

    pub fn ix_sweep(&self, signer: &Pubkey, root: [u8; 32]) -> Instruction {
        self.ix(cusp::instruction::SweepUnclaimed {}.data(), self.vault_action(signer, &root, self.pool_vault))
    }

    // Evidence.

    pub fn ix_anchor_epoch(&self, poster: &Pubkey, kind: AnchorKind, epoch: u64, root: [u8; 32], count: u32) -> Instruction {
        self.ix(
            cusp::instruction::AnchorEpoch { kind, epoch, root, leaves_hash: [2; 32], uri: "https://evidence.example/leaves.json".into(), count }.data(),
            cusp::accounts::AnchorEpoch { poster: *poster, config: self.config, anchor: anchor_pda(kind, epoch), system_program: system_program::ID },
        )
    }

    pub fn ix_post_score(&self, payer: &Pubkey, epoch: u64, leaf: ScoreLeaf, proof: Vec<[u8; 32]>) -> Instruction {
        self.ix(
            cusp::instruction::PostScore { epoch, leaf, proof }.data(),
            cusp::accounts::PostScore {
                payer: *payer,
                anchor: anchor_pda(AnchorKind::Score, epoch),
                stats: stats_pda(&leaf.provider, &leaf.manifest_root),
                system_program: system_program::ID,
            },
        )
    }

    // Developer money.

    pub fn ix_fund_dev_vaults(&self, operator: &Pubkey, source: &Pubkey, epoch: u64, total: u64, entries: Vec<FundEntry>) -> Instruction {
        let mut ix = self.ix(
            cusp::instruction::FundDevVaults { epoch, total, entries: entries.clone() }.data(),
            cusp::accounts::FundDevVaults {
                operator: *operator,
                config: self.config,
                anchor: anchor_pda(AnchorKind::Usage, epoch),
                source: *source,
                usdc_mint: self.usdc,
                token_program: token_program(),
            },
        );
        for e in &entries {
            ix.accounts.push(AccountMeta::new(dev_vault_pda(&e.manifest_root), false));
            ix.accounts.push(AccountMeta::new(dev_vault_usdc(&e.manifest_root), false));
        }
        ix
    }

    pub fn ix_distribute_pool(&self, operator: &Pubkey, epoch: u64, total: u64, entries: Vec<FundEntry>) -> Instruction {
        let mut ix = self.ix(
            cusp::instruction::DistributePool { epoch, total, entries: entries.clone() }.data(),
            cusp::accounts::DistributePool {
                operator: *operator,
                config: self.config,
                anchor: anchor_pda(AnchorKind::Usage, epoch),
                pool: self.pool,
                vault: self.pool_vault,
                usdc_mint: self.usdc,
                token_program: token_program(),
            },
        );
        for e in &entries {
            ix.accounts.push(AccountMeta::new_readonly(model_pda(&e.manifest_root), false));
            ix.accounts.push(AccountMeta::new(dev_vault_pda(&e.manifest_root), false));
            ix.accounts.push(AccountMeta::new(dev_vault_usdc(&e.manifest_root), false));
        }
        ix
    }

    /// The operator's USDC account holding `usdc` whole dollars (CUSP's settlement vault in these tests).
    pub fn operator_vault(&mut self, usdc: u64) -> Pubkey {
        let op = self.operator.pubkey();
        let a = self.create_ata(&op, &self.usdc.clone());
        self.mint_to(&a, usdc * USDC);
        a
    }

    /// Anchor a usage root for `epoch` over these (manifest, amount) leaves.
    pub fn anchor_usage(&mut self, epoch: u64, leaves: &[([u8; 32], u64)]) {
        let bytes: Vec<Vec<u8>> = leaves.iter().map(|(m, a)| cusp::merkle::usage_leaf(m, epoch, *a)).collect();
        let root = cusp::merkle::root(&bytes);
        let op = self.operator.insecure_clone();
        let ix = self.ix_anchor_epoch(&op.pubkey(), AnchorKind::Usage, epoch, root, leaves.len() as u32);
        self.exec(&op, ix).unwrap();
    }

    /// Unix day of the current clock, i.e. today's (not yet anchorable) epoch.
    pub fn today(&self) -> u64 {
        (self.now() / DAY) as u64
    }
}
