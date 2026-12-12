// ============================================================================
// propose_admin — first half of the 2-step admin transfer. Sets
// `config.pending_admin = new_admin`. The proposed admin must subsequently
// call `accept_admin` to take over.
// See anchor-program-spec.md §7.5a.
// ============================================================================
//
// Special cases:
//   * `new_admin == Pubkey::default()` is ALLOWED — used to cancel a pending
//     proposal (no separate `cancel_admin_proposal` instruction needed).
//   * `new_admin == config.admin` is ALLOWED — no-op proposal, harmless.
//   * `new_admin == config.{treasury,dev,burn}_pubkey` is REJECTED — admin
//     must not alias an operator wallet.

use anchor_lang::prelude::*;

use crate::constants::SEED_CONFIG;
use crate::error::CopperRushError;
use crate::events::AdminProposed;
use crate::state::Config;

#[derive(Accounts)]
pub struct ProposeAdmin<'info> {
    pub admin: Signer<'info>,

    #[account(
        mut,
        seeds = [SEED_CONFIG],
        bump  = config.bump,
        constraint = config.admin == admin.key()
            @ CopperRushError::AdminNotAdmin,
    )]
    pub config: Account<'info, Config>,
}

pub fn handler(ctx: Context<ProposeAdmin>, new_admin: Pubkey) -> Result<()> {
    let config = &mut ctx.accounts.config;

    // Anti-aliasing — admin must not equal an operator wallet (skip the
    // check when proposing the default/zero key, which means "cancel").
    if new_admin != Pubkey::default() {
        require!(
            new_admin != config.treasury_pubkey,
            CopperRushError::AdminAliasesOperator,
        );
        require!(
            new_admin != config.dev_pubkey,
            CopperRushError::AdminAliasesOperator,
        );
        require!(
            new_admin != config.burn_pubkey,
            CopperRushError::AdminAliasesOperator,
        );
    }

    let old_pending     = config.pending_admin;
    config.pending_admin = new_admin;

    emit!(AdminProposed {
        admin:       ctx.accounts.admin.key(),
        old_pending,
        new_pending: new_admin,
        proposed_at: Clock::get()?.unix_timestamp,
    });

    Ok(())
}
