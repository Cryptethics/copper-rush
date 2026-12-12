// ============================================================================
// Copper Rush — error codes
// ============================================================================
// Anchor IDL allows ONLY ONE `#[error_code]` enum per program (otherwise:
// "Multiple error definitions are not allowed"). All errors from all
// instructions live here, prefixed by instruction name, with explicit
// discriminants on the first variant of each block to preserve the spec's
// 6000/6100/6200/etc. numbering.
//
// Anchor's `#[error_code]` adds ERROR_CODE_OFFSET (= 6000) to each variant's
// u32 discriminant, so a discriminant of 100 becomes runtime error 6100.
//
// Block layout (matches anchor-program-spec.md §8):
//
//   6000  Claim*                (claim)
//   6100  Settle*               (post_settlement)
//   6200  Seal*                 (seal_period)
//   6300  Pay*                  (pay_entry)
//   6400  reserved              (future treasury_withdraw)
//   6500  InitConfig*           (init_config)
//   6520  InitPool*             (init_pool)
//   6540  SetPaused*            (set_paused)
//   6560  Treasury*             (update_treasury_addrs)
//   6580  Admin*                (propose_admin / accept_admin)
//   6600  Jackpot*              (advance_jackpot_round)
//
// Common semantic errors (NotAdmin, AddrAliasing, ArithmeticOverflow,
// PdaMismatch, ClockBeforeEpochZero) are intentionally repeated per block
// so each instruction's failures are unambiguously attributable in logs.

use anchor_lang::prelude::*;

#[error_code]
pub enum CopperRushError {
    // ------------------------------------------------------------------------
    // 6000 — claim
    // ------------------------------------------------------------------------
    #[msg("Amount must be greater than zero.")]
    ClaimInvalidAmount,                          // 6000
    #[msg("Merkle proof exceeds maximum allowed length (24).")]
    ClaimProofTooLong,                           // 6001
    #[msg("Merkle proof verification failed.")]
    ClaimInvalidProof,                           // 6002
    #[msg("Period has not been finalized yet.")]
    ClaimPeriodNotFinalized,                     // 6003
    #[msg("Pool kind does not match period.")]
    ClaimPeriodMismatch,                         // 6004
    #[msg("Claim would exceed period total payout.")]
    ClaimOverPeriodBudget,                       // 6005
    #[msg("Vault state has insufficient obligations recorded.")]
    ClaimInsufficientObligations,                // 6006
    #[msg("Vault has insufficient lamports for payout.")]
    ClaimVaultUnderfunded,                       // 6007
    #[msg("This claim has already been processed.")]
    ClaimAlreadyClaimed,                         // 6008
    #[msg("Arithmetic overflow during claim.")]
    ClaimArithmeticOverflow,                     // 6009
    #[msg("All winners for this period have already claimed.")]
    ClaimAllWinnersClaimed,                      // 6010

    // ------------------------------------------------------------------------
    // 6100 — post_settlement
    // ------------------------------------------------------------------------
    #[msg("Caller is not the configured admin (post_settlement).")]
    SettleNotAuthorized = 100,                   // 6100
    #[msg("PendingSettlement pool_kind does not match argument.")]
    SettlePoolMismatch,                          // 6101
    #[msg("PendingSettlement period_id does not match argument.")]
    SettlePeriodIdMismatch,                      // 6102
    #[msg("Provided rent_payer does not match the recorded one.")]
    SettleRentPayerMismatch,                     // 6103
    #[msg("Period has already been settled.")]
    SettleAlreadySettled,                        // 6104
    #[msg("num_winners must be greater than zero.")]
    SettleNoWinners,                             // 6105
    #[msg("num_winners exceeds 2^MAX_PROOF_LEN (2^24).")]
    SettleTreeTooLarge,                          // 6106
    #[msg("merkle_root must not be all zeros.")]
    SettleEmptyRoot,                             // 6107
    #[msg("total_payout must equal pending.total_collected exactly.")]
    SettlePayoutMismatch,                        // 6108
    #[msg("vault_state.awaiting_settlement_total < pending.total_collected.")]
    SettleAwaitingUnderflow,                     // 6109
    #[msg("Arithmetic overflow during settlement.")]
    SettleArithmeticOverflow,                    // 6110
    #[msg("Vault lamports below awaiting + obligations + rent_exempt.")]
    SettleSolvencyViolation,                     // 6111

    // ------------------------------------------------------------------------
    // 6200 — seal_period
    // ------------------------------------------------------------------------
    #[msg("Open period has not yet ended per Clock.")]
    SealNotExpired = 200,                        // 6200
    #[msg("expected_open_period_id does not match vault_state.")]
    SealExpectedPeriodMismatch,                  // 6201
    #[msg("pending_settlement PDA does not match seeds (seal).")]
    SealPdaMismatch,                             // 6202
    #[msg("PendingSettlement PDA is unexpectedly non-empty (seal).")]
    SealPendingAlreadyExists,                    // 6203
    #[msg("Empty period must not have a PendingSettlement account.")]
    SealPendingShouldNotExist,                   // 6204
    #[msg("awaiting_settlement_total overflow during seal.")]
    SealArithmeticOverflow,                      // 6205
    #[msg("Clock unix_timestamp < vault_state.epoch_zero (seal).")]
    SealClockBeforeEpochZero,                    // 6206
    #[msg("Pool uses manual rotation; seal_period does not apply.")]
    SealManualRotationOnly,                      // 6207

