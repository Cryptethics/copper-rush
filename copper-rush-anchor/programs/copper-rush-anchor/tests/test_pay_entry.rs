// ============================================================================
// Tests for pay_entry — sole inbound path. Covers:
//   1. Positive split: 7 lamport movements + 4 vault_state counter updates.
//   2. expected_amount mismatch → PayWrongEntryFee.
//   3. Pause blocks pay_entry; unpause unblocks it.
//   4. Stale daily period → PayStalePeriod (via Clock sysvar manipulation).
// ============================================================================

mod common;

use anchor_lang::prelude::Clock;
use copper_rush_anchor::{
    DAILY_DURATION_SECONDS, POOL_DAILY, POOL_JACKPOT, POOL_MONTHLY, POOL_WEEKLY,
};
use solana_signer::Signer;

use common::{TestHarness, TEST_ENTRY_FEE};

// ----------------------------------------------------------------------------
// Test 1 — happy path: split is exact and counters update
// ----------------------------------------------------------------------------
#[test]
fn pay_entry_splits_and_updates_all_pools() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    // Player needs entry_fee + a bit of headroom for tx fees.
    let player = h.create_funded_player(1_000_000_000);

    // Capture pre-state for every fund destination.
    let pre_player   = h.get_balance(&player.pubkey());
    let pre_daily    = h.get_vault_balance(POOL_DAILY);
    let pre_weekly   = h.get_vault_balance(POOL_WEEKLY);
    let pre_monthly  = h.get_vault_balance(POOL_MONTHLY);
    let pre_jackpot  = h.get_vault_balance(POOL_JACKPOT);
    let pre_treasury = h.get_balance(&h.treasury);
    let pre_dev      = h.get_balance(&h.dev);
    let pre_burn     = h.get_balance(&h.burn);

    // -------- act --------
    let run_id = [7u8; 16];
    h.call_pay_entry(&player, run_id, TEST_ENTRY_FEE)
        .expect("pay_entry should succeed");

    // -------- assert: 7 lamport flows --------
    // For 10_000_000 lamports the splits are clean (no rounding remainder):
    //   daily 55% = 5_500_000
    //   weekly  0% =         0
    //   monthly 0% =         0
    //   jackpot 2% =   200_000
    //   treasury 33% = 3_300_000
    //   dev 5% =      500_000
    //   burn 5% =     500_000
    //   sum = 10_000_000 ✓
    assert_eq!(h.get_vault_balance(POOL_DAILY)   - pre_daily,    5_500_000, "daily share");
    assert_eq!(h.get_vault_balance(POOL_WEEKLY)  - pre_weekly,           0, "weekly share (zero in launch-simple)");
    assert_eq!(h.get_vault_balance(POOL_MONTHLY) - pre_monthly,          0, "monthly share (zero in launch-simple)");
    assert_eq!(h.get_vault_balance(POOL_JACKPOT) - pre_jackpot,    200_000, "jackpot share");
    assert_eq!(h.get_balance(&h.treasury)        - pre_treasury, 3_300_000, "treasury share");
    assert_eq!(h.get_balance(&h.dev)             - pre_dev,        500_000, "dev share");
    assert_eq!(h.get_balance(&h.burn)            - pre_burn,       500_000, "burn share");

    // -------- assert: 4 vault_state counters --------
    let expected_shares = [
        (POOL_DAILY,   5_500_000u64),
        (POOL_WEEKLY,          0u64),
        (POOL_MONTHLY,         0u64),
        (POOL_JACKPOT,   200_000u64),
    ];
    for (pool_kind, share) in expected_shares {
        let vs = h.get_vault_state(pool_kind);
        assert_eq!(vs.open_period_collected,    share, "open_collected pool={}",     pool_kind);
        assert_eq!(vs.total_collected_lifetime, share, "lifetime_in pool={}",        pool_kind);
        // These three MUST remain zero — pay_entry only touches the intake counters.
        assert_eq!(vs.awaiting_settlement_total, 0, "awaiting must stay 0 pool={}",  pool_kind);
        assert_eq!(vs.obligations_lamports,      0, "obligations must stay 0 pool={}", pool_kind);
        assert_eq!(vs.total_paid_lifetime,       0, "lifetime_paid must stay 0 pool={}", pool_kind);
    }

    // -------- assert: player paid at least entry_fee --------
    // Tx fee is on top; we don't assert on its exact value (LiteSVM may or may
    // not charge fees by default — varies by version), but the delta must
    // be at least entry_fee.
    let post_player = h.get_balance(&player.pubkey());
    assert!(
        pre_player - post_player >= TEST_ENTRY_FEE,
        "player should pay at least entry_fee; pre={}, post={}",
        pre_player, post_player,
    );
}

