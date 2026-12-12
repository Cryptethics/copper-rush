// ============================================================================
// Test 1: init_config + init_pool × 4
// ============================================================================
// Verifies the bootstrap path of the program:
//   - init_config produces a Config with the expected fields and paused=false
//   - init_pool, called 4× (one per pool_kind), produces 4 VaultStates with
//     the correct durations and zero counters, plus 4 system-owned Vaults
//   - vault_bump in each VaultState matches the canonical PDA bump
//
// Does NOT yet exercise pay_entry / seal_period / post_settlement / claim.

mod common;

use anchor_lang::prelude::Pubkey;
use anchor_lang::AccountDeserialize;
use copper_rush_anchor::{
    Config, VaultState, DAILY_DURATION_SECONDS, MANUAL_ROTATION_SENTINEL,
    MONTHLY_DURATION_SECONDS, POOL_DAILY, POOL_JACKPOT, POOL_MONTHLY, POOL_WEEKLY, SEED_VAULT,
    WEEKLY_DURATION_SECONDS,
};
use solana_signer::Signer;

use common::TestHarness;

#[test]
fn init_config_and_init_pool_x4_succeed() {
    let mut h = TestHarness::new();
    h.install_program_data_fixture();

    // ------------------------------------------------------------------
    // 1. init_config
    // ------------------------------------------------------------------
    h.call_init_config().expect("init_config should succeed");

    let config_account = h
        .svm
        .get_account(&h.config_pda())
        .expect("Config account should exist after init_config");
    let config = Config::try_deserialize(&mut &config_account.data[..])
        .expect("Config should deserialize cleanly");

    assert_eq!(config.admin,           h.admin.pubkey(),     "admin mismatch");
    assert_eq!(config.treasury_pubkey, h.treasury,           "treasury mismatch");
    assert_eq!(config.dev_pubkey,      h.dev,                "dev mismatch");
    assert_eq!(config.burn_pubkey,     h.burn,               "burn mismatch");
    assert_eq!(config.entry_fee,       h.entry_fee,          "entry_fee mismatch");
    assert!(!config.paused,                                  "paused should default to false");
    assert_eq!(config.pending_admin,   Pubkey::default(),    "pending_admin should be zero");

    // ------------------------------------------------------------------
    // 2. init_pool × 4 (daily, weekly, monthly, jackpot)
    // ------------------------------------------------------------------
    for pool_kind in [POOL_DAILY, POOL_WEEKLY, POOL_MONTHLY, POOL_JACKPOT] {
        h.call_init_pool(pool_kind)
            .unwrap_or_else(|e| panic!("init_pool({}) failed: {}", pool_kind, e));
    }

    // ------------------------------------------------------------------
    // 3. Verify per-pool VaultState fields + Vault PDA properties
    // ------------------------------------------------------------------
    let cases: [(u8, u32); 4] = [
        (POOL_DAILY,   DAILY_DURATION_SECONDS),
        (POOL_WEEKLY,  WEEKLY_DURATION_SECONDS),
        (POOL_MONTHLY, MONTHLY_DURATION_SECONDS),
        (POOL_JACKPOT, MANUAL_ROTATION_SENTINEL),
    ];

    for (pool_kind, expected_duration) in cases {
        // VaultState
        let vs_account = h
            .svm
            .get_account(&h.vault_state_pda(pool_kind))
            .unwrap_or_else(|| panic!("VaultState({}) missing", pool_kind));
        let vs = VaultState::try_deserialize(&mut &vs_account.data[..])
            .unwrap_or_else(|e| panic!("VaultState({}) deserialize: {:?}", pool_kind, e));

        assert_eq!(vs.pool_kind,                 pool_kind,         "pool_kind for {}",       pool_kind);
        assert_eq!(vs.period_duration_seconds,   expected_duration, "duration for {}",        pool_kind);
        assert_eq!(vs.open_period_id,            0,                 "open_period_id for {}",  pool_kind);
        assert_eq!(vs.open_period_collected,     0,                 "open_collected for {}",  pool_kind);
        assert_eq!(vs.awaiting_settlement_total, 0,                 "awaiting for {}",        pool_kind);
        assert_eq!(vs.obligations_lamports,      0,                 "obligations for {}",     pool_kind);
        assert_eq!(vs.total_collected_lifetime,  0,                 "lifetime_in for {}",     pool_kind);
        assert_eq!(vs.total_paid_lifetime,       0,                 "lifetime_out for {}",    pool_kind);
        assert_eq!(vs.last_seal_at,              0,                 "last_seal for {}",       pool_kind);
        assert_eq!(vs.last_settlement_at,        0,                 "last_settlement for {}", pool_kind);

        // vault_bump must match the canonical bump
        let (_, expected_bump) = Pubkey::find_program_address(
            &[SEED_VAULT, &[pool_kind]],
            &h.program_id,
        );
        assert_eq!(vs.vault_bump, expected_bump, "vault_bump for {}", pool_kind);

        // Vault PDA: system-owned, 0 data, rent-funded
        let vault_account = h
            .svm
            .get_account(&h.vault_pda(pool_kind))
            .unwrap_or_else(|| panic!("Vault({}) missing", pool_kind));
        assert_eq!(
            vault_account.owner,
            anchor_lang::system_program::ID,
            "Vault({}) must be system-owned",
            pool_kind
        );
        assert_eq!(vault_account.data.len(), 0, "Vault({}) must have 0 data bytes", pool_kind);
        assert!(vault_account.lamports > 0,     "Vault({}) must hold rent-exempt SOL", pool_kind);
    }
}
