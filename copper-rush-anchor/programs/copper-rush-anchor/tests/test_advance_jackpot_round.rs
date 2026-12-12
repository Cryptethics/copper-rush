// ============================================================================
// Tests for advance_jackpot_round - admin-only manual-rotation analog of
// seal_period for the jackpot pool. Unlike seal_period, this instruction:
//   - is admin-gated (not permissionless),
//   - has NO time-based expiration (round duration = 0 sentinel),
//   - REJECTS empty rounds (no Branch B equivalent),
//   - hardcodes POOL_JACKPOT in seeds (cannot run on other pools).
//
// Scenarios:
//   1. Non-empty round -> PendingSettlement(jackpot, 0) created, vault_state
//      advances open_period_id 0 -> 1, awaiting += jackpot share.
//   2. Empty round (collected == 0) -> JackpotEmptyJackpotRound (6603).
//   3. Non-admin caller -> JackpotNotAdmin (6600).
//   4. Wrong expected_round_id -> JackpotExpectedRoundMismatch (6601).
// ============================================================================

mod common;

use copper_rush_anchor::POOL_JACKPOT;
use solana_signer::Signer;

use common::{TestHarness, TEST_ENTRY_FEE};

/// Jackpot share = SPLIT_BPS[POOL_JACKPOT] (200 bps) of TEST_ENTRY_FEE.
/// 200 / 10_000 * 10_000_000 = 200_000.
const JACKPOT_SHARE: u64 = 200_000;

// ----------------------------------------------------------------------------
// Test 1 - non-empty round: PendingSettlement created, accounting moves
// ----------------------------------------------------------------------------
#[test]
fn advance_jackpot_round_non_empty_creates_pending_and_advances() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    // One paid entry -> jackpot collects 5%.
    let player = h.create_funded_player(1_000_000_000);
    h.call_pay_entry(&player, [3u8; 16], TEST_ENTRY_FEE)
        .expect("pay_entry should succeed");

    assert_eq!(
        h.get_vault_state(POOL_JACKPOT).open_period_collected,
        JACKPOT_SHARE,
        "pre-condition: jackpot open_period_collected should equal share"
    );

    let admin_pk = h.admin.pubkey();
    let pre_admin_balance = h.get_balance(&admin_pk);
    let admin_clone = h.admin.insecure_clone();

    // -------- act --------
    h.call_advance_jackpot_round(&admin_clone, 0)
        .expect("advance_jackpot_round should succeed for non-empty round");

    // -------- assert: PendingSettlement exists with correct fields --------
    assert!(
        h.pending_exists(POOL_JACKPOT, 0),
        "PendingSettlement(jackpot, 0) must exist after advance"
    );

    let pending = h.get_pending_settlement(POOL_JACKPOT, 0);
    assert_eq!(pending.pool_kind,       POOL_JACKPOT);
    assert_eq!(pending.period_id,       0);
    assert_eq!(pending.total_collected, JACKPOT_SHARE);
    assert_eq!(pending.rent_payer,      admin_pk,
        "rent_payer must be admin (admin pays for advance_jackpot_round, not a permissionless caller)");

    // -------- assert: vault_state advanced --------
    let vs = h.get_vault_state(POOL_JACKPOT);
    assert_eq!(vs.open_period_id,            1, "open_period_id advances 0 -> 1");
    assert_eq!(vs.open_period_collected,     0, "open_period_collected zeroed");
    assert_eq!(vs.awaiting_settlement_total, JACKPOT_SHARE, "awaiting += jackpot share");
    assert_eq!(vs.obligations_lamports,      0, "obligations stays 0 (post is settle's job)");
    assert_eq!(vs.period_duration_seconds,   0, "jackpot stays manual-rotation");

    // -------- assert: admin paid for the PendingSettlement rent --------
    assert!(
        pre_admin_balance > h.get_balance(&admin_pk),
        "admin balance should drop (rent + tx fee)"
    );
}

