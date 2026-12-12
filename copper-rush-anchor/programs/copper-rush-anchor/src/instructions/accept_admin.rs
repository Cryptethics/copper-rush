// ============================================================================
// accept_admin — second half of the 2-step admin transfer. The pending admin
// signs to take over. Atomic: old admin's authority is revoked AND new admin
// is established in the same instruction.
// See anchor-program-spec.md §7.5b.
// ============================================================================
//
// No arguments — the new admin identity is whoever signs and matches
// `config.pending_admin`.

use anchor_lang::prelude::*;

use crate::constants::SEED_CONFIG;
use crate::error::CopperRushError;
use crate::events::AdminTransferred;
use crate::state::Config;

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    /// New admin proves possession of the pending key by signing.
    pub new_admin: Signer<'info>,

    #[account(
        mut,
        seeds = [SEED_CONFIG],
        bump  = config.bump,
    )]
    pub config: Account<'info, Config>,
}

pub fn handler(ctx: Context<AcceptAdmin>) -> Result<()> {
    let config = &mut ctx.accounts.config;

    // Must have a non-empty pending proposal.
    require!(
        config.pending_admin != Pubkey::default(),
        CopperRushError::AdminNoPendingAdmin,
    );

    // Signer must be the proposed admin.
    require!(
        config.pending_admin == ctx.accounts.new_admin.key(),
        CopperRushError::AdminNotPendingAdmin,
    );

    // Atomic swap: old admin's rights revoked, new admin's rights established.
    let old_admin        = config.admin;
    config.admin         = ctx.accounts.new_admin.key();
    config.pending_admin = Pubkey::default();

    emit!(AdminTransferred {
        old_admin,
        new_admin:   ctx.accounts.new_admin.key(),
        accepted_at: Clock::get()?.unix_timestamp,
    });

    Ok(())
}
