// ============================================================================
// Tests for claim — winner-signed payout. Verifies SHA-256 sorted-pair Merkle
// proof, transfers from system-owned Vault PDA via invoke_signed.
//
// Scenarios:
//   1. Single-winner success.
//   2. Invalid proof rejection (6002).
//   3. Double-claim rejection (Anchor `init` blocks).
//   4. Multi-winner: both winners can claim, accounting nets to zero.
//   5. Wrong signer with valid-shaped proof → InvalidProof (winner is bound
//      to ctx.accounts.winner.key(), not an argument).
// ============================================================================

mod common;

use anchor_lang::prelude::Clock;
use anchor_lang::prelude::Pubkey;
use copper_rush_anchor::{utils, DAILY_DURATION_SECONDS, DOMAIN_NODE, POOL_DAILY};
use solana_keypair::Keypair;
use solana_sha256_hasher::hashv;
use solana_signer::Signer;

use common::{TestHarness, TEST_ENTRY_FEE};

const DAILY_SHARE: u64 = 5_500_000; // 55% of TEST_ENTRY_FEE

// ----------------------------------------------------------------------------
// Local Merkle helpers — mirror the program's hashing exactly.
// ----------------------------------------------------------------------------

/// Internal-node hash: sha256( [0x01] || min(L,R) || max(L,R) ).
fn merkle_node(lhs: [u8; 32], rhs: [u8; 32]) -> [u8; 32] {
    let (lo, hi) = if lhs <= rhs { (lhs, rhs) } else { (rhs, lhs) };
    let domain = [DOMAIN_NODE];
    hashv(&[domain.as_slice(), lo.as_slice(), hi.as_slice()]).to_bytes()
}

/// Leaf hash via the program's `utils::compute_leaf` (SHA-256 with the
/// `[0x00] || pool_kind || period_id_le || winner || amount_le || leaf_index_le`
/// preimage). Identical bytes between off-chain Merkle build and on-chain verify.
fn merkle_leaf(
    pool_kind:  u8,
    period_id:  u64,
    winner:     &Pubkey,
    amount:     u64,
    leaf_index: u32,
) -> [u8; 32] {
    utils::compute_leaf(pool_kind, period_id, winner, amount, leaf_index)
}

// ----------------------------------------------------------------------------
// Pipeline helper: init → pay → seal → post (with a custom Merkle root).
// Returns (seal_caller, root).
// ----------------------------------------------------------------------------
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

fn setup_with_posted_period(
    h:           &mut TestHarness,
    merkle_root: [u8; 32],
    num_winners: u32,
) -> Keypair {
    h.setup_initialized();

    let player = h.create_funded_player(1_000_000_000);
    h.call_pay_entry(&player, [9u8; 16], TEST_ENTRY_FEE)
        .expect("pay_entry should succeed");

    warp_past_daily(h);

    let seal_caller = h.create_funded_player(1_000_000_000);
    h.call_seal_period(&seal_caller, POOL_DAILY, 0)
        .expect("seal_period should succeed");

    h.call_post_settlement(POOL_DAILY, 0, merkle_root, DAILY_SHARE, num_winners, seal_caller.pubkey())
        .expect("post_settlement should succeed");

    seal_caller
}

