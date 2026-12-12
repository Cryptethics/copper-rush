// ============================================================================
// Tests for admin housekeeping: set_paused, update_treasury_addrs, and the
// 2-step admin transfer (propose_admin + accept_admin).
//
// Sections:
//   A. set_paused              (3 tests)
//   B. update_treasury_addrs   (5 tests)
//   C. transfer_admin (2-step) (6 tests)
// ============================================================================

mod common;

use anchor_lang::prelude::Pubkey;
use solana_keypair::Keypair;
use solana_signer::Signer;

use common::{TestHarness, TEST_ENTRY_FEE};

// ============================================================================
// Section A - set_paused
// ============================================================================

// ---- A.1 -------------------------------------------------------------------
// Admin can toggle paused true then false; both calls succeed; on-chain
// state mirrors the writes.
#[test]
fn set_paused_admin_can_toggle_true_then_false() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    assert!(!h.get_config().paused, "pre: starts unpaused");

    h.call_set_paused(true).expect("admin can pause");
    assert!(h.get_config().paused, "after pause: paused=true");

    h.call_set_paused(false).expect("admin can unpause");
    assert!(!h.get_config().paused, "after unpause: paused=false");
}

// ---- A.2 -------------------------------------------------------------------
// Non-admin cannot set_paused. State stays untouched.
#[test]
fn set_paused_rejects_non_admin() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    let attacker = h.create_funded_player(1_000_000_000);
    let err = h
        .call_set_paused_as(&attacker, true)
        .expect_err("non-admin must be rejected");

    assert!(
        err.contains("6540") || err.contains("NotAdmin"),
        "expected SetPausedNotAdmin (6540), got: {}",
        err
    );
    assert!(!h.get_config().paused, "state unchanged");
}

// ---- A.3 -------------------------------------------------------------------
// While paused, admin housekeeping instructions OTHER than pay_entry remain
// callable. Spec: "ONLY pay_entry consults config.paused". Verified here with
// (a) set_paused itself (must be self-immune so pause is recoverable) and
// (b) propose_admin (a representative admin instruction).
#[test]
fn while_paused_admin_housekeeping_still_works() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    h.call_set_paused(true).expect("pause");
    assert!(h.get_config().paused);

    // (a) set_paused itself runs while paused — proves no self-check, so
    // pause is recoverable. (Single tx; idempotency of true->true is trivially
    // proven by code inspection of the handler's unconditional write.)
    h.call_set_paused(false).expect("unpause must work while paused");
    assert!(!h.get_config().paused);

    // (b) propose_admin runs while paused. Re-pause first so the instruction
    // genuinely executes under paused=true; then propose with a fresh key.
    // expire_blockhash bumps the recent blockhash so the second
    // `set_paused(true)` tx differs from the first (avoids AlreadyProcessed).
    h.svm.expire_blockhash();
    h.call_set_paused(true).expect("repause for part (b)");
    let candidate = Keypair::new();
    let admin_clone = h.admin.insecure_clone();
    h.call_propose_admin(&admin_clone, candidate.pubkey())
        .expect("propose_admin must work while paused");
    assert_eq!(h.get_config().pending_admin, candidate.pubkey());
}

// ============================================================================
// Section B - update_treasury_addrs
// ============================================================================

