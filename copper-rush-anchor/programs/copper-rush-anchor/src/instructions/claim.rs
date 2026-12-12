// ============================================================================
// claim — winner-signed. Verifies the SHA-256 sorted-pair Merkle proof
// against Period.merkle_root, then transfers `amount` lamports from the
// system-owned Vault PDA to the winner. See anchor-program-spec.md §6.4.
// ============================================================================
//
// Pause: NOT consulted (Rule 5: claim is pause-immune; rewards already owed
// must be collectable regardless of pause state).
//
// Config: NOT in accounts. Without it, claim cannot read `paused`. By design.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::constants::{
    MAX_PROOF_LEN, SEED_CLAIM, SEED_PERIOD, SEED_VAULT, SEED_VS,
};
use crate::error::CopperRushError;
use crate::events::ClaimEvent;
use crate::state::{ClaimMarker, Period, VaultState};
use crate::utils;

#[derive(Accounts)]
#[instruction(pool_kind: u8, period_id: u64, leaf_index: u32)]
pub struct Claim<'info> {
    /// Winner — receives the lamports AND pays rent for claim_marker.
    /// Required to sign so a third party cannot claim on someone else's behalf.
    #[account(mut)]
    pub winner: Signer<'info>,

    /// The settled Period — read for merkle_root, mutated for
    /// claimed_so_far + num_claimed.
    #[account(
        mut,
        seeds = [SEED_PERIOD, &[pool_kind], &period_id.to_le_bytes()],
        bump = period.bump,
        constraint = period.is_finalized
            @ CopperRushError::ClaimPeriodNotFinalized,
        constraint = period.pool_kind == pool_kind
            @ CopperRushError::ClaimPeriodMismatch,
    )]
    pub period: Account<'info, Period>,

    /// One-shot dedupe sentinel — `init` blocks a second claim against the
    /// same (period, leaf_index). Winner is bound by the leaf hash, NOT by
    /// the seed (per Rule 4: leaf_index is unique per period; winner
    /// duplication in seeds would be redundant with the proof check).
    #[account(
        init,
        payer = winner,
        space = 8 + ClaimMarker::LEN,
        seeds = [
            SEED_CLAIM,
            period.key().as_ref(),
            &leaf_index.to_le_bytes(),
        ],
        bump,
    )]
    pub claim_marker: Account<'info, ClaimMarker>,

    /// Per-pool VaultState — mutated for obligations + lifetime.
    #[account(
        mut,
        seeds = [SEED_VS, &[pool_kind]],
        bump = vault_state.bump,
    )]
    pub vault_state: Account<'info, VaultState>,

    /// Per-pool system-owned Vault PDA — source of the lamport payout.
    /// Bump is read from vault_state.vault_bump to avoid recomputation.
    #[account(
        mut,
        seeds = [SEED_VAULT, &[pool_kind]],
        bump = vault_state.vault_bump,
    )]
    pub vault: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handler(
    ctx:        Context<Claim>,
    pool_kind:  u8,
    period_id:  u64,
    leaf_index: u32,
    amount:     u64,
    proof:      Vec<[u8; 32]>,
) -> Result<()> {
    // ------------------------------------------------------------------
    // Step 1 — pause: NOT consulted (Rule 5).
    // ------------------------------------------------------------------

    // ------------------------------------------------------------------
    // Step 2 — cheap argument validation
    // ------------------------------------------------------------------
    require!(amount > 0, CopperRushError::ClaimInvalidAmount);
    require!(
        proof.len() <= MAX_PROOF_LEN,
        CopperRushError::ClaimProofTooLong,
    );

    // ------------------------------------------------------------------
    // Read all needed account values up front (avoids interleaved
    // borrows when we mutate below).
    // ------------------------------------------------------------------
    let winner_key = ctx.accounts.winner.key();
    let period_key = ctx.accounts.period.key();

    let merkle_root    = ctx.accounts.period.merkle_root;
    let total_payout   = ctx.accounts.period.total_payout;
    let claimed_so_far = ctx.accounts.period.claimed_so_far;
    let num_winners    = ctx.accounts.period.num_winners;
    let num_claimed    = ctx.accounts.period.num_claimed;

    let obligations_lamports = ctx.accounts.vault_state.obligations_lamports;
    let total_paid_lifetime  = ctx.accounts.vault_state.total_paid_lifetime;
    let vault_bump           = ctx.accounts.vault_state.vault_bump;

    let vault_lamports = ctx.accounts.vault.lamports();

    // ------------------------------------------------------------------
    // Steps 3 & 4 — reconstruct leaf + walk proof to root
    // (uses utils::compute_leaf and utils::verify_merkle_proof; both
    //  use the on-chain SHA-256 syscall via solana-sha256-hasher.)
    // ------------------------------------------------------------------
    let leaf = utils::compute_leaf(
        pool_kind,
        period_id,
        &winner_key,
        amount,
        leaf_index,
    );
    require!(
        utils::verify_merkle_proof(leaf, &proof, merkle_root),
        CopperRushError::ClaimInvalidProof,
    );

    // ------------------------------------------------------------------
    // Step 5 — period accounting
    // ------------------------------------------------------------------
    let new_claimed = claimed_so_far
        .checked_add(amount)
        .ok_or(CopperRushError::ClaimArithmeticOverflow)?;
    require!(
        new_claimed <= total_payout,
        CopperRushError::ClaimOverPeriodBudget,
    );
    require!(
        num_claimed < num_winners,
        CopperRushError::ClaimAllWinnersClaimed,
    );
    let new_num_claimed = num_claimed
        .checked_add(1)
        .ok_or(CopperRushError::ClaimArithmeticOverflow)?;

    // ------------------------------------------------------------------
    // Step 6 — vault solvency
    // ------------------------------------------------------------------
    let new_obligations = obligations_lamports
        .checked_sub(amount)
        .ok_or(CopperRushError::ClaimInsufficientObligations)?;
    let new_paid_lifetime = total_paid_lifetime
        .checked_add(amount)
        .ok_or(CopperRushError::ClaimArithmeticOverflow)?;

    let rent_exempt_minimum = Rent::get()?.minimum_balance(0);
    let required_lamports = amount
        .checked_add(rent_exempt_minimum)
        .ok_or(CopperRushError::ClaimArithmeticOverflow)?;
    require!(
        vault_lamports >= required_lamports,
        CopperRushError::ClaimVaultUnderfunded,
    );

    // ------------------------------------------------------------------
    // Step 7 — persist mutations (everything past this point is
    //          committed atomically with the rest of the tx).
    // ------------------------------------------------------------------
    let now = Clock::get()?.unix_timestamp;

    let claim_marker = &mut ctx.accounts.claim_marker;
    claim_marker.bump       = ctx.bumps.claim_marker;
    claim_marker.period     = period_key;
    claim_marker.winner     = winner_key;
    claim_marker.leaf_index = leaf_index;
    claim_marker.amount     = amount;
    claim_marker.claimed_at = now;

    let period = &mut ctx.accounts.period;
    period.claimed_so_far = new_claimed;
    period.num_claimed    = new_num_claimed;

    let vs = &mut ctx.accounts.vault_state;
    vs.obligations_lamports = new_obligations;
    vs.total_paid_lifetime  = new_paid_lifetime;

    // ------------------------------------------------------------------
    // Step 8 — pay out via CPI. Vault is system-owned, so transfers OUT
    //          MUST go through SystemProgram::transfer + invoke_signed
    //          (Rule 2 — no direct lamport mutation).
    // ------------------------------------------------------------------
    let pool_kind_bytes:  [u8; 1] = [pool_kind];
    let vault_bump_bytes: [u8; 1] = [vault_bump];
    let vault_signer_seeds: &[&[u8]] = &[
        SEED_VAULT,
        pool_kind_bytes.as_slice(),
        vault_bump_bytes.as_slice(),
    ];

    system_program::transfer(
        CpiContext::new_with_signer(
            system_program::ID,
            system_program::Transfer {
                from: ctx.accounts.vault.to_account_info(),
                to:   ctx.accounts.winner.to_account_info(),
            },
            &[vault_signer_seeds],
        ),
        amount,
    )?;

    // ------------------------------------------------------------------
    // Step 9 — emit event
    // ------------------------------------------------------------------
    emit!(ClaimEvent {
        winner:                       winner_key,
        period:                       period_key,
        pool_kind,
        period_id,
        leaf_index,
        amount,
        period_claimed_so_far_after:  new_claimed,
        period_num_claimed_after:     new_num_claimed,
        period_total_payout:          total_payout,
        vault_obligations_after:      new_obligations,
        vault_total_paid_lifetime:    new_paid_lifetime,
        timestamp:                    now,
    });

    Ok(())
}