// ----------------------------------------------------------------------------
// Test 2 — wrong expected_amount → PayWrongEntryFee, no state mutation
// ----------------------------------------------------------------------------
#[test]
fn pay_entry_rejects_wrong_expected_amount() {
    let mut h = TestHarness::new();
    h.setup_initialized();
    let player = h.create_funded_player(1_000_000_000);

    let pre_daily = h.get_vault_balance(POOL_DAILY);

    // Act: send a wrong expected_amount.
    let bad_amount = TEST_ENTRY_FEE + 1;
    let err = h
        .call_pay_entry(&player, [0u8; 16], bad_amount)
        .expect_err("pay_entry should fail with wrong amount");

    // Assert: error contains the AnchorError code 6302 (PayWrongEntryFee).
    assert!(
        err.contains("6302") || err.contains("WrongEntryFee"),
        "expected PayWrongEntryFee (6302), got: {}",
        err
    );

    // Assert: no vault changed.
    assert_eq!(h.get_vault_balance(POOL_DAILY), pre_daily, "daily must not change on failed tx");
    let vs = h.get_vault_state(POOL_DAILY);
    assert_eq!(vs.open_period_collected,    0);
    assert_eq!(vs.total_collected_lifetime, 0);
}

// ----------------------------------------------------------------------------
// Test 3 — pause blocks; unpause unblocks
// ----------------------------------------------------------------------------
#[test]
fn pay_entry_blocks_when_paused_then_works_after_unpause() {
    let mut h = TestHarness::new();
    h.setup_initialized();
    let player = h.create_funded_player(1_000_000_000);

    // Capture pre-state — after init_pool, vault holds rent-exempt minimum, not 0.
    let pre_daily = h.get_vault_balance(POOL_DAILY);

    // Pause.
    h.call_set_paused(true).expect("set_paused(true) should succeed");
    assert!(h.get_config().paused, "config.paused must be true after set_paused(true)");

    // pay_entry must fail.
    let err = h
        .call_pay_entry(&player, [1u8; 16], TEST_ENTRY_FEE)
        .expect_err("pay_entry should fail while paused");
    assert!(
        err.contains("6300") || err.contains("Paused"),
        "expected PayPaused (6300), got: {}",
        err
    );
    assert_eq!(
        h.get_vault_balance(POOL_DAILY),
        pre_daily,
        "no daily inflow under pause"
    );

    // Unpause.
    h.call_set_paused(false).expect("set_paused(false) should succeed");
    assert!(!h.get_config().paused, "config.paused must be false after set_paused(false)");

    // pay_entry must now succeed.
    h.call_pay_entry(&player, [2u8; 16], TEST_ENTRY_FEE)
        .expect("pay_entry should succeed after unpause");
    assert_eq!(
        h.get_vault_balance(POOL_DAILY) - pre_daily,
        5_500_000,
        "daily share landed after unpause"
    );
}

