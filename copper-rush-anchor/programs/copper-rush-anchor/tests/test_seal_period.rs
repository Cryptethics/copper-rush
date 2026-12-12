// ============================================================================
// Tests for seal_period — closes an expired open period for an auto-rotating
// pool (daily/weekly/monthly). Covers both branches and the two negative gates.
//
// Scenarios:
//   1. Non-empty period → PendingSettlement created, vault_state advances,
//      awaiting_settlement_total grows.
//   2. Empty period → no PendingSettlement created, vault_state still advances.
//   3. Period not yet expired → SealNotExpired (6200).
//   4. Manual-rotation pool (jackpot) → SealManualRotationOnly (6207).
// ============================================================================

mod common;

use anchor_lang::prelude::Clock;
use copper_rush_anchor::{DAILY_DURATION_SECONDS, POOL_DAILY, POOL_JACKPOT, POOL_WEEKLY, WEEKLY_DURATION_SECONDS};
use solana_signer::Signer;

use common::{TestHarness, TEST_ENTRY_FEE};

/// Advance the LiteSVM Clock to `epoch_zero + DAILY_DURATION_SECONDS + 1`,
/// triggering exactly one period boundary for the daily pool.
fn warp_past_daily(h: &mut TestHarness) -> i64 {
    let vs = h.get_vault_state(POOL_DAILY);
    let new_unix = vs.epoch_zero + DAILY_DURATION_SECONDS as i64 + 1;
    let clock = Clock {
        slot:                  1,
        epoch_start_timestamp: vs.epoch_zero,
        epoch:                 0,
        leader_schedule_epoch: 0,
        unix_timestamp:        new_unix,
    };
    h.svm.set_sysvar(&clock);
    new_unix
}

// ----------------------------------------------------------------------------
// Test 1 — non-empty seal: PendingSettlement created, accounting moves
// ----------------------------------------------------------------------------
#[test]
fn seal_period_non_empty_creates_pending_and_advances() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    // Generate one paid run so daily collects 55% of TEST_ENTRY_FEE = 5_500_000.
    let player = h.create_funded_player(1_000_000_000);
    h.call_pay_entry(&player, [9u8; 16], TEST_ENTRY_FEE)
        .expect("pay_entry should succeed");

    let daily_share = 5_500_000u64;
    assert_eq!(
        h.get_vault_state(POOL_DAILY).open_period_collected,
        daily_share,
        "pre-condition: daily open_period_collected should equal share"
    );

    // Warp past the daily boundary.
    warp_past_daily(&mut h);

    // Use a non-admin signer to assert permissionlessness explicitly.
    let seal_caller = h.create_funded_player(1_000_000_000);
    let pre_caller_balance = h.get_balance(&seal_caller.pubkey());

    // -------- act --------
    h.call_seal_period(&seal_caller, POOL_DAILY, 0)
        .expect("seal_period should succeed for non-empty period");

    // -------- assert: PendingSettlement exists with correct fields --------
    assert!(
        h.pending_exists(POOL_DAILY, 0),
        "PendingSettlement(daily, 0) must exist after seal"
    );

    let pending = h.get_pending_settlement(POOL_DAILY, 0);
    assert_eq!(pending.pool_kind,       POOL_DAILY);
    assert_eq!(pending.period_id,       0);
    assert_eq!(pending.total_collected, daily_share);
    assert_eq!(pending.rent_payer,      seal_caller.pubkey());

    // -------- assert: vault_state advanced --------
    let vs = h.get_vault_state(POOL_DAILY);
    assert_eq!(vs.open_period_id,            1, "open_period_id advances to 1");
    assert_eq!(vs.open_period_collected,     0, "open_period_collected zeroed");
    assert_eq!(vs.awaiting_settlement_total, daily_share, "awaiting += daily_share");
    assert_eq!(vs.obligations_lamports,      0, "obligations stays 0 (post is settle's job)");

    // -------- assert: caller paid for the PendingSettlement rent --------
    assert!(
        pre_caller_balance > h.get_balance(&seal_caller.pubkey()),
        "caller balance should drop (rent + tx fee)"
    );
}

// ----------------------------------------------------------------------------
// Test 2 — empty period seal: no PendingSettlement, but vault_state advances
// ----------------------------------------------------------------------------
#[test]
fn seal_period_empty_does_not_create_pending() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    // No pay_entry — daily.open_period_collected stays 0.
    assert_eq!(h.get_vault_state(POOL_DAILY).open_period_collected, 0);

    warp_past_daily(&mut h);

    let seal_caller = h.create_funded_player(1_000_000_000);

    // -------- act --------
    h.call_seal_period(&seal_caller, POOL_DAILY, 0)
        .expect("seal_period should succeed for empty period");

    // -------- assert: NO PendingSettlement created --------
    assert!(
        !h.pending_exists(POOL_DAILY, 0),
        "branch B must NOT create a PendingSettlement"
    );

    // -------- assert: vault_state still advanced --------
    let vs = h.get_vault_state(POOL_DAILY);
    assert_eq!(vs.open_period_id,            1, "open_period_id advances even on empty seal");
    assert_eq!(vs.open_period_collected,     0, "open_period_collected stays 0");
    assert_eq!(vs.awaiting_settlement_total, 0, "awaiting unchanged on empty seal");
    assert_eq!(vs.obligations_lamports,      0);
}