// ----------------------------------------------------------------------------
// Test 2 - empty round rejected (6603 JackpotEmptyJackpotRound)
// ----------------------------------------------------------------------------
#[test]
fn advance_jackpot_round_rejects_empty_round() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    // No pay_entry -> jackpot.open_period_collected stays 0.
    assert_eq!(h.get_vault_state(POOL_JACKPOT).open_period_collected, 0);

    let admin_clone = h.admin.insecure_clone();
    let err = h
        .call_advance_jackpot_round(&admin_clone, 0)
        .expect_err("advance_jackpot_round must reject empty round");

    assert!(
        err.contains("6603") || err.contains("EmptyJackpotRound"),
        "expected JackpotEmptyJackpotRound (6603), got: {}",
        err
    );

    // -------- assert: state unchanged, no PendingSettlement --------
    let vs = h.get_vault_state(POOL_JACKPOT);
    assert_eq!(vs.open_period_id,            0);
    assert_eq!(vs.open_period_collected,     0);
    assert_eq!(vs.awaiting_settlement_total, 0);
    assert!(!h.pending_exists(POOL_JACKPOT, 0));
}

// ----------------------------------------------------------------------------
// Test 3 - non-admin caller rejected (6600 JackpotNotAdmin)
// ----------------------------------------------------------------------------
#[test]
fn advance_jackpot_round_rejects_non_admin_caller() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    // Make round non-empty so we don't short-circuit on EmptyJackpotRound.
    let player = h.create_funded_player(1_000_000_000);
    h.call_pay_entry(&player, [4u8; 16], TEST_ENTRY_FEE)
        .expect("pay_entry should succeed");

    // A funded keypair that is NOT the admin.
    let attacker = h.create_funded_player(1_000_000_000);

    let err = h
        .call_advance_jackpot_round(&attacker, 0)
        .expect_err("non-admin caller must be rejected");

    assert!(
        err.contains("6600") || err.contains("NotAdmin"),
        "expected JackpotNotAdmin (6600), got: {}",
        err
    );

    // -------- assert: state unchanged --------
    let vs = h.get_vault_state(POOL_JACKPOT);
    assert_eq!(vs.open_period_id,            0);
    assert_eq!(vs.open_period_collected,     JACKPOT_SHARE);
    assert_eq!(vs.awaiting_settlement_total, 0);
    assert!(!h.pending_exists(POOL_JACKPOT, 0));
}

// ----------------------------------------------------------------------------
// Test 4 - wrong expected_round_id rejected (6601 JackpotExpectedRoundMismatch)
// ----------------------------------------------------------------------------
#[test]
fn advance_jackpot_round_rejects_wrong_round_id() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    // Non-empty so we don't short-circuit on EmptyJackpotRound.
    let player = h.create_funded_player(1_000_000_000);
    h.call_pay_entry(&player, [5u8; 16], TEST_ENTRY_FEE)
        .expect("pay_entry should succeed");

    // open_period_id is 0; pass 99 -> race-guard constraint should fire.
    // Note: this also derives a different PendingSettlement PDA (round 99),
    // which is fine - the constraint runs before any pending-state writes.
    let admin_clone = h.admin.insecure_clone();
    let err = h
        .call_advance_jackpot_round(&admin_clone, 99)
        .expect_err("wrong expected_round_id must be rejected");

    assert!(
        err.contains("6601") || err.contains("ExpectedRoundMismatch"),
        "expected JackpotExpectedRoundMismatch (6601), got: {}",
        err
    );

    // -------- assert: state unchanged --------
    let vs = h.get_vault_state(POOL_JACKPOT);
    assert_eq!(vs.open_period_id,            0);
    assert_eq!(vs.open_period_collected,     JACKPOT_SHARE);
    assert_eq!(vs.awaiting_settlement_total, 0);
    assert!(!h.pending_exists(POOL_JACKPOT, 0));
    assert!(!h.pending_exists(POOL_JACKPOT, 99));
}