// ----------------------------------------------------------------------------
// Test 4 — stale daily period → PayStalePeriod
// ----------------------------------------------------------------------------
//
// We advance the LiteSVM Clock sysvar past `epoch_zero + DAILY_DURATION_SECONDS`
// without sealing any pool. pay_entry's per-pool current_period_id check then
// rejects daily with PayStalePeriod (the constraint is `vault_state.open_period_id
// == compute_period_id(now, epoch_zero, duration)`).
//
// Jackpot is unaffected (period_duration_seconds == 0 → check skipped).
#[test]
fn pay_entry_rejects_stale_daily_period() {
    let mut h = TestHarness::new();
    h.setup_initialized();
    let player = h.create_funded_player(1_000_000_000);

    // Capture pre-state — vault holds rent-exempt minimum after init_pool.
    let pre_daily = h.get_vault_balance(POOL_DAILY);

    // Read epoch_zero from the daily VaultState — it equals the SVM Clock at init.
    let vs_daily   = h.get_vault_state(POOL_DAILY);
    let stale_unix = vs_daily.epoch_zero + DAILY_DURATION_SECONDS as i64 + 1;

    // Advance the Clock sysvar to a unix_timestamp past the daily boundary.
    let clock = Clock {
        slot:                  1,
        epoch_start_timestamp: vs_daily.epoch_zero,
        epoch:                 0,
        leader_schedule_epoch: 0,
        unix_timestamp:        stale_unix,
    };
    h.svm.set_sysvar(&clock);

    let err = h
        .call_pay_entry(&player, [3u8; 16], TEST_ENTRY_FEE)
        .expect_err("pay_entry should fail when daily period is stale");
    assert!(
        err.contains("6309") || err.contains("StalePeriod"),
        "expected PayStalePeriod (6309), got: {}",
        err
    );

    // Sanity: no state changed.
    assert_eq!(h.get_vault_balance(POOL_DAILY), pre_daily, "vault balance unchanged");
    assert_eq!(h.get_vault_state(POOL_DAILY).open_period_collected, 0);
}

// ----------------------------------------------------------------------------
// Test 5 — launch-simple: weekly/monthly receive zero across multiple runs
// ----------------------------------------------------------------------------
//
// SPLIT_BPS for launch-simple has weekly = 0 and monthly = 0. After any
// number of paid runs, the weekly and monthly vaults must hold exactly their
// initial (rent-exempt) balance, and their on-chain counters must remain 0.
// This guards against a future SPLIT_BPS edit that accidentally restores a
// non-zero weekly/monthly share without owning the consequences (settlement,
// claim flow, prize-pool UI tile).
#[test]
fn pay_entry_weekly_monthly_stay_zero_across_multiple_runs() {
    let mut h = TestHarness::new();
    h.setup_initialized();
    let player = h.create_funded_player(1_000_000_000);

    let pre_weekly  = h.get_vault_balance(POOL_WEEKLY);
    let pre_monthly = h.get_vault_balance(POOL_MONTHLY);

    // 3 paid runs back-to-back.
    for run_idx in 0u8..3 {
        h.call_pay_entry(&player, [run_idx; 16], TEST_ENTRY_FEE)
            .expect("pay_entry should succeed");
    }

    // Vaults must still hold exactly their initial (rent-exempt) balance.
    assert_eq!(
        h.get_vault_balance(POOL_WEEKLY), pre_weekly,
        "weekly vault must not receive any lamports with share=0",
    );
    assert_eq!(
        h.get_vault_balance(POOL_MONTHLY), pre_monthly,
        "monthly vault must not receive any lamports with share=0",
    );

    // On-chain counters must reflect zero accumulation.
    let vs_w = h.get_vault_state(POOL_WEEKLY);
    let vs_m = h.get_vault_state(POOL_MONTHLY);
    assert_eq!(vs_w.open_period_collected,    0, "weekly open_period_collected stays 0");
    assert_eq!(vs_w.total_collected_lifetime, 0, "weekly total_collected_lifetime stays 0");
    assert_eq!(vs_m.open_period_collected,    0, "monthly open_period_collected stays 0");
    assert_eq!(vs_m.total_collected_lifetime, 0, "monthly total_collected_lifetime stays 0");
}
