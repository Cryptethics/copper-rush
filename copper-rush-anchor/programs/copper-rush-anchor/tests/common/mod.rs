// ============================================================================
// Integration test harness for copper-rush-anchor.
// ============================================================================
// Provides:
//   - TestHarness: a litesvm + keypairs + program_id bundle.
//   - PDA derivation helpers (config, vault, vault_state, period, pending,
//     claim_marker, program_data).
//   - Instruction builders for init_config / init_pool that match the
//     Anchor-generated `instruction::*` and `accounts::*` modules.
//   - install_program_data_fixture: sets a fake ProgramData account owned
//     by BPF Loader Upgradeable so init_config's upgrade-authority gate
//     passes in litesvm (which doesn't actually deploy via the loader).
//
// Naming: every helper that BUILDS state is `*_pda` (pure derivation) or
// `install_*` (mutates svm). Every helper that SUBMITS a tx is `call_*`.

#![allow(dead_code)]
// Many helpers will be unused while we only have the first test file;
// silence the warning for now.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::bpf_loader_upgradeable;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{system_program, AccountDeserialize, InstructionData, ToAccountMetas};
use copper_rush_anchor::{
    ClaimMarker, Config, PendingSettlement, Period, VaultState, POOL_DAILY, POOL_JACKPOT,
    POOL_MONTHLY, POOL_WEEKLY, SEED_CLAIM, SEED_CONFIG, SEED_PENDING, SEED_PERIOD, SEED_VAULT,
    SEED_VS,
};
use litesvm::LiteSVM;
use solana_account::Account;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

// ----------------------------------------------------------------------------
// Constants for tests
// ----------------------------------------------------------------------------
pub const TEST_ENTRY_FEE: u64 = 10_000_000; // 0.01 SOL

// ----------------------------------------------------------------------------
// TestHarness
// ----------------------------------------------------------------------------
pub struct TestHarness {
    pub svm:               LiteSVM,
    pub program_id:        Pubkey,
    /// Used as `payer` for init_config; matches the program's upgrade authority
    /// fixture so the upgrade-authority gate passes.
    pub upgrade_authority: Keypair,
    /// Set as `config.admin` by init_config; used as the signer for all
    /// admin-gated instructions thereafter.
    pub admin:             Keypair,
    /// Operator wallets — just pubkeys, no funding needed.
    pub treasury:          Pubkey,
    pub dev:               Pubkey,
    pub burn:              Pubkey,
    pub entry_fee:         u64,
}

impl TestHarness {
    /// Create a fresh test harness:
    ///   - LiteSVM with the program loaded
    ///   - upgrade_authority + admin keypairs (each funded with 10 SOL)
    ///   - 3 distinct operator-wallet pubkeys
    pub fn new() -> Self {
        let mut svm = LiteSVM::new();

        let program_id = copper_rush_anchor::id();
        let bytes = include_bytes!("../../../../target/deploy/copper_rush_anchor.so");
        // The Result here returns a runtime error if the .so is malformed —
        // we expect it to load cleanly, so panic on Err with a useful message.
        svm.add_program(program_id, bytes)
            .expect("failed to load copper_rush_anchor.so into LiteSVM");

        let upgrade_authority = Keypair::new();
        let admin             = Keypair::new();
        svm.airdrop(&upgrade_authority.pubkey(), 10_000_000_000).unwrap();
        svm.airdrop(&admin.pubkey(),             10_000_000_000).unwrap();

        let treasury = Pubkey::new_unique();
        let dev      = Pubkey::new_unique();
        let burn     = Pubkey::new_unique();

        Self {
            svm,
            program_id,
            upgrade_authority,
            admin,
            treasury,
            dev,
            burn,
            entry_fee: TEST_ENTRY_FEE,
        }
    }

    // ------------------------------------------------------------------
    // PDA derivations
    // ------------------------------------------------------------------

    pub fn program_data_pda(&self) -> Pubkey {
        Pubkey::find_program_address(
            &[self.program_id.as_ref()],
            &bpf_loader_upgradeable::ID,
        )
        .0
    }

    pub fn config_pda(&self) -> Pubkey {
        Pubkey::find_program_address(&[SEED_CONFIG], &self.program_id).0
    }

