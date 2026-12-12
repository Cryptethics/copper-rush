// ============================================================================
// advance_jackpot_round — admin-only manual-rotation analog of seal_period.
// MVP-required: without this, jackpot rounds can never be settled or paid out.
// See anchor-program-spec.md §7.6.
// ============================================================================
//
// Pause: NOT consulted (rewards lifecycle is pause-immune, Rule 1).
// Pool: hardcoded to POOL_JACKPOT — every other pool uses time-based seal_period.
// Empty rounds: REJECTED (admin must wait for at least 1 contribution before
// closing a round). Unlike seal_period there is no Branch B.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::constants::{POOL_JACKPOT, SEED_CONFIG, SEED_PENDING, SEED_VS};
use crate::error::CopperRushError;
use crate::events::JackpotRoundAdvanced;
use crate::state::{Config, PendingSettlement, VaultState};

#[derive(Accounts)]
#[instruction(expected_round_id: u64)]
pub struct AdvanceJackpotRound<'info> {
    /// Admin signs and pays rent for the new PendingSettlement.
    #[account(mut)]
    pub admin: Signer<'info>,

    /// Singleton Config — read-only here, used to gate caller.
    #[account(
        seeds = [SEED_CONFIG],
        bump  = config.bump,
        constraint = config.admin == admin.key()
            @ CopperRushError::JackpotNotAdmin,
    )]
    pub config: Account<'info, Config>,

    /// Jackpot pool's VaultState. Constraints reject:
    ///   - non-jackpot pools (manual-rotation gate)
    ///   - admin running on a stale round (race guard)
    #[account(
        mut,
        seeds = [SEED_VS, &[POOL_JACKPOT]],
        bump  = vault_state.bump,
        constraint = vault_state.period_duration_seconds == 0
            @ CopperRushError::JackpotNotManualRotation,
        constraint = vault_state.open_period_id == expected_round_id
            @ CopperRushError::JackpotExpectedRoundMismatch,
    )]
    pub vault_state: Account<'info, VaultState>,

    /// PendingSettlement PDA for the round being closed. Manually managed
    /// (NOT `init`) so we can verify non-existence first and create via CPI.
    /// CHECK: seeds enforce PDA address; existence + ownership validated below.
    #[account(
        mut,
        seeds = [SEED_PENDING, &[POOL_JACKPOT], &expected_round_id.to_le_bytes()],
        bump,
    )]
    pub pending_settlement: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handler(
    ctx:               Context<AdvanceJackpotRound>,
    expected_round_id: u64,
) -> Result<()> {
    // ------------------------------------------------------------------
    // Step 1 — reject empty rounds
    // ------------------------------------------------------------------
    let sealed_round_collected = ctx.accounts.vault_state.open_period_collected;
    require!(
        sealed_round_collected > 0,
        CopperRushError::JackpotEmptyJackpotRound,
    );

    // ------------------------------------------------------------------
    // Step 2 — pending_settlement must NOT pre-exist
    // ------------------------------------------------------------------
    require!(
        ctx.accounts.pending_settlement.lamports() == 0
            && ctx.accounts.pending_settlement.data_is_empty(),
        CopperRushError::JackpotPendingAlreadyExists,
    );

    // Cache values needed across CPI + state writes + event emission.
    let admin_key    = ctx.accounts.admin.key();
    let pending_bump = ctx.bumps.pending_settlement;
    let pending_key  = ctx.accounts.pending_settlement.key();
    let now          = Clock::get()?.unix_timestamp;

    // ------------------------------------------------------------------
    // Step 3 — CPI create_account, signed by the PendingSettlement PDA
    // ------------------------------------------------------------------
    let space         = 8usize + PendingSettlement::LEN;
    let rent_lamports = Rent::get()?.minimum_balance(space);

    let pool_kind_bytes:    [u8; 1] = [POOL_JACKPOT];
    let round_id_le:        [u8; 8] = expected_round_id.to_le_bytes();
    let pending_bump_bytes: [u8; 1] = [pending_bump];
    let pending_signer_seeds: &[&[u8]] = &[
        SEED_PENDING,
        pool_kind_bytes.as_slice(),
        round_id_le.as_slice(),
        pending_bump_bytes.as_slice(),
    ];

    system_program::create_account(
        CpiContext::new_with_signer(
            system_program::ID,
            system_program::CreateAccount {
                from: ctx.accounts.admin.to_account_info(),
                to:   ctx.accounts.pending_settlement.to_account_info(),
            },
            &[pending_signer_seeds],
        ),
        rent_lamports,
        space as u64,
        ctx.program_id,         // owner = our program (program-owned PDA)
    )?;

    // ------------------------------------------------------------------
    // Step 4 — write Anchor discriminator + Borsh-serialize fields
    // ------------------------------------------------------------------
    let pending_struct = PendingSettlement {
        pool_kind:       POOL_JACKPOT,
        bump:            pending_bump,
        period_id:       expected_round_id,
        total_collected: sealed_round_collected,
        rent_payer:      admin_key,
        sealed_at:       now,
        _reserved:       [0u8; 32],
    };
    {
        let pending_info = ctx.accounts.pending_settlement.to_account_info();
        let mut data     = pending_info.try_borrow_mut_data()?;
        data[..8].copy_from_slice(&PendingSettlement::DISCRIMINATOR);
        let mut field_writer: &mut [u8] = &mut data[8..];
        pending_struct.serialize(&mut field_writer).map_err(|_| {
            error!(anchor_lang::error::ErrorCode::AccountDidNotSerialize)
        })?;
    }

    // ------------------------------------------------------------------
    // Step 5 — advance vault_state
    // ------------------------------------------------------------------
    let vs = &mut ctx.accounts.vault_state;
    let new_awaiting = vs
        .awaiting_settlement_total
        .checked_add(sealed_round_collected)
        .ok_or(CopperRushError::JackpotArithmeticOverflow)?;
    let new_round_id = vs
        .open_period_id
        .checked_add(1)
        .ok_or(CopperRushError::JackpotArithmeticOverflow)?;

    vs.awaiting_settlement_total = new_awaiting;
    vs.open_period_id            = new_round_id;
    vs.open_period_collected     = 0;
    vs.last_seal_at              = now;

    let new_obligations = vs.obligations_lamports;

    // ------------------------------------------------------------------
    // Step 6 — emit event
    // ------------------------------------------------------------------
    emit!(JackpotRoundAdvanced {
        admin:                   admin_key,
        sealed_round_id:         expected_round_id,
        sealed_round_collected,
        pending_settlement:      pending_key,
        rent_paid_by_admin:      rent_lamports,
        new_open_round_id:       new_round_id,
        vault_awaiting_after:    new_awaiting,
        vault_obligations_after: new_obligations,
        sealed_at:               now,
    });

    Ok(())
}
