// ============================================================================
// Tests for post_settlement — admin-only. Creates Period from PendingSettlement,
// publishes Merkle root, refunds pending's rent to its original rent_payer.
//
// Scenarios:
//   1. Success path: full setup → seal → post. Verify all Period fields,
//      PendingSettlement closure, rent refund, accounting move.
//   2. total_payout mismatch → SettlePayoutMismatch (6108). No state change.
//   3. Double settlement: second post on same (pool, period) fails;
//      the first post's state stays intact.
//   4. Wrong rent_payer → SettleRentPayerMismatch (6103). No state change.
// ============================================================================

mod common;

use anchor_lang::prelude::Clock;
use anchor_lang::prelude::Pubkey;
use copper_rush_anchor::{DAILY_DURATION_SECONDS, POOL_DAILY};
use solana_keypair::Keypair;
use solana_signer::Signer;

use common::{TestHarness, TEST_ENTRY_FEE};

const DAILY_SHARE: u64 = 5_500_000; // 55% of TEST_ENTRY_FEE = 10_000_000

/// Advance Clock past the daily boundary (exactly 1 period).
fn warp_past_daily(h: &mut TestHarness) {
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
}

/// Reusable bootstrap: init + pay + warp + seal. Returns the seal_caller
/// keypair (= the recorded `pending.rent_payer`).
fn setup_with_pending_settlement(h: &mut TestHarness) -> Keypair {
    h.setup_initialized();

    let player = h.create_funded_player(1_000_000_000);
    h.call_pay_entry(&player, [9u8; 16], TEST_ENTRY_FEE)
        .expect("pay_entry should succeed");

    warp_past_daily(h);

    let seal_caller = h.create_funded_player(1_000_000_000);
    h.call_seal_period(&seal_caller, POOL_DAILY, 0)
        .expect("seal_period should succeed");

    // Sanity: PendingSettlement exists and is correctly populated.
    assert!(h.pending_exists(POOL_DAILY, 0));
    let pending = h.get_pending_settlement(POOL_DAILY, 0);
    assert_eq!(pending.total_collected, DAILY_SHARE);
    assert_eq!(pending.rent_payer,      seal_caller.pubkey());

    seal_caller
}

// ----------------------------------------------------------------------------
// Test 1 — happy path
// ----------------------------------------------------------------------------
#[test]
fn post_settlement_creates_period_and_refunds_rent() {
    let mut h = TestHarness::new();
    let seal_caller = setup_with_pending_settlement(&mut h);

    // Capture pre-state for assertions.
    let pre_caller_balance = h.get_balance(&seal_caller.pubkey());

    let merkle_root: [u8; 32] = [1u8; 32];

    // -------- act --------
    h.call_post_settlement(
        POOL_DAILY,
        0,
        merkle_root,
        DAILY_SHARE,
        1,
        seal_caller.pubkey(),
    )
    .expect("post_settlement should succeed");

    // -------- assert: Period exists with all expected fields --------
    assert!(h.period_exists(POOL_DAILY, 0), "Period(daily, 0) must exist");
    let period = h.get_period(POOL_DAILY, 0);
    assert_eq!(period.pool_kind,      POOL_DAILY);
    assert_eq!(period.period_id,      0);
    assert_eq!(period.merkle_root,    merkle_root);
    assert_eq!(period.total_payout,   DAILY_SHARE);
    assert_eq!(period.claimed_so_far, 0);
    assert_eq!(period.num_winners,    1);
    assert_eq!(period.num_claimed,    0);
    assert!(period.is_finalized,      "is_finalized must be true");

    // -------- assert: PendingSettlement closed --------
    assert!(
        !h.pending_exists(POOL_DAILY, 0),
        "PendingSettlement must be closed after post_settlement"
    );

    // -------- assert: rent_payer received the rent back --------
    let post_caller_balance = h.get_balance(&seal_caller.pubkey());
    assert!(
        post_caller_balance > pre_caller_balance,
        "seal_caller (rent_payer) should receive pending rent back; pre={}, post={}",
        pre_caller_balance, post_caller_balance,
    );

    // -------- assert: vault_state moved awaiting → obligations --------
    let vs = h.get_vault_state(POOL_DAILY);
    assert_eq!(vs.awaiting_settlement_total, 0,           "awaiting drains to 0");
    assert_eq!(vs.obligations_lamports,      DAILY_SHARE, "obligations += total_payout");
    assert_eq!(vs.open_period_collected,     0,           "open_collected unchanged");
    assert_eq!(vs.total_paid_lifetime,       0,           "lifetime_paid still 0 (claim's job)");
}