// ---- B.1 -------------------------------------------------------------------
// Success path: addresses get swapped, and a subsequent pay_entry routes
// the operator-side lamports to the NEW wallets.
#[test]
fn update_treasury_addrs_success_routes_pay_entry_to_new_wallets() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    let new_treasury = Pubkey::new_unique();
    let new_dev      = Pubkey::new_unique();
    let new_burn     = Pubkey::new_unique();

    let admin_clone = h.admin.insecure_clone();
    h.call_update_treasury_addrs(&admin_clone, new_treasury, new_dev, new_burn)
        .expect("admin can update operator wallets");

    // -------- assert: config reflects new addresses --------
    let cfg = h.get_config();
    assert_eq!(cfg.treasury_pubkey, new_treasury);
    assert_eq!(cfg.dev_pubkey,      new_dev);
    assert_eq!(cfg.burn_pubkey,     new_burn);

    // Sync the harness so call_pay_entry uses the new wallets in its accounts.
    h.treasury = new_treasury;
    h.dev      = new_dev;
    h.burn     = new_burn;

    let pre_treasury = h.get_balance(&new_treasury);
    let pre_dev      = h.get_balance(&new_dev);
    let pre_burn     = h.get_balance(&new_burn);

    let player = h.create_funded_player(1_000_000_000);
    h.call_pay_entry(&player, [7u8; 16], TEST_ENTRY_FEE)
        .expect("pay_entry should succeed after update");

    // Splits: treasury 33%, dev 5%, burn 5% of 10_000_000.
    assert_eq!(h.get_balance(&new_treasury) - pre_treasury, 3_300_000);
    assert_eq!(h.get_balance(&new_dev)      - pre_dev,        500_000);
    assert_eq!(h.get_balance(&new_burn)     - pre_burn,        500_000);
}

// ---- B.2 -------------------------------------------------------------------
// After update, calling pay_entry with the OLD wallets passed in the accounts
// list must be rejected (PayTreasuryWalletMismatch / Dev / Burn).
#[test]
fn update_treasury_addrs_stale_wallets_in_pay_entry_rejected() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    let new_treasury = Pubkey::new_unique();
    let new_dev      = Pubkey::new_unique();
    let new_burn     = Pubkey::new_unique();

    let admin_clone = h.admin.insecure_clone();
    h.call_update_treasury_addrs(&admin_clone, new_treasury, new_dev, new_burn)
        .expect("update must succeed");

    // Do NOT sync h.treasury / h.dev / h.burn -- call_pay_entry will use the
    // stale (initial) values in the accounts list, which no longer match
    // config.treasury_pubkey / dev / burn.
    let player = h.create_funded_player(1_000_000_000);
    let err = h
        .call_pay_entry(&player, [8u8; 16], TEST_ENTRY_FEE)
        .expect_err("pay_entry with stale operator wallets must fail");

    assert!(
        err.contains("6305") || err.contains("TreasuryWalletMismatch"),
        "expected PayTreasuryWalletMismatch (6305), got: {}",
        err
    );
}

// ---- B.3 -------------------------------------------------------------------
// Zero pubkey rejected in each of the 3 positions.
#[test]
fn update_treasury_addrs_rejects_zero_pubkey_per_position() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    let admin_clone = h.admin.insecure_clone();
    let good_t = Pubkey::new_unique();
    let good_d = Pubkey::new_unique();
    let good_b = Pubkey::new_unique();

    // Position 1: treasury == default
    let e1 = h
        .call_update_treasury_addrs(&admin_clone, Pubkey::default(), good_d, good_b)
        .expect_err("zero treasury must be rejected");
    assert!(
        e1.contains("6561") || e1.contains("InvalidTreasury"),
        "expected TreasuryInvalidTreasury (6561), got: {}",
        e1
    );

    // Position 2: dev == default
    let e2 = h
        .call_update_treasury_addrs(&admin_clone, good_t, Pubkey::default(), good_b)
        .expect_err("zero dev must be rejected");
    assert!(
        e2.contains("6562") || e2.contains("InvalidDev"),
        "expected TreasuryInvalidDev (6562), got: {}",
        e2
    );

    // Position 3: burn == default
    let e3 = h
        .call_update_treasury_addrs(&admin_clone, good_t, good_d, Pubkey::default())
        .expect_err("zero burn must be rejected");
    assert!(
        e3.contains("6563") || e3.contains("InvalidBurn"),
        "expected TreasuryInvalidBurn (6563), got: {}",
        e3
    );

    // -------- assert: config unchanged across all 3 attempts --------
    let cfg = h.get_config();
    assert_eq!(cfg.treasury_pubkey, h.treasury);
    assert_eq!(cfg.dev_pubkey,      h.dev);
    assert_eq!(cfg.burn_pubkey,     h.burn);
}

