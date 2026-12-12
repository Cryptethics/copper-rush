// ============================================================================
// post_settlement — admin-only. Creates Period PDA from a PendingSettlement;
// publishes the Merkle root that gates all future claim()s for this period.
// See anchor-program-spec.md §6.3.
// ============================================================================
//
// Pause: NOT consulted (Rule 1: rewards lifecycle is pause-immune).
//
// Vault account is intentionally NOT in the accounts list. Settlement is pure
// accounting — lamports already in vault are reclassified from "awaiting" to
// "obligations" via vault_state counters only. The optional SolvencyViolation
// post-state assertion (spec §6.3 step 5) is not implemented here; if needed,
// the vault account can be added later as a read-only constraint.

use anchor_lang::prelude::*;

use crate::constants::{MAX_PROOF_LEN, SEED_CONFIG, SEED_PENDING, SEED_PERIOD, SEED_VS};
use crate::error::CopperRushError;
use crate::events::SettlementPosted;
use crate::state::{Config, PendingSettlement, Period, VaultState};

#[derive(Accounts)]
#[instruction(pool_kind: u8, period_id: u64)]
pub struct PostSettlement<'info> {
    /// Admin signs and pays rent for the new Period PDA.
    #[account(mut)]
    pub admin: Signer<'info>,

    /// Singleton Config — read-only here, used to gate caller.
    #[account(
        seeds = [SEED_CONFIG],
        bump = config.bump,
        constraint = config.admin == admin.key()
            @ CopperRushError::SettleNotAuthorized,
    )]
    pub config: Account<'info, Config>,

    /// Per-pool VaultState — mutated to move pending.total_collected from
    /// awaiting_settlement_total into obligations_lamports.
    #[account(
        mut,
        seeds = [SEED_VS, &[pool_kind]],
        bump = vault_state.bump,
    )]
    pub vault_state: Account<'info, VaultState>,

    /// Source PendingSettlement (frozen at seal time). Closed at end of
    /// instruction; lamports → rent_payer.
    #[account(
        mut,
        seeds = [SEED_PENDING, &[pool_kind], &period_id.to_le_bytes()],
        bump = pending_settlement.bump,
        constraint = pending_settlement.pool_kind == pool_kind
            @ CopperRushError::SettlePoolMismatch,
        constraint = pending_settlement.period_id == period_id
            @ CopperRushError::SettlePeriodIdMismatch,
        close = rent_payer,
    )]
    pub pending_settlement: Account<'info, PendingSettlement>,

    /// New Period PDA — created by Anchor `init`. The `init` is the
    /// no-double-settlement gate: a second post on the same (pool, period)
    /// fails with the standard "account already in use" error.
    #[account(
        init,
        payer = admin,
        space = 8 + Period::LEN,
        seeds = [SEED_PERIOD, &[pool_kind], &period_id.to_le_bytes()],
        bump,
    )]
    pub period: Account<'info, Period>,

    /// Recipient of the closed PendingSettlement's rent. Must match the
    /// rent_payer recorded at seal time.
    #[account(
        mut,
        constraint = rent_payer.key() == pending_settlement.rent_payer
            @ CopperRushError::SettleRentPayerMismatch,
    )]
    pub rent_payer: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handler(
    ctx:          Context<PostSettlement>,
    pool_kind:    u8,
    period_id:    u64,
    merkle_root:  [u8; 32],
    total_payout: u64,
    num_winners:  u32,
) -> Result<()> {
    // ------------------------------------------------------------------
    // Step 1 — pause: NOT consulted (rewards lifecycle is pause-immune).
    // ------------------------------------------------------------------

    // ------------------------------------------------------------------
    // Step 2 — cheap argument validation
    // ------------------------------------------------------------------
    require!(num_winners > 0, CopperRushError::SettleNoWinners);
    require!(
        (num_winners as u64) <= (1u64 << MAX_PROOF_LEN),
        CopperRushError::SettleTreeTooLarge,
    );
    require!(
        merkle_root != [0u8; 32],
        CopperRushError::SettleEmptyRoot,
    );

    // ------------------------------------------------------------------
    // Step 3 — settlement equality (Rule 6: strict, no dust, no rollover)
    // ------------------------------------------------------------------
    let pending_collected = ctx.accounts.pending_settlement.total_collected;
    require!(
        total_payout == pending_collected,
        CopperRushError::SettlePayoutMismatch,
    );

    // Capture rent before close runs (close happens in Anchor postlude).
    let rent_returned_lamports = ctx
        .accounts
        .pending_settlement
        .to_account_info()
        .lamports();

    let now = Clock::get()?.unix_timestamp;

    // ------------------------------------------------------------------
    // Step 4 — initialize Period
    // ------------------------------------------------------------------
    let period = &mut ctx.accounts.period;
    period.pool_kind      = pool_kind;
    period.period_id      = period_id;
    period.merkle_root    = merkle_root;
    period.total_payout   = total_payout;
    period.claimed_so_far = 0;
    period.num_winners    = num_winners;
    period.num_claimed    = 0;
    period.is_finalized   = true;
    period.posted_at      = now;
    period.bump           = ctx.bumps.period;
    // _reserved is left zero (Solana zeros newly allocated buffers).

    // ------------------------------------------------------------------
    // Step 5 — update vault_state (checked arithmetic)
    // ------------------------------------------------------------------
    let vs = &mut ctx.accounts.vault_state;
    let new_awaiting = vs
        .awaiting_settlement_total
        .checked_sub(pending_collected)
        .ok_or(CopperRushError::SettleAwaitingUnderflow)?;
    let new_obligations = vs
        .obligations_lamports
        .checked_add(total_payout)
        .ok_or(CopperRushError::SettleArithmeticOverflow)?;

    vs.awaiting_settlement_total = new_awaiting;
    vs.obligations_lamports      = new_obligations;
    vs.last_settlement_at        = now;

    // ------------------------------------------------------------------
    // Step 6 — close pending_settlement (Anchor `close = rent_payer`
    //          runs as part of the instruction postlude on Ok return).
    // ------------------------------------------------------------------

    // ------------------------------------------------------------------
    // Step 7 — emit event
    // ------------------------------------------------------------------
    emit!(SettlementPosted {
        admin:                   ctx.accounts.admin.key(),
        period:                  ctx.accounts.period.key(),
        pool_kind,
        period_id,
        merkle_root,
        total_payout,
        num_winners,
        vault_awaiting_after:    new_awaiting,
        vault_obligations_after: new_obligations,
        rent_payer:              ctx.accounts.rent_payer.key(),
        rent_returned_lamports,
        posted_at:               now,
    });

    Ok(())
}