// ----------------------------------------------------------------------------
// Test 3 — seal before expiry: SealNotExpired (6200)
// ----------------------------------------------------------------------------
#[test]
fn seal_period_before_expiry_rejected() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    // No clock advance — daily's current_period_id is still 0, so
    // open_period_id (=0) is NOT strictly < current_period_id (=0).
    let caller = h.create_funded_player(1_000_000_000);
    let err = h
        .call_seal_period(&caller, POOL_DAILY, 0)
        .expect_err("seal_period should fail before expiry");

    assert!(
        err.contains("6200") || err.contains("NotExpired"),
        "expected SealNotExpired (6200), got: {}",
        err
    );

    // No state mutation.
    let vs = h.get_vault_state(POOL_DAILY);
    assert_eq!(vs.open_period_id,        0);
    assert_eq!(vs.open_period_collected, 0);
    assert!(!h.pending_exists(POOL_DAILY, 0));
}

// ----------------------------------------------------------------------------
// Test 4 — seal on jackpot pool: SealManualRotationOnly (6207)
// ----------------------------------------------------------------------------
#[test]
fn seal_period_rejects_jackpot_pool() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    // Even after warping, jackpot's period_duration_seconds == 0 should
    // make seal_period reject it before the expiration check ever runs.
    warp_past_daily(&mut h);

    let caller = h.create_funded_player(1_000_000_000);
    let err = h
        .call_seal_period(&caller, POOL_JACKPOT, 0)
        .expect_err("seal_period should reject jackpot");

    assert!(
        err.contains("6207") || err.contains("ManualRotationOnly"),
        "expected SealManualRotationOnly (6207), got: {}",
        err
    );

    // Jackpot vault_state untouched.
    let vs = h.get_vault_state(POOL_JACKPOT);
    assert_eq!(vs.open_period_id,        0);
    assert_eq!(vs.open_period_collected, 0);
    assert!(!h.pending_exists(POOL_JACKPOT, 0));
}

/// Advance the LiteSVM Clock to epoch_zero + WEEKLY_DURATION_SECONDS + 1,
/// triggering exactly one period boundary for the weekly pool.
fn warp_past_weekly(h: &mut TestHarness) -> i64 {
    let vs = h.get_vault_state(POOL_WEEKLY);
    let new_unix = vs.epoch_zero + WEEKLY_DURATION_SECONDS as i64 + 1;
    let clock = Clock {
        slot:                  1,
        epoch_start_timestamp: vs.epoch_zero,
        epoch:                 0,
        leader_schedule_epoch: 0,
        unix_timestamp:        new_unix,
    };
    h.svm.set_sysvar(&clock);
    new_unix
}

// ----------------------------------------------------------------------------
// Test 5 — launch-simple: weekly seal always takes Branch B (collected=0)
// ----------------------------------------------------------------------------
//
// SPLIT_BPS[POOL_WEEKLY] = 0 in launch-simple, so weekly.open_period_collected
// stays 0 forever — including after paid runs. When the weekly boundary
// expires, seal_period must take Branch B: no PendingSettlement, no rent
// paid, only open_period_id advances. This is the auto-seal path the
// frontend triggers (via 6309 recovery) to keep pay_entry unblocked.
#[test]
fn seal_weekly_with_zero_collected_takes_branch_b() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    // One paid run — proves weekly does NOT collect from pay_entry even when
    // the intake path is exercised.
    let player = h.create_funded_player(1_000_000_000);
    h.call_pay_entry(&player, [9u8; 16], TEST_ENTRY_FEE)
        .expect("pay_entry should succeed");

    // Pre-condition: weekly received zero.
    let vs_before = h.get_vault_state(POOL_WEEKLY);
    assert_eq!(vs_before.open_period_collected,    0, "weekly stays empty after pay_entry");
    assert_eq!(vs_before.total_collected_lifetime, 0, "weekly lifetime stays 0 after pay_entry");

    // Warp past the weekly boundary.
    warp_past_weekly(&mut h);

    // Any signer can permissionlessly seal weekly.
    let seal_caller = h.create_funded_player(1_000_000_000);
    let pre_caller_balance = h.get_balance(&seal_caller.pubkey());

    // -------- act --------
    h.call_seal_period(&seal_caller, POOL_WEEKLY, 0)
        .expect("seal_period should succeed on empty weekly (Branch B)");

    // -------- assert: NO PendingSettlement created --------
    assert!(
        !h.pending_exists(POOL_WEEKLY, 0),
        "Branch B: PendingSettlement(weekly, 0) must NOT exist after seal of empty period",
    );

    // -------- assert: vault_state advanced cleanly --------
    let vs_after = h.get_vault_state(POOL_WEEKLY);
    assert_eq!(vs_after.open_period_id,            1, "open_period_id advances to current");
    assert_eq!(vs_after.open_period_collected,     0, "open_period_collected stays 0");
    assert_eq!(vs_after.awaiting_settlement_total, 0, "Branch B does NOT bump awaiting");
    assert_eq!(vs_after.obligations_lamports,      0, "Branch B does NOT touch obligations");

    // -------- assert: caller paid only tx fees, no rent (Branch B is rent-free) --------
    let post_caller_balance = h.get_balance(&seal_caller.pubkey());
    let cost = pre_caller_balance.saturating_sub(post_caller_balance);
    assert!(
        cost < 100_000, // generous upper bound for tx fee; rent would be ~900_000 lamports
        "Branch B should be rent-free (cost = {} lamports)",
        cost,
    );
}