// ---- B.4 -------------------------------------------------------------------
// All 3 aliasing combinations rejected: treasury==dev, treasury==burn, dev==burn.
#[test]
fn update_treasury_addrs_rejects_aliasing_combinations() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    let admin_clone = h.admin.insecure_clone();
    let a = Pubkey::new_unique();
    let b = Pubkey::new_unique();

    // treasury == dev
    let e1 = h
        .call_update_treasury_addrs(&admin_clone, a, a, b)
        .expect_err("treasury==dev must be rejected");
    assert!(
        e1.contains("6564") || e1.contains("AddrAliasing"),
        "expected TreasuryAddrAliasing (6564), got: {}",
        e1
    );

    // treasury == burn
    let e2 = h
        .call_update_treasury_addrs(&admin_clone, a, b, a)
        .expect_err("treasury==burn must be rejected");
    assert!(
        e2.contains("6564") || e2.contains("AddrAliasing"),
        "expected TreasuryAddrAliasing (6564), got: {}",
        e2
    );

    // dev == burn
    let e3 = h
        .call_update_treasury_addrs(&admin_clone, a, b, b)
        .expect_err("dev==burn must be rejected");
    assert!(
        e3.contains("6564") || e3.contains("AddrAliasing"),
        "expected TreasuryAddrAliasing (6564), got: {}",
        e3
    );
}

// ---- B.5 -------------------------------------------------------------------
// Non-admin caller rejected.
#[test]
fn update_treasury_addrs_rejects_non_admin() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    let attacker = h.create_funded_player(1_000_000_000);
    let err = h
        .call_update_treasury_addrs(
            &attacker,
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
        )
        .expect_err("non-admin must be rejected");
    assert!(
        err.contains("6560") || err.contains("NotAdmin"),
        "expected TreasuryNotAdmin (6560), got: {}",
        err
    );

    // Config addresses unchanged.
    let cfg = h.get_config();
    assert_eq!(cfg.treasury_pubkey, h.treasury);
    assert_eq!(cfg.dev_pubkey,      h.dev);
    assert_eq!(cfg.burn_pubkey,     h.burn);
}

// ============================================================================
// Section C - transfer_admin (propose_admin + accept_admin)
// ============================================================================

// ---- C.1 -------------------------------------------------------------------
// Full handover: propose by old admin -> accept by new admin -> config.admin
// flips, pending_admin clears, old admin loses set_paused right, new admin
// gains it.
#[test]
fn transfer_admin_full_handover_swaps_authority() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    let new_admin = Keypair::new();
    h.svm.airdrop(&new_admin.pubkey(), 1_000_000_000).unwrap();

    let old_admin_pk = h.admin.pubkey();
    let old_admin    = h.admin.insecure_clone();

    // -------- propose --------
    h.call_propose_admin(&old_admin, new_admin.pubkey())
        .expect("propose by old admin should succeed");
    let cfg = h.get_config();
    assert_eq!(cfg.admin,         old_admin_pk, "admin unchanged after propose");
    assert_eq!(cfg.pending_admin, new_admin.pubkey(), "pending_admin set");

    // -------- accept --------
    h.call_accept_admin(&new_admin)
        .expect("accept by proposed key should succeed");
    let cfg = h.get_config();
    assert_eq!(cfg.admin,         new_admin.pubkey(), "admin swapped");
    assert_eq!(cfg.pending_admin, Pubkey::default(),  "pending_admin cleared");

    // -------- old admin loses set_paused right --------
    let err = h
        .call_set_paused_as(&old_admin, true)
        .expect_err("old admin must lose set_paused right");
    assert!(
        err.contains("6540") || err.contains("NotAdmin"),
        "expected SetPausedNotAdmin (6540) for old admin, got: {}",
        err
    );

    // -------- new admin gains set_paused right --------
    h.call_set_paused_as(&new_admin, true)
        .expect("new admin must be able to pause");
    assert!(h.get_config().paused);
}

