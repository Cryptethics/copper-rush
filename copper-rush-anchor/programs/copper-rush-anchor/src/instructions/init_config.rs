// ============================================================================
// init_config — bootstrap. Gated by program upgrade authority (NOT admin).
// See anchor-program-spec.md §7.1.
// ============================================================================

use anchor_lang::prelude::*;
use anchor_lang::solana_program::bpf_loader_upgradeable;

use crate::constants::SEED_CONFIG;
use crate::error::CopperRushError;
use crate::events::ConfigInitialized;
use crate::state::Config;

#[derive(Accounts)]
pub struct InitConfig<'info> {
    /// Pays rent for `config`. MUST be the program's upgrade authority — this
    /// is the gate against anyone race-calling init_config after deploy.
    #[account(mut)]
    pub payer: Signer<'info>,

    /// Program data PDA owned by BPF Loader Upgradeable. Used to assert
    /// `payer == upgrade_authority`. Derivation:
    ///   - seeds = [program_id]
    ///   - seed program = bpf_loader_upgradeable
    /// Anchor will resolve the canonical bump.
    #[account(
        seeds = [crate::ID.as_ref()],
        bump,
        seeds::program = bpf_loader_upgradeable::ID,
        constraint = program_data.upgrade_authority_address == Some(payer.key())
            @ CopperRushError::InitConfigNotUpgradeAuthority,
    )]
    pub program_data: Account<'info, ProgramData>,

    /// Singleton Config PDA. `init` blocks double-init: a second call after
    /// successful bootstrap fails with the standard "account already in use"
    /// error before the handler runs.
    #[account(
        init,
        payer = payer,
        space = 8 + Config::LEN,
        seeds = [SEED_CONFIG],
        bump,
    )]
    pub config: Account<'info, Config>,

    pub system_program: Program<'info, System>,
}

pub fn handler(
    ctx:             Context<InitConfig>,
    admin:           Pubkey,
    treasury_pubkey: Pubkey,
    dev_pubkey:      Pubkey,
    burn_pubkey:     Pubkey,
    entry_fee:       u64,
) -> Result<()> {
    // ------------------------------------------------------------------
    // Step 1 — non-zero pubkey + non-zero fee validation
    // ------------------------------------------------------------------
    require!(admin           != Pubkey::default(), CopperRushError::InitConfigInvalidAdmin);
    require!(treasury_pubkey != Pubkey::default(), CopperRushError::InitConfigInvalidTreasury);
    require!(dev_pubkey      != Pubkey::default(), CopperRushError::InitConfigInvalidDev);
    require!(burn_pubkey     != Pubkey::default(), CopperRushError::InitConfigInvalidBurn);
    require!(entry_fee > 0,                        CopperRushError::InitConfigInvalidEntryFee);

    // ------------------------------------------------------------------
    // Step 2 — operator-wallet anti-aliasing
    // (admin can equal one of these by design — admin and operator wallets
    //  serve different purposes and may legitimately be the same in MVP.
    //  Stricter separation will be enforced if/when transfer_admin tightens it.)
    // ------------------------------------------------------------------
    require!(treasury_pubkey != dev_pubkey,  CopperRushError::InitConfigAddrAliasing);
    require!(treasury_pubkey != burn_pubkey, CopperRushError::InitConfigAddrAliasing);
    require!(dev_pubkey      != burn_pubkey, CopperRushError::InitConfigAddrAliasing);

    // ------------------------------------------------------------------
    // Step 3 — initialize Config fields
    // ------------------------------------------------------------------
    let config = &mut ctx.accounts.config;
    config.admin           = admin;
    config.treasury_pubkey = treasury_pubkey;
    config.dev_pubkey      = dev_pubkey;
    config.burn_pubkey     = burn_pubkey;
    config.entry_fee       = entry_fee;
    config.paused          = false;
    config.pending_admin   = Pubkey::default();
    config.bump            = ctx.bumps.config;
    // _reserved is left at zero (Solana zero-allocates the data buffer on init).

    // ------------------------------------------------------------------
    // Step 4 — emit event
    // ------------------------------------------------------------------
    emit!(ConfigInitialized {
        payer:           ctx.accounts.payer.key(),
        admin,
        treasury_pubkey,
        dev_pubkey,
        burn_pubkey,
        entry_fee,
        initialized_at:  Clock::get()?.unix_timestamp,
    });

    Ok(())
}