// ----------------------------------------------------------------------------
// Test 2 — total_payout mismatch → 6108
// ----------------------------------------------------------------------------
#[test]
fn post_settlement_rejects_payout_mismatch() {
    let mut h = TestHarness::new();
    let seal_caller = setup_with_pending_settlement(&mut h);

    let pre_vs = h.get_vault_state(POOL_DAILY);
    let pre_pending_balance = h.get_balance(&h.pending_settlement_pda(POOL_DAILY, 0));

    // -------- act: wrong total_payout --------
    let wrong_payout = DAILY_SHARE + 1;
    let err = h
        .call_post_settlement(
            POOL_DAILY,
            0,
            [1u8; 32],
            wrong_payout,
            1,
            seal_caller.pubkey(),
        )
        .expect_err("post_settlement should fail with total_payout mismatch");

    assert!(
        err.contains("6108") || err.contains("PayoutMismatch"),
        "expected SettlePayoutMismatch (6108), got: {}",
        err
    );

    // -------- assert: nothing changed --------
    assert!(!h.period_exists(POOL_DAILY, 0), "Period must NOT be created");
    assert!(h.pending_exists(POOL_DAILY, 0), "PendingSettlement must still exist");

    let post_vs = h.get_vault_state(POOL_DAILY);
    assert_eq!(post_vs.awaiting_settlement_total, pre_vs.awaiting_settlement_total);
    assert_eq!(post_vs.obligations_lamports,      pre_vs.obligations_lamports);
    assert_eq!(
        h.get_balance(&h.pending_settlement_pda(POOL_DAILY, 0)),
        pre_pending_balance,
        "pending account lamports unchanged on failed tx"
    );
}

// ----------------------------------------------------------------------------
// Test 3 — double settlement: second post fails, first stays intact
// ----------------------------------------------------------------------------
#[test]
fn post_settlement_double_post_rejected() {
    let mut h = TestHarness::new();
    let seal_caller = setup_with_pending_settlement(&mut h);

    let merkle_root: [u8; 32] = [1u8; 32];

    // First post — succeeds.
    h.call_post_settlement(POOL_DAILY, 0, merkle_root, DAILY_SHARE, 1, seal_caller.pubkey())
        .expect("first post_settlement should succeed");
    assert!(h.period_exists(POOL_DAILY, 0));
    let pre_obligations = h.get_vault_state(POOL_DAILY).obligations_lamports;
    assert_eq!(pre_obligations, DAILY_SHARE);

    // Second post on same (pool, period) — must fail. PendingSettlement was
    // closed by the first post, so Anchor's Account<PendingSettlement>
    // constraint can't deserialize it. Period(daily, 0) also already exists.
    let err = h
        .call_post_settlement(
            POOL_DAILY,
            0,
            merkle_root,
            DAILY_SHARE,
            1,
            seal_caller.pubkey(),
        )
        .expect_err("second post_settlement should fail");

    // We don't pin the exact error code (Anchor surfaces this as a generic
    // account-init-or-deserialize failure) — just confirm it's not silent success.
    assert!(!err.is_empty(), "should have a non-empty error: {}", err);

    // -------- assert: first post's state intact --------
    let period = h.get_period(POOL_DAILY, 0);
    assert_eq!(period.merkle_root,  merkle_root);
    assert_eq!(period.total_payout, DAILY_SHARE);
    assert_eq!(period.num_winners,  1);

    let vs = h.get_vault_state(POOL_DAILY);
    assert_eq!(
        vs.obligations_lamports, pre_obligations,
        "obligations must NOT be doubled"
    );
}

// ----------------------------------------------------------------------------
// Test 4 — wrong rent_payer → 6103
// ----------------------------------------------------------------------------
#[test]
fn post_settlement_rejects_wrong_rent_payer() {
    let mut h = TestHarness::new();
    let _seal_caller = setup_with_pending_settlement(&mut h);

    // Pass a random non-matching pubkey as rent_payer.
    let bogus_rent_payer = Pubkey::new_unique();

    let err = h
        .call_post_settlement(
            POOL_DAILY,
            0,
            [1u8; 32],
            DAILY_SHARE,
            1,
            bogus_rent_payer,
        )
        .expect_err("post_settlement should fail with wrong rent_payer");

    assert!(
        err.contains("6103") || err.contains("RentPayerMismatch"),
        "expected SettleRentPayerMismatch (6103), got: {}",
        err
    );

    // -------- assert: nothing changed --------
    assert!(!h.period_exists(POOL_DAILY, 0));
    assert!(h.pending_exists(POOL_DAILY, 0));
    let vs = h.get_vault_state(POOL_DAILY);
    assert_eq!(vs.awaiting_settlement_total, DAILY_SHARE);
    assert_eq!(vs.obligations_lamports,      0);
}