// ---- C.2 -------------------------------------------------------------------
// propose_admin(default) cancels a pending proposal.
#[test]
fn propose_admin_default_cancels_pending() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    let new_admin = Keypair::new();
    let old_admin = h.admin.insecure_clone();

    h.call_propose_admin(&old_admin, new_admin.pubkey())
        .expect("propose should succeed");
    assert_eq!(h.get_config().pending_admin, new_admin.pubkey());

    // Cancel by proposing the default key.
    h.call_propose_admin(&old_admin, Pubkey::default())
        .expect("propose(default) should cancel");
    assert_eq!(h.get_config().pending_admin, Pubkey::default());

    // After cancel, accept by the previously-proposed key must fail (no pending).
    h.svm.airdrop(&new_admin.pubkey(), 1_000_000_000).unwrap();
    let err = h
        .call_accept_admin(&new_admin)
        .expect_err("accept after cancel must fail");
    assert!(
        err.contains("6582") || err.contains("NoPendingAdmin"),
        "expected AdminNoPendingAdmin (6582), got: {}",
        err
    );
}

// ---- C.3 -------------------------------------------------------------------
// accept_admin without any pending proposal is rejected (6582).
#[test]
fn accept_admin_without_pending_rejected() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    // pending_admin starts at Pubkey::default(); no proposal made.
    assert_eq!(h.get_config().pending_admin, Pubkey::default());

    let candidate = h.create_funded_player(1_000_000_000);
    let err = h
        .call_accept_admin(&candidate)
        .expect_err("accept without pending must fail");
    assert!(
        err.contains("6582") || err.contains("NoPendingAdmin"),
        "expected AdminNoPendingAdmin (6582), got: {}",
        err
    );

    // Admin unchanged.
    assert_eq!(h.get_config().admin, h.admin.pubkey());
}

// ---- C.4 -------------------------------------------------------------------
// accept_admin signed by someone other than the pending key is rejected (6583).
#[test]
fn accept_admin_with_wrong_signer_rejected() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    let new_admin = Keypair::new();
    let old_admin = h.admin.insecure_clone();

    h.call_propose_admin(&old_admin, new_admin.pubkey())
        .expect("propose should succeed");

    // Wrong signer attempts to accept.
    let imposter = h.create_funded_player(1_000_000_000);
    let err = h
        .call_accept_admin(&imposter)
        .expect_err("wrong signer must be rejected");
    assert!(
        err.contains("6583") || err.contains("NotPendingAdmin"),
        "expected AdminNotPendingAdmin (6583), got: {}",
        err
    );

    // Pending unchanged; admin unchanged.
    let cfg = h.get_config();
    assert_eq!(cfg.admin,         old_admin.pubkey());
    assert_eq!(cfg.pending_admin, new_admin.pubkey());
}

// ---- C.5 -------------------------------------------------------------------
// propose_admin(treasury / dev / burn) is rejected: admin must not alias an
// operator wallet. All 3 positions covered.
#[test]
fn propose_admin_aliases_operator_rejected() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    let old_admin = h.admin.insecure_clone();
    let treasury  = h.treasury;
    let dev       = h.dev;
    let burn      = h.burn;

    for (label, candidate) in [("treasury", treasury), ("dev", dev), ("burn", burn)] {
        let err = h
            .call_propose_admin(&old_admin, candidate)
            .expect_err(&format!("propose({}) must be rejected", label));
        assert!(
            err.contains("6581") || err.contains("AliasesOperator"),
            "expected AdminAliasesOperator (6581) for {}, got: {}",
            label, err
        );
    }

    // pending_admin must remain default.
    assert_eq!(h.get_config().pending_admin, Pubkey::default());
}

// ---- C.6 -------------------------------------------------------------------
// Non-admin cannot call propose_admin (6580 AdminNotAdmin).
#[test]
fn propose_admin_rejects_non_admin_caller() {
    let mut h = TestHarness::new();
    h.setup_initialized();

    let attacker  = h.create_funded_player(1_000_000_000);
    let candidate = Pubkey::new_unique();

    let err = h
        .call_propose_admin(&attacker, candidate)
        .expect_err("non-admin propose must be rejected");
    assert!(
        err.contains("6580") || err.contains("NotAdmin"),
        "expected AdminNotAdmin (6580), got: {}",
        err
    );

    assert_eq!(h.get_config().pending_admin, Pubkey::default());
}