    // ------------------------------------------------------------------------
    // 6300 — pay_entry
    // ------------------------------------------------------------------------
    #[msg("Program is paused; entries cannot be paid.")]
    PayPaused = 300,                             // 6300
    #[msg("Config entry_fee is zero (corruption).")]
    PayInvalidEntryFee,                          // 6301
    #[msg("expected_amount does not match config.entry_fee.")]
    PayWrongEntryFee,                            // 6302
    #[msg("Compile-time split BPS do not sum to 10_000.")]
    PaySplitBpsInvalid,                          // 6303
    #[msg("Computed split sum does not equal entry_fee.")]
    PaySplitMismatch,                            // 6304
    #[msg("treasury_wallet account does not match config.treasury_pubkey.")]
    PayTreasuryWalletMismatch,                   // 6305
    #[msg("dev_wallet account does not match config.dev_pubkey.")]
    PayDevWalletMismatch,                        // 6306
    #[msg("burn_wallet account does not match config.burn_pubkey.")]
    PayBurnWalletMismatch,                       // 6307
    #[msg("Clock unix_timestamp < vault_state.epoch_zero (pay).")]
    PayClockBeforeEpochZero,                     // 6308
    #[msg("One of the auto-rotating pools needs seal_period before pay_entry.")]
    PayStalePeriod,                              // 6309
    #[msg("open_period_collected or total_collected_lifetime overflow.")]
    PayArithmeticOverflow,                       // 6310

    // ------------------------------------------------------------------------
    // 6500 — init_config
    // ------------------------------------------------------------------------
    #[msg("Caller is not the program upgrade authority.")]
    InitConfigNotUpgradeAuthority = 500,         // 6500
    #[msg("admin pubkey is the default (zero) pubkey.")]
    InitConfigInvalidAdmin,                      // 6501
    #[msg("treasury_pubkey is the default (zero) pubkey.")]
    InitConfigInvalidTreasury,                   // 6502
    #[msg("dev_pubkey is the default (zero) pubkey.")]
    InitConfigInvalidDev,                        // 6503
    #[msg("burn_pubkey is the default (zero) pubkey.")]
    InitConfigInvalidBurn,                       // 6504
    #[msg("entry_fee must be greater than zero.")]
    InitConfigInvalidEntryFee,                   // 6505
    #[msg("treasury / dev / burn pubkeys must be pairwise distinct (init_config).")]
    InitConfigAddrAliasing,                      // 6506

    // ------------------------------------------------------------------------
    // 6520 — init_pool
    // ------------------------------------------------------------------------
    #[msg("Caller is not the configured admin (init_pool).")]
    InitPoolNotAdmin = 520,                      // 6520
    #[msg("pool_kind out of range (must be 0..=3).")]
    InitPoolInvalidPoolKind,                     // 6521
    #[msg("Vault PDA already exists.")]
    InitPoolVaultAlreadyExists,                  // 6522
    #[msg("Vault PDA does not match seeds.")]
    InitPoolPdaMismatch,                         // 6523

    // ------------------------------------------------------------------------
    // 6540 — set_paused
    // ------------------------------------------------------------------------
    #[msg("Caller is not the configured admin (set_paused).")]
    SetPausedNotAdmin = 540,                     // 6540

    // ------------------------------------------------------------------------
    // 6560 — update_treasury_addrs
    // ------------------------------------------------------------------------
    #[msg("Caller is not the configured admin (update_treasury_addrs).")]
    TreasuryNotAdmin = 560,                      // 6560
    #[msg("treasury pubkey is the default (zero) pubkey.")]
    TreasuryInvalidTreasury,                     // 6561
    #[msg("dev pubkey is the default (zero) pubkey.")]
    TreasuryInvalidDev,                          // 6562
    #[msg("burn pubkey is the default (zero) pubkey.")]
    TreasuryInvalidBurn,                         // 6563
    #[msg("treasury / dev / burn pubkeys must be pairwise distinct (update).")]
    TreasuryAddrAliasing,                        // 6564

    // ------------------------------------------------------------------------
    // 6580 — propose_admin / accept_admin
    // ------------------------------------------------------------------------
    #[msg("Caller is not the configured admin (transfer_admin).")]
    AdminNotAdmin = 580,                         // 6580
    #[msg("Proposed admin equals one of the operator wallets.")]
    AdminAliasesOperator,                        // 6581
    #[msg("No pending admin proposal exists.")]
    AdminNoPendingAdmin,                         // 6582
    #[msg("Signer is not the pending admin.")]
    AdminNotPendingAdmin,                        // 6583

    // ------------------------------------------------------------------------
    // 6600 — advance_jackpot_round
    // ------------------------------------------------------------------------
    #[msg("Caller is not the configured admin (advance_jackpot_round).")]
    JackpotNotAdmin = 600,                       // 6600
    #[msg("expected_round_id does not match vault_state.open_period_id.")]
    JackpotExpectedRoundMismatch,                // 6601
    #[msg("Pool is not configured for manual rotation.")]
    JackpotNotManualRotation,                    // 6602
    #[msg("Cannot advance an empty jackpot round (collected == 0).")]
    JackpotEmptyJackpotRound,                    // 6603
    #[msg("pending_settlement PDA does not match seeds (jackpot).")]
    JackpotPdaMismatch,                          // 6604
    #[msg("PendingSettlement PDA is unexpectedly non-empty (jackpot).")]
    JackpotPendingAlreadyExists,                 // 6605
    #[msg("Arithmetic overflow during advance_jackpot_round.")]
    JackpotArithmeticOverflow,                   // 6606
}
