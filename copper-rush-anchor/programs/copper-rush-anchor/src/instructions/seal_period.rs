// ============================================================================
// seal_period — permissionless. Closes the open period of an auto-rotating
// pool when its time has expired. Conditionally creates PendingSettlement
// (only when open_period_collected > 0) via manual `create_account` CPI.
// See anchor-program-spec.md §6.2.
// ============================================================================
//
// Pause: NOT consulted (Rule 1: rewards lifecycle is pause-immune).
// Config: NOT in accounts. Anyone can call this — first user/cron after
// expiry wins; losers fail with NotExpired or ExpectedPeriodMismatch.
//
// Manual rotation pools (jackpot in MVP, `period_duration_seconds == 0`):
// rejected with `SealManualRotationOnly`. Use `advance_jackpot_round` for
// admin-driven rotation instead.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::constants::{SEED_PENDING, SEED_VS};
use crate::error::CopperRushError;
use crate::events::PeriodSealed;
use crate::state::{PendingSettlement, VaultState};
use crate::utils;

#[derive(Accounts)]
#[instruction(pool_kind: u8, expected_open_period_id: u64)]
pub struct SealPeriod<'info> {
    /// Permissionless caller. Pays rent for PendingSettlement in branch A.
    /// NOT required to be admin.
    #[account(mut)]
    pub caller: Signer<'info>,

    /// Per-pool VaultState. Race guard: `expected_open_period_id` MUST
    /// match the stored `open_period_id` — concurrent callers who lose
    /// the race fail with `SealExpectedPeriodMismatch`.
    #[account(
        mut,
        seeds = [SEED_VS, &[pool_kind]],
        bump = vault_state.bump,
        constraint = vault_state.open_period_id == expected_open_period_id
            @ CopperRushError::SealExpectedPeriodMismatch,
    )]
    pub vault_state: Account<'info, VaultState>,

    /// PendingSettlement PDA. Manually managed (NOT `init`):
    ///   - branch A (collected > 0): created via system_program::create_account
    ///     CPI signed by this PDA's seeds.
    ///   - branch B (collected == 0): asserted to remain empty.
    /// CHECK: seeds enforce the PDA address; existence and ownership are
    /// validated in the handler.
    #[account(
        mut,
        seeds = [SEED_PENDING, &[pool_kind], &expected_open_period_id.to_le_bytes()],
        bump,
    )]
    pub pending_settlement: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handler(
    ctx:                     Context<SealPeriod>,
    pool_kind:               u8,
    expected_open_period_id: u64,
) -> Result<()> {
    // ------------------------------------------------------------------
    // Step 1 — manual-rotation gate
    // ------------------------------------------------------------------
    require!(
        ctx.accounts.vault_state.period_duration_seconds != 0,
        CopperRushError::SealManualRotationOnly,
    );

    // ------------------------------------------------------------------
    // Step 2 — derive current_period_id from Clock
    // ------------------------------------------------------------------
    let now = Clock::get()?.unix_timestamp;
    let current_period_id = utils::compute_period_id(
        now,
        ctx.accounts.vault_state.epoch_zero,
        ctx.accounts.vault_state.period_duration_seconds,
    )
    .ok_or(CopperRushError::SealClockBeforeEpochZero)?;

    // ------------------------------------------------------------------
    // Step 3 — expiration gate
    // ------------------------------------------------------------------
    let sealed_period_id        = ctx.accounts.vault_state.open_period_id;
    let sealed_period_collected = ctx.accounts.vault_state.open_period_collected;
    require!(
        sealed_period_id < current_period_id,
        CopperRushError::SealNotExpired,
    );

    // Cache values needed by both branches and the event emission.
    let caller_key       = ctx.accounts.caller.key();
    let pending_bump     = ctx.bumps.pending_settlement;
    let pending_key      = ctx.accounts.pending_settlement.key();

    // ------------------------------------------------------------------
    // Step 4 — branch on whether the closing period had any collection
    // ------------------------------------------------------------------
    let pending_settlement_for_event: Option<Pubkey>;
    let rent_paid_by_caller:          u64;

    if sealed_period_collected > 0 {
        // -- Branch A: non-empty period — create PendingSettlement -----------

        // The PDA must be empty (no lamports, no data). If it is not, an
        // earlier seal already happened — but that should have been caught
        // upstream by the `expected_open_period_id` constraint.
        require!(
            ctx.accounts.pending_settlement.lamports() == 0
                && ctx.accounts.pending_settlement.data_is_empty(),
            CopperRushError::SealPendingAlreadyExists,
        );

        let space         = 8usize + PendingSettlement::LEN;
        let rent_lamports = Rent::get()?.minimum_balance(space);

        // CPI: system_program::create_account, signed by the PendingSettlement
        // PDA itself (so it can become the `to` account on a system create).
        let pool_kind_bytes:        [u8; 1] = [pool_kind];
        let period_id_le:           [u8; 8] = expected_open_period_id.to_le_bytes();
        let pending_bump_bytes:     [u8; 1] = [pending_bump];
        let pending_signer_seeds: &[&[u8]] = &[
            SEED_PENDING,
            pool_kind_bytes.as_slice(),
            period_id_le.as_slice(),
            pending_bump_bytes.as_slice(),
        ];

        system_program::create_account(
            CpiContext::new_with_signer(
                system_program::ID,
                system_program::CreateAccount {
                    from: ctx.accounts.caller.to_account_info(),
                    to:   ctx.accounts.pending_settlement.to_account_info(),
                },
                &[pending_signer_seeds],
            ),
            rent_lamports,
            space as u64,
            ctx.program_id,         // owner = our program (program-owned PDA)
        )?;

        // Now write the Anchor discriminator + Borsh-serialize fields into
        // the freshly-allocated buffer.
        let pending_struct = PendingSettlement {
            pool_kind,
            bump:            pending_bump,
            period_id:       expected_open_period_id,
            total_collected: sealed_period_collected,
            rent_payer:      caller_key,
            sealed_at:       now,
            _reserved:       [0u8; 32],
        };
        {
            let pending_info = ctx.accounts.pending_settlement.to_account_info();
            let mut data     = pending_info.try_borrow_mut_data()?;

            // 1. Anchor 8-byte discriminator at offset 0.
            data[..8].copy_from_slice(&PendingSettlement::DISCRIMINATOR);

            // 2. Borsh-serialize struct fields starting at offset 8.
            let mut field_writer: &mut [u8] = &mut data[8..];
            pending_struct.serialize(&mut field_writer).map_err(|_| {
                error!(anchor_lang::error::ErrorCode::AccountDidNotSerialize)
            })?;
        }

        // Bump awaiting_settlement_total (checked).
        let vs = &mut ctx.accounts.vault_state;
        vs.awaiting_settlement_total = vs
            .awaiting_settlement_total
            .checked_add(sealed_period_collected)
            .ok_or(CopperRushError::SealArithmeticOverflow)?;

        pending_settlement_for_event = Some(pending_key);
        rent_paid_by_caller          = rent_lamports;
    } else {
        // -- Branch B: empty period — no PendingSettlement is ever born ------
        require!(
            ctx.accounts.pending_settlement.lamports() == 0
                && ctx.accounts.pending_settlement.data_is_empty(),
            CopperRushError::SealPendingShouldNotExist,
        );

        pending_settlement_for_event = None;
        rent_paid_by_caller          = 0;
    }

    // ------------------------------------------------------------------
    // Step 5 — advance vault_state
    // ------------------------------------------------------------------
    // Safe: `sealed_period_id < current_period_id` was already enforced.
    let skipped_u64 = current_period_id - sealed_period_id - 1;
    let skipped_empty_periods = u32::try_from(skipped_u64).unwrap_or(u32::MAX);

    let vault_awaiting_after;
    let vault_obligations_after;
    {
        let vs = &mut ctx.accounts.vault_state;
        vs.open_period_id        = current_period_id;
        vs.open_period_collected = 0;
        vs.last_seal_at          = now;
        vault_awaiting_after     = vs.awaiting_settlement_total;
        vault_obligations_after  = vs.obligations_lamports;
    }

    // ------------------------------------------------------------------
    // Step 6 — emit event
    // ------------------------------------------------------------------
    emit!(PeriodSealed {
        caller:                  caller_key,
        pool_kind,
        sealed_period_id,
        sealed_period_collected,
        pending_settlement:      pending_settlement_for_event,
        rent_paid_by_caller,
        new_open_period_id:      current_period_id,
        skipped_empty_periods,
        vault_awaiting_after,
        vault_obligations_after,
        sealed_at:               now,
    });

    Ok(())
}