// ----------------------------------------------------------------------------
// Test 1 — single-winner success
// ----------------------------------------------------------------------------
#[test]
fn claim_single_winner_success() {
    let mut h = TestHarness::new();

    // Single-leaf tree: root = leaf
    let winner = h.create_funded_player(100_000_000); // funds rent + tx fee
    let leaf   = merkle_leaf(POOL_DAILY, 0, &winner.pubkey(), DAILY_SHARE, 0);
    let root   = leaf;

    let _seal_caller = setup_with_posted_period(&mut h, root, 1);

    let period_pda = h.period_pda(POOL_DAILY, 0);
    let pre_winner_balance = h.get_balance(&winner.pubkey());
    let pre_vault_balance  = h.get_vault_balance(POOL_DAILY);

    // -------- act --------
    h.call_claim(&winner, POOL_DAILY, 0, 0, DAILY_SHARE, vec![])
        .expect("single-winner claim should succeed");

    // -------- assert: vault decreased by exactly amount --------
    assert_eq!(
        pre_vault_balance - h.get_vault_balance(POOL_DAILY),
        DAILY_SHARE,
        "vault must decrease by exactly amount"
    );

    // -------- assert: winner balance increased (net of ClaimMarker rent + tx fee) --------
    let post_winner = h.get_balance(&winner.pubkey());
    assert!(
        post_winner > pre_winner_balance,
        "winner balance must increase; pre={}, post={}",
        pre_winner_balance, post_winner,
    );
    // The net is `amount - claim_marker_rent - tx_fee`. ClaimMarker is 109 bytes,
    // so rent ≈ (109 + 128) * 6960 ≈ 1.65M lamports. tx_fee is small (~5k). The
    // net should be > amount/2.
    assert!(
        post_winner - pre_winner_balance > DAILY_SHARE / 2,
        "winner net should be roughly amount minus rent (which is < amount/2)"
    );

    // -------- assert: Period counters --------
    let period = h.get_period(POOL_DAILY, 0);
    assert_eq!(period.claimed_so_far, DAILY_SHARE);
    assert_eq!(period.num_claimed,    1);

    // -------- assert: VaultState counters --------
    let vs = h.get_vault_state(POOL_DAILY);
    assert_eq!(vs.obligations_lamports, 0,           "obligations drains to 0");
    assert_eq!(vs.total_paid_lifetime,  DAILY_SHARE, "lifetime_paid records the payout");

    // -------- assert: ClaimMarker exists with correct fields --------
    assert!(h.claim_marker_exists(&period_pda, 0), "ClaimMarker must exist");
    let marker = h.get_claim_marker(&period_pda, 0);
    assert_eq!(marker.period,     period_pda);
    assert_eq!(marker.winner,     winner.pubkey());
    assert_eq!(marker.leaf_index, 0);
    assert_eq!(marker.amount,     DAILY_SHARE);
}

// ----------------------------------------------------------------------------
// Test 2 — invalid proof rejected
// ----------------------------------------------------------------------------
#[test]
fn claim_invalid_proof_rejected() {
    let mut h = TestHarness::new();

    let winner = h.create_funded_player(100_000_000);
    let leaf   = merkle_leaf(POOL_DAILY, 0, &winner.pubkey(), DAILY_SHARE, 0);
    let root   = leaf;

    let _seal_caller = setup_with_posted_period(&mut h, root, 1);

    let period_pda = h.period_pda(POOL_DAILY, 0);
    let pre_vault  = h.get_vault_balance(POOL_DAILY);

    // -------- act: wrong amount → leaf hash differs → proof verify fails --------
    let wrong_amount = DAILY_SHARE + 1;
    let err = h
        .call_claim(&winner, POOL_DAILY, 0, 0, wrong_amount, vec![])
        .expect_err("claim should fail with wrong amount");

    assert!(
        err.contains("6002") || err.contains("InvalidProof"),
        "expected ClaimInvalidProof (6002), got: {}",
        err
    );

    // -------- assert: state unchanged --------
    assert_eq!(h.get_vault_balance(POOL_DAILY), pre_vault, "vault unchanged");
    let period = h.get_period(POOL_DAILY, 0);
    assert_eq!(period.claimed_so_far, 0);
    assert_eq!(period.num_claimed,    0);
    assert!(!h.claim_marker_exists(&period_pda, 0), "ClaimMarker must not exist");
}

// ----------------------------------------------------------------------------
// Test 3 — double-claim rejected
// ----------------------------------------------------------------------------
#[test]
fn claim_double_claim_rejected() {
    let mut h = TestHarness::new();

    let winner = h.create_funded_player(100_000_000);
    let leaf   = merkle_leaf(POOL_DAILY, 0, &winner.pubkey(), DAILY_SHARE, 0);
    let root   = leaf;

    let _seal_caller = setup_with_posted_period(&mut h, root, 1);

    // First claim — succeeds.
    h.call_claim(&winner, POOL_DAILY, 0, 0, DAILY_SHARE, vec![])
        .expect("first claim should succeed");

    let period = h.get_period(POOL_DAILY, 0);
    assert_eq!(period.claimed_so_far, DAILY_SHARE);
    assert_eq!(period.num_claimed,    1);

    let pre_vault = h.get_vault_balance(POOL_DAILY);

    // Second claim — must fail. Anchor's `init` on ClaimMarker catches it
    // with raw "account already in use" (we accept this rather than mapping
    // to a custom error code, per spec).
    let err = h
        .call_claim(&winner, POOL_DAILY, 0, 0, DAILY_SHARE, vec![])
        .expect_err("second claim should fail");

    assert!(!err.is_empty(), "should produce a non-empty error: {}", err);

    // -------- assert: nothing doubled --------
    assert_eq!(h.get_vault_balance(POOL_DAILY), pre_vault, "vault unchanged on 2nd claim");
    let period_after = h.get_period(POOL_DAILY, 0);
    assert_eq!(period_after.claimed_so_far, DAILY_SHARE,    "claimed_so_far NOT doubled");
    assert_eq!(period_after.num_claimed,    1,              "num_claimed NOT doubled");
    let vs = h.get_vault_state(POOL_DAILY);
    assert_eq!(vs.total_paid_lifetime,  DAILY_SHARE);
    assert_eq!(vs.obligations_lamports, 0);
}

