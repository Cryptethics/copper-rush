// ============================================================================
// set_paused — admin-only toggle of config.paused. Idempotent.
// See anchor-program-spec.md §7.3.
// ============================================================================
//
// Pause is consulted ONLY by `pay_entry`. set_paused itself does NOT check
// `paused` (otherwise pause becomes a footgun — couldn't even unpause).

use anchor_lang::prelude::*;

use crate::constants::SEED_CONFIG;
use crate::error::CopperRushError;
use crate::events::PauseToggled;
use crate::state::Config;

#[derive(Accounts)]
pub struct SetPaused<'info> {
    pub admin: Signer<'info>,

    #[account(
        mut,
        seeds = [SEED_CONFIG],
        bump  = config.bump,
        constraint = config.admin == admin.key()
            @ CopperRushError::SetPausedNotAdmin,
    )]
    pub config: Account<'info, Config>,
}

pub fn handler(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
    // Idempotent: setting paused=true when already true is a no-state-change
    // success that still emits the event (useful for "ensure paused" ops scripts).
    let was_paused = ctx.accounts.config.paused;
    ctx.accounts.config.paused = paused;

    emit!(PauseToggled {
        admin:      ctx.accounts.admin.key(),
        was_paused,
        now_paused: paused,
        toggled_at: Clock::get()?.unix_timestamp,
    });

    Ok(())
}