    pub fn vault_state_pda(&self, pool_kind: u8) -> Pubkey {
        Pubkey::find_program_address(
            &[SEED_VS, &[pool_kind]],
            &self.program_id,
        )
        .0
    }

    pub fn vault_pda(&self, pool_kind: u8) -> Pubkey {
        Pubkey::find_program_address(
            &[SEED_VAULT, &[pool_kind]],
            &self.program_id,
        )
        .0
    }

    pub fn pending_settlement_pda(&self, pool_kind: u8, period_id: u64) -> Pubkey {
        Pubkey::find_program_address(
            &[SEED_PENDING, &[pool_kind], &period_id.to_le_bytes()],
            &self.program_id,
        )
        .0
    }

    pub fn period_pda(&self, pool_kind: u8, period_id: u64) -> Pubkey {
        Pubkey::find_program_address(
            &[SEED_PERIOD, &[pool_kind], &period_id.to_le_bytes()],
            &self.program_id,
        )
        .0
    }

    pub fn claim_marker_pda(&self, period: &Pubkey, leaf_index: u32) -> Pubkey {
        Pubkey::find_program_address(
            &[SEED_CLAIM, period.as_ref(), &leaf_index.to_le_bytes()],
            &self.program_id,
        )
        .0
    }

    // ------------------------------------------------------------------
    // Fixtures
    // ------------------------------------------------------------------

    /// Inject a ProgramData account at the canonical address, owned by
    /// BPF Loader Upgradeable, with `upgrade_authority_address` set to
    /// our test upgrade_authority. Required for `init_config` to pass its
    /// upgrade-authority gate. Litesvm's `add_program` only loads the
    /// program code, not this PDA, so we have to populate it ourselves.
    pub fn install_program_data_fixture(&mut self) {
        use anchor_lang::solana_program::bpf_loader_upgradeable::UpgradeableLoaderState;

        let pda = self.program_data_pda();
        let state = UpgradeableLoaderState::ProgramData {
            slot: 0,
            upgrade_authority_address: Some(self.upgrade_authority.pubkey()),
        };
        let data = bincode::serialize(&state).unwrap();

        let account = Account {
            lamports:    1_000_000_000,
            data,
            owner:       bpf_loader_upgradeable::ID,
            executable:  false,
            rent_epoch:  0,
        };
        self.svm.set_account(pda, account).unwrap();
    }

    // ------------------------------------------------------------------
    // Instruction calls
    // ------------------------------------------------------------------

