// ============================================================================
// update_treasury_addrs — admin-only. Replaces all 3 operator wallet pubkeys
// (treasury, dev, burn) atomically. Validates non-zero and pairwise distinct.
// See anchor-program-spec.md §7.4.
// ============================================================================
//
// All three are required arguments — no partial update. To change just one,
// admin passes the existing values for the other two. Simpler than an
// `Option<Pubkey>` triple and easier to audit from the event log.

use anchor_lang::prelude::*;

use crate::constants::SEED_CONFIG;
use crate::error::CopperRushError;
use crate::events::OperatorAddrsUpdated;
use crate::state::Config;

#[derive(Accounts)]
pub struct UpdateTreasuryAddrs<'info> {
    pub admin: Signer<'info>,

    #[account(
        mut,
        seeds = [SEED_CONFIG],
        bump  = config.bump,
        constraint = config.admin == admin.key()
            @ CopperRushError::TreasuryNotAdmin,
    )]
    pub config: Account<'info, Config>,
}

pub fn handler(
    ctx:          Context<UpdateTreasuryAddrs>,
    new_treasury: Pubkey,
    new_dev:      Pubkey,
    new_burn:     Pubkey,
) -> Result<()> {
    // -- Step 1: non-zero --
    require!(new_treasury != Pubkey::default(), CopperRushError::TreasuryInvalidTreasury);
    require!(new_dev      != Pubkey::default(), CopperRushError::TreasuryInvalidDev);
    require!(new_burn     != Pubkey::default(), CopperRushError::TreasuryInvalidBurn);

    // -- Step 2: pairwise distinct --
    require!(new_treasury != new_dev,  CopperRushError::TreasuryAddrAliasing);
    require!(new_treasury != new_burn, CopperRushError::TreasuryAddrAliasing);
    require!(new_dev      != new_burn, CopperRushError::TreasuryAddrAliasing);

    // -- Step 3: capture old values for the event before mutation --
    let old_treasury = ctx.accounts.config.treasury_pubkey;
    let old_dev      = ctx.accounts.config.dev_pubkey;
    let old_burn     = ctx.accounts.config.burn_pubkey;

    // -- Step 4: mutate --
    let config = &mut ctx.accounts.config;
    config.treasury_pubkey = new_treasury;
    config.dev_pubkey      = new_dev;
    config.burn_pubkey     = new_burn;

    // -- Step 5: emit --
    emit!(OperatorAddrsUpdated {
        admin:        ctx.accounts.admin.key(),
        old_treasury,
        new_treasury,
        old_dev,
        new_dev,
        old_burn,
        new_burn,
        updated_at:   Clock::get()?.unix_timestamp,
    });

    Ok(())
}