// ----------------------------------------------------------------------------
// Test 4 — two winners, both can claim
// ----------------------------------------------------------------------------
#[test]
fn claim_two_winners_both_can_claim() {
    let mut h = TestHarness::new();

    // Two winners share the daily pool: A=2,000,000 + B=1,500,000 = 3,500,000.
    let winner_a = h.create_funded_player(100_000_000);
    let winner_b = h.create_funded_player(100_000_000);
    let amount_a: u64 = 3_000_000;
    let amount_b: u64 = 2_500_000;
    assert_eq!(amount_a + amount_b, DAILY_SHARE);

    let leaf_a = merkle_leaf(POOL_DAILY, 0, &winner_a.pubkey(), amount_a, 0);
    let leaf_b = merkle_leaf(POOL_DAILY, 0, &winner_b.pubkey(), amount_b, 1);
    let root   = merkle_node(leaf_a, leaf_b);

    let _seal_caller = setup_with_posted_period(&mut h, root, 2);

    let period_pda = h.period_pda(POOL_DAILY, 0);

    // -------- act: winner A claims with proof = [leaf_b] --------
    h.call_claim(&winner_a, POOL_DAILY, 0, 0, amount_a, vec![leaf_b])
        .expect("winner A claim should succeed");

    let period_mid = h.get_period(POOL_DAILY, 0);
    assert_eq!(period_mid.claimed_so_far, amount_a);
    assert_eq!(period_mid.num_claimed,    1);
    assert_eq!(
        h.get_vault_state(POOL_DAILY).obligations_lamports,
        amount_b,
        "after A claims, only B's amount remains as obligation"
    );

    // -------- act: winner B claims with proof = [leaf_a] --------
    h.call_claim(&winner_b, POOL_DAILY, 0, 1, amount_b, vec![leaf_a])
        .expect("winner B claim should succeed");

    // -------- assert: both claimed --------
    let period_after = h.get_period(POOL_DAILY, 0);
    assert_eq!(period_after.claimed_so_far, DAILY_SHARE);
    assert_eq!(period_after.num_claimed,    2);

    let vs = h.get_vault_state(POOL_DAILY);
    assert_eq!(vs.obligations_lamports, 0);
    assert_eq!(vs.total_paid_lifetime,  DAILY_SHARE);

    // Both ClaimMarkers exist.
    assert!(h.claim_marker_exists(&period_pda, 0));
    assert!(h.claim_marker_exists(&period_pda, 1));
}

// ----------------------------------------------------------------------------
// Test 5 — wrong signer with someone else's args → InvalidProof
// (proves: winner is bound to ctx.accounts.winner.key(), not an argument)
// ----------------------------------------------------------------------------
#[test]
fn claim_wrong_signer_rejected() {
    let mut h = TestHarness::new();

    // Build the tree against winner_a's pubkey.
    let winner_a = h.create_funded_player(100_000_000);
    let winner_b = h.create_funded_player(100_000_000);
    let leaf_a   = merkle_leaf(POOL_DAILY, 0, &winner_a.pubkey(), DAILY_SHARE, 0);
    let root     = leaf_a;

    let _seal_caller = setup_with_posted_period(&mut h, root, 1);

    let period_pda = h.period_pda(POOL_DAILY, 0);

    // -------- act: winner_b tries to claim winner_a's reward --------
    // Args (leaf_index=0, amount=DAILY_SHARE, proof=[]) match what would work
    // for winner_a. But the program computes the leaf using ctx.accounts.winner.key()
    // = winner_b.pubkey(), producing a different leaf that does NOT hash to root.
    let err = h
        .call_claim(&winner_b, POOL_DAILY, 0, 0, DAILY_SHARE, vec![])
        .expect_err("wrong-signer claim should fail");

    assert!(
        err.contains("6002") || err.contains("InvalidProof"),
        "expected ClaimInvalidProof (6002), got: {}",
        err
    );

    // -------- assert: nothing happened --------
    assert!(!h.claim_marker_exists(&period_pda, 0), "ClaimMarker NOT created");
    let period = h.get_period(POOL_DAILY, 0);
    assert_eq!(period.claimed_so_far, 0);
    assert_eq!(period.num_claimed,    0);
    assert_eq!(h.get_vault_state(POOL_DAILY).obligations_lamports, DAILY_SHARE);
}