    /// Call `init_config`. payer = upgrade_authority.
    pub fn call_init_config(&mut self) -> Result<(), String> {
        let ix_data = copper_rush_anchor::instruction::InitConfig {
            admin:           self.admin.pubkey(),
            treasury_pubkey: self.treasury,
            dev_pubkey:      self.dev,
            burn_pubkey:     self.burn,
            entry_fee:       self.entry_fee,
        }
        .data();

        let ix_accounts = copper_rush_anchor::accounts::InitConfig {
            payer:          self.upgrade_authority.pubkey(),
            program_data:   self.program_data_pda(),
            config:         self.config_pda(),
            system_program: system_program::ID,
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], &self.upgrade_authority.insecure_clone(), &[])
    }

    /// Call `init_pool` for one pool_kind. signer = admin.
    pub fn call_init_pool(&mut self, pool_kind: u8) -> Result<(), String> {
        let ix_data = copper_rush_anchor::instruction::InitPool { pool_kind }.data();

        let ix_accounts = copper_rush_anchor::accounts::InitPool {
            admin:          self.admin.pubkey(),
            config:         self.config_pda(),
            vault_state:    self.vault_state_pda(pool_kind),
            vault:          self.vault_pda(pool_kind),
            system_program: system_program::ID,
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], &self.admin.insecure_clone(), &[])
    }

    /// Convenience: ProgramData fixture + init_config + 4× init_pool.
    /// Pre-condition for any test that exercises pay_entry / seal / settle / claim.
    pub fn setup_initialized(&mut self) {
        self.install_program_data_fixture();
        self.call_init_config()
            .expect("setup_initialized: init_config failed");
        for pool_kind in [POOL_DAILY, POOL_WEEKLY, POOL_MONTHLY, POOL_JACKPOT] {
            self.call_init_pool(pool_kind)
                .unwrap_or_else(|e| panic!("setup_initialized: init_pool({}) failed: {}", pool_kind, e));
        }
    }

    /// Call `pay_entry` with a custom signer (the player paying the fee).
    pub fn call_pay_entry(
        &mut self,
        player:          &Keypair,
        run_id:          [u8; 16],
        expected_amount: u64,
    ) -> Result<(), String> {
        let ix_data = copper_rush_anchor::instruction::PayEntry {
            run_id,
            expected_amount,
        }
        .data();

        let ix_accounts = copper_rush_anchor::accounts::PayEntry {
            player:              player.pubkey(),
            config:              self.config_pda(),
            vault_state_daily:   self.vault_state_pda(POOL_DAILY),
            vault_state_weekly:  self.vault_state_pda(POOL_WEEKLY),
            vault_state_monthly: self.vault_state_pda(POOL_MONTHLY),
            vault_state_jackpot: self.vault_state_pda(POOL_JACKPOT),
            vault_daily:         self.vault_pda(POOL_DAILY),
            vault_weekly:        self.vault_pda(POOL_WEEKLY),
            vault_monthly:       self.vault_pda(POOL_MONTHLY),
            vault_jackpot:       self.vault_pda(POOL_JACKPOT),
            treasury_wallet:     self.treasury,
            dev_wallet:          self.dev,
            burn_wallet:         self.burn,
            system_program:      system_program::ID,
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], player, &[])
    }

    /// Call `claim` with the winner as signer.
    pub fn call_claim(
        &mut self,
        winner:     &Keypair,
        pool_kind:  u8,
        period_id:  u64,
        leaf_index: u32,
        amount:     u64,
        proof:      Vec<[u8; 32]>,
    ) -> Result<(), String> {
        let period_pda = self.period_pda(pool_kind, period_id);

        let ix_data = copper_rush_anchor::instruction::Claim {
            pool_kind,
            period_id,
            leaf_index,
            amount,
            proof,
        }
        .data();

        let ix_accounts = copper_rush_anchor::accounts::Claim {
            winner:         winner.pubkey(),
            period:         period_pda,
            claim_marker:   self.claim_marker_pda(&period_pda, leaf_index),
            vault_state:    self.vault_state_pda(pool_kind),
            vault:          self.vault_pda(pool_kind),
            system_program: system_program::ID,
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], winner, &[])
    }

    /// Call `seal_period` with a custom signer (permissionless).
    pub fn call_seal_period(
        &mut self,
        caller:                  &Keypair,
        pool_kind:               u8,
        expected_open_period_id: u64,
    ) -> Result<(), String> {
        let ix_data = copper_rush_anchor::instruction::SealPeriod {
            pool_kind,
            expected_open_period_id,
        }
        .data();

        let ix_accounts = copper_rush_anchor::accounts::SealPeriod {
            caller:             caller.pubkey(),
            vault_state:        self.vault_state_pda(pool_kind),
            pending_settlement: self.pending_settlement_pda(pool_kind, expected_open_period_id),
            system_program:     system_program::ID,
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], caller, &[])
    }

    /// Call `post_settlement`. signer = admin. `rent_payer` is passed
    /// explicitly so tests can exercise the RentPayerMismatch path.
    pub fn call_post_settlement(
        &mut self,
        pool_kind:    u8,
        period_id:    u64,
        merkle_root:  [u8; 32],
        total_payout: u64,
        num_winners:  u32,
        rent_payer:   Pubkey,
    ) -> Result<(), String> {
        let ix_data = copper_rush_anchor::instruction::PostSettlement {
            pool_kind,
            period_id,
            merkle_root,
            total_payout,
            num_winners,
        }
        .data();

        let ix_accounts = copper_rush_anchor::accounts::PostSettlement {
            admin:              self.admin.pubkey(),
            config:             self.config_pda(),
            vault_state:        self.vault_state_pda(pool_kind),
            pending_settlement: self.pending_settlement_pda(pool_kind, period_id),
            period:             self.period_pda(pool_kind, period_id),
            rent_payer,
            system_program:     system_program::ID,
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], &self.admin.insecure_clone(), &[])
    }

    /// Call `set_paused`. signer = admin.
    pub fn call_set_paused(&mut self, paused: bool) -> Result<(), String> {
        let ix_data = copper_rush_anchor::instruction::SetPaused { paused }.data();

        let ix_accounts = copper_rush_anchor::accounts::SetPaused {
            admin:  self.admin.pubkey(),
            config: self.config_pda(),
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], &self.admin.insecure_clone(), &[])
    }

    /// Call set_paused with an arbitrary signer. Used for the non-admin
    /// gate test; spec-correct callers should use call_set_paused (which
    /// pre-fills the admin signer).
    pub fn call_set_paused_as(
        &mut self,
        caller: &Keypair,
        paused: bool,
    ) -> Result<(), String> {
        let ix_data = copper_rush_anchor::instruction::SetPaused { paused }.data();

        let ix_accounts = copper_rush_anchor::accounts::SetPaused {
            admin:  caller.pubkey(),
            config: self.config_pda(),
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], caller, &[])
    }

    /// Call update_treasury_addrs. caller explicit to enable non-admin tests.
    pub fn call_update_treasury_addrs(
        &mut self,
        caller:       &Keypair,
        new_treasury: Pubkey,
        new_dev:      Pubkey,
        new_burn:     Pubkey,
    ) -> Result<(), String> {
        let ix_data = copper_rush_anchor::instruction::UpdateTreasuryAddrs {
            new_treasury,
            new_dev,
            new_burn,
        }
        .data();

        let ix_accounts = copper_rush_anchor::accounts::UpdateTreasuryAddrs {
            admin:  caller.pubkey(),
            config: self.config_pda(),
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], caller, &[])
    }

    /// Call propose_admin. caller explicit so tests can hit AdminNotAdmin.
    pub fn call_propose_admin(
        &mut self,
        caller:    &Keypair,
        new_admin: Pubkey,
    ) -> Result<(), String> {
        let ix_data = copper_rush_anchor::instruction::ProposeAdmin { new_admin }.data();

        let ix_accounts = copper_rush_anchor::accounts::ProposeAdmin {
            admin:  caller.pubkey(),
            config: self.config_pda(),
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], caller, &[])
    }

    /// Call accept_admin. signer = the proposed new admin (whose pubkey
    /// must equal config.pending_admin).
    pub fn call_accept_admin(
        &mut self,
        new_admin: &Keypair,
    ) -> Result<(), String> {
        let ix_data = copper_rush_anchor::instruction::AcceptAdmin {}.data();

        let ix_accounts = copper_rush_anchor::accounts::AcceptAdmin {
            new_admin: new_admin.pubkey(),
            config:    self.config_pda(),
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], new_admin, &[])
    }

    /// Call advance_jackpot_round. caller is passed explicitly so tests
    /// can exercise the JackpotNotAdmin path; spec-correct callers pass the
    /// admin keypair.
    pub fn call_advance_jackpot_round(
        &mut self,
        caller:            &Keypair,
        expected_round_id: u64,
    ) -> Result<(), String> {
        let ix_data = copper_rush_anchor::instruction::AdvanceJackpotRound {
            expected_round_id,
        }
        .data();

        let ix_accounts = copper_rush_anchor::accounts::AdvanceJackpotRound {
            admin:              caller.pubkey(),
            config:             self.config_pda(),
            vault_state:        self.vault_state_pda(POOL_JACKPOT),
            pending_settlement: self.pending_settlement_pda(POOL_JACKPOT, expected_round_id),
            system_program:     system_program::ID,
        }
        .to_account_metas(None);

        let ix = Instruction {
            program_id: self.program_id,
            accounts:   ix_accounts,
            data:       ix_data,
        };

        self.send_signed(&[ix], caller, &[])
    }

    /// Create + airdrop a fresh keypair. Convenient for spawning test players.
    pub fn create_funded_player(&mut self, lamports: u64) -> Keypair {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), lamports).unwrap();
        kp
    }

    // ------------------------------------------------------------------
    // Read helpers
    // ------------------------------------------------------------------

    pub fn get_config(&self) -> Config {
        let acc = self
            .svm
            .get_account(&self.config_pda())
            .expect("Config account missing");
        Config::try_deserialize(&mut &acc.data[..]).expect("Config deserialize")
    }

    pub fn get_vault_state(&self, pool_kind: u8) -> VaultState {
        let acc = self
            .svm
            .get_account(&self.vault_state_pda(pool_kind))
            .unwrap_or_else(|| panic!("VaultState({}) missing", pool_kind));
        VaultState::try_deserialize(&mut &acc.data[..])
            .unwrap_or_else(|e| panic!("VaultState({}) deserialize: {:?}", pool_kind, e))
    }

    pub fn get_vault_balance(&self, pool_kind: u8) -> u64 {
        self.svm
            .get_account(&self.vault_pda(pool_kind))
            .map(|a| a.lamports)
            .unwrap_or(0)
    }

    pub fn get_balance(&self, pubkey: &Pubkey) -> u64 {
        self.svm
            .get_account(pubkey)
            .map(|a| a.lamports)
            .unwrap_or(0)
    }

    /// True iff a PendingSettlement PDA at (pool_kind, period_id) is allocated.
    /// We require both lamports > 0 AND non-empty data — litesvm may return a
    /// zero-default Account for some addresses, so we check both.
    pub fn pending_exists(&self, pool_kind: u8, period_id: u64) -> bool {
        self.svm
            .get_account(&self.pending_settlement_pda(pool_kind, period_id))
            .map(|a| a.lamports > 0 && !a.data.is_empty())
            .unwrap_or(false)
    }

    pub fn get_pending_settlement(&self, pool_kind: u8, period_id: u64) -> PendingSettlement {
        let acc = self
            .svm
            .get_account(&self.pending_settlement_pda(pool_kind, period_id))
            .unwrap_or_else(|| panic!("PendingSettlement({}, {}) missing", pool_kind, period_id));
        PendingSettlement::try_deserialize(&mut &acc.data[..])
            .unwrap_or_else(|e| panic!("PendingSettlement deserialize: {:?}", e))
    }

    /// True iff a Period PDA at (pool_kind, period_id) is allocated.
    pub fn period_exists(&self, pool_kind: u8, period_id: u64) -> bool {
        self.svm
            .get_account(&self.period_pda(pool_kind, period_id))
            .map(|a| a.lamports > 0 && !a.data.is_empty())
            .unwrap_or(false)
    }

    pub fn get_period(&self, pool_kind: u8, period_id: u64) -> Period {
        let acc = self
            .svm
            .get_account(&self.period_pda(pool_kind, period_id))
            .unwrap_or_else(|| panic!("Period({}, {}) missing", pool_kind, period_id));
        Period::try_deserialize(&mut &acc.data[..])
            .unwrap_or_else(|e| panic!("Period deserialize: {:?}", e))
    }

    /// True iff a ClaimMarker PDA at (period, leaf_index) is allocated.
    pub fn claim_marker_exists(&self, period: &Pubkey, leaf_index: u32) -> bool {
        self.svm
            .get_account(&self.claim_marker_pda(period, leaf_index))
            .map(|a| a.lamports > 0 && !a.data.is_empty())
            .unwrap_or(false)
    }

    pub fn get_claim_marker(&self, period: &Pubkey, leaf_index: u32) -> ClaimMarker {
        let acc = self
            .svm
            .get_account(&self.claim_marker_pda(period, leaf_index))
            .unwrap_or_else(|| panic!("ClaimMarker({:?}, {}) missing", period, leaf_index));
        ClaimMarker::try_deserialize(&mut &acc.data[..])
            .unwrap_or_else(|e| panic!("ClaimMarker deserialize: {:?}", e))
    }

    // ------------------------------------------------------------------
    // Tx plumbing
    // ------------------------------------------------------------------

    /// Build, sign, and submit a tx with `payer` as the fee payer.
    /// Extra signers (e.g. for new account inits) are passed in `extra`.
    pub fn send_signed(
        &mut self,
        ixs:   &[Instruction],
        payer: &Keypair,
        extra: &[&Keypair],
    ) -> Result<(), String> {
        let blockhash = self.svm.latest_blockhash();
        let msg = Message::new_with_blockhash(ixs, Some(&payer.pubkey()), &blockhash);
        let mut signers: Vec<&Keypair> = vec![payer];
        signers.extend(extra);
        let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &signers)
            .map_err(|e| format!("tx build error: {:?}", e))?;
        self.svm
            .send_transaction(tx)
            .map_err(|e| format!("tx failed: {:?}", e))?;
        Ok(())
    }
}
