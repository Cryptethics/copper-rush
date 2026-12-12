// ============================================================================
// pay_entry — sole inbound path for SOL into the program. Splits the entry
// fee across 4 reward vaults + 3 operator wallets atomically.
// See anchor-program-spec.md §6.1.
// ============================================================================
//
// THIS IS THE ONLY INSTRUCTION GATED BY `config.paused` (Rule 1).
//
// Transfers OUT from `player` are signed by `player` (a regular keypair,
// not a PDA), so plain `system_program::transfer` works — no invoke_signed
// needed for these 7 outbound transfers.
//
// Replay protection on `run_id` is OFF-CHAIN (deliberate). The leaderboard
// dedupes on `run_id` from EntryPaid events. On-chain dedupe would create
// permanent rent burn proportional to game volume.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::constants::{
    POOL_DAILY, POOL_JACKPOT, POOL_MONTHLY, POOL_WEEKLY, SEED_CONFIG, SEED_VAULT, SEED_VS,
    SPLIT_BPS, TOTAL_BPS,
};
use crate::error::CopperRushError;
use crate::events::EntryPaid;
use crate::state::{Config, VaultState};
use crate::utils;

#[derive(Accounts)]
pub struct PayEntry<'info> {
    /// Source of all 7 outbound transfers + tx fee payer.
    #[account(mut)]
    pub player: Signer<'info>,

    /// Singleton Config — read for `paused`, `entry_fee`, and operator wallet
    /// pubkeys (validated against the wallet accounts below).
    #[account(
        seeds = [SEED_CONFIG],
        bump  = config.bump,
    )]
    pub config: Box<Account<'info, Config>>,

    // -------------------------------------------------------------------
    // Per-pool VaultStates — declared BEFORE vaults so vault constraints
    // can read `vault_*.vault_bump` (Anchor processes accounts top-to-bottom).
    // -------------------------------------------------------------------
    #[account(
        mut,
        seeds = [SEED_VS, &[POOL_DAILY]],
        bump  = vault_state_daily.bump,
    )]
    pub vault_state_daily: Box<Account<'info, VaultState>>,

    #[account(
        mut,
        seeds = [SEED_VS, &[POOL_WEEKLY]],
        bump  = vault_state_weekly.bump,
    )]
    pub vault_state_weekly: Box<Account<'info, VaultState>>,

    #[account(
        mut,
        seeds = [SEED_VS, &[POOL_MONTHLY]],
        bump  = vault_state_monthly.bump,
    )]
    pub vault_state_monthly: Box<Account<'info, VaultState>>,

    #[account(
        mut,
        seeds = [SEED_VS, &[POOL_JACKPOT]],
        bump  = vault_state_jackpot.bump,
    )]
    pub vault_state_jackpot: Box<Account<'info, VaultState>>,

    // -------------------------------------------------------------------
    // Per-pool Vaults — system-owned PDAs receiving the 4 reward shares.
    // -------------------------------------------------------------------
    #[account(
        mut,
        seeds = [SEED_VAULT, &[POOL_DAILY]],
        bump  = vault_state_daily.vault_bump,
    )]
    pub vault_daily: SystemAccount<'info>,

    #[account(
        mut,
        seeds = [SEED_VAULT, &[POOL_WEEKLY]],
        bump  = vault_state_weekly.vault_bump,
    )]
    pub vault_weekly: SystemAccount<'info>,

    #[account(
        mut,
        seeds = [SEED_VAULT, &[POOL_MONTHLY]],
        bump  = vault_state_monthly.vault_bump,
    )]
    pub vault_monthly: SystemAccount<'info>,

    #[account(
        mut,
        seeds = [SEED_VAULT, &[POOL_JACKPOT]],
        bump  = vault_state_jackpot.vault_bump,
    )]
    pub vault_jackpot: SystemAccount<'info>,

    // -------------------------------------------------------------------
    // Operator wallets — regular keypairs (NOT PDAs). Validated against
    // `config` so a stale Phantom tx using an old treasury cannot succeed.
    // -------------------------------------------------------------------
    #[account(
        mut,
        constraint = treasury_wallet.key() == config.treasury_pubkey
            @ CopperRushError::PayTreasuryWalletMismatch,
    )]
    pub treasury_wallet: SystemAccount<'info>,

    #[account(
        mut,
        constraint = dev_wallet.key() == config.dev_pubkey
            @ CopperRushError::PayDevWalletMismatch,
    )]
    pub dev_wallet: SystemAccount<'info>,

    #[account(
        mut,
        constraint = burn_wallet.key() == config.burn_pubkey
            @ CopperRushError::PayBurnWalletMismatch,
    )]
    pub burn_wallet: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handler(
    ctx:             Context<PayEntry>,
    run_id:          [u8; 16],
    expected_amount: u64,
) -> Result<()> {
    // ------------------------------------------------------------------
    // Step 1 — pause gate (the canonical economic-intake gate)
    // ------------------------------------------------------------------
    require!(!ctx.accounts.config.paused, CopperRushError::PayPaused);

    // ------------------------------------------------------------------
    // Step 2 — entry-fee validation (race guard against config updates)
    // ------------------------------------------------------------------
    let entry_fee = ctx.accounts.config.entry_fee;
    require!(entry_fee > 0,                       CopperRushError::PayInvalidEntryFee);
    require!(entry_fee == expected_amount,        CopperRushError::PayWrongEntryFee);

    // ------------------------------------------------------------------
    // Step 3 — defensive split BPS sanity (constants should sum to 10_000)
    // ------------------------------------------------------------------
    let bps_sum: u32 = SPLIT_BPS.iter().sum();
    require!(bps_sum == TOTAL_BPS, CopperRushError::PaySplitBpsInvalid);

    // ------------------------------------------------------------------
    // Step 4 — compute splits (player-side dust rule: remainder → daily)
    // ------------------------------------------------------------------
    let split = utils::compute_split(entry_fee)
        .ok_or(CopperRushError::PayArithmeticOverflow)?;

    // Defensive post-condition: sum of shares MUST equal entry_fee.
    let split_total = split
        .daily
        .checked_add(split.weekly).and_then(|x| x.checked_add(split.monthly))
        .and_then(|x| x.checked_add(split.jackpot))
        .and_then(|x| x.checked_add(split.treasury))
        .and_then(|x| x.checked_add(split.dev))
        .and_then(|x| x.checked_add(split.burn))
        .ok_or(CopperRushError::PayArithmeticOverflow)?;
    require!(split_total == entry_fee, CopperRushError::PaySplitMismatch);

    // ------------------------------------------------------------------
    // Step 5 — verify all 4 pools are at their current period
    // (jackpot/manual-rotation skips this; contributions land in the
    //  current jackpot_round_id whatever it is.)
    // ------------------------------------------------------------------
    let now = Clock::get()?.unix_timestamp;
    let period_id_daily   = ctx.accounts.vault_state_daily.open_period_id;
    let period_id_weekly  = ctx.accounts.vault_state_weekly.open_period_id;
    let period_id_monthly = ctx.accounts.vault_state_monthly.open_period_id;
    let period_id_jackpot = ctx.accounts.vault_state_jackpot.open_period_id;

    for vs in [
        &ctx.accounts.vault_state_daily,
        &ctx.accounts.vault_state_weekly,
        &ctx.accounts.vault_state_monthly,
        &ctx.accounts.vault_state_jackpot,
    ] {
        if vs.period_duration_seconds == 0 {
            // manual-rotation pool (jackpot in MVP) — skip period-current check
            continue;
        }
        let current = utils::compute_period_id(
            now,
            vs.epoch_zero,
            vs.period_duration_seconds,
        )
        .ok_or(CopperRushError::PayClockBeforeEpochZero)?;
        require!(
            vs.open_period_id == current,
            CopperRushError::PayStalePeriod,
        );
    }

    // ------------------------------------------------------------------
    // Step 6 — atomic transfers (7 system_program::transfer CPIs).
    // Player is a regular signer; CpiContext::new (no signer seeds).
    // Solana atomicity: any transfer failure rolls back the whole tx.
    // ------------------------------------------------------------------
    let player_info = ctx.accounts.player.to_account_info();
    do_transfer(player_info.clone(), ctx.accounts.vault_daily.to_account_info(),     split.daily)?;
    do_transfer(player_info.clone(), ctx.accounts.vault_weekly.to_account_info(),    split.weekly)?;
    do_transfer(player_info.clone(), ctx.accounts.vault_monthly.to_account_info(),   split.monthly)?;
    do_transfer(player_info.clone(), ctx.accounts.vault_jackpot.to_account_info(),   split.jackpot)?;
    do_transfer(player_info.clone(), ctx.accounts.treasury_wallet.to_account_info(), split.treasury)?;
    do_transfer(player_info.clone(), ctx.accounts.dev_wallet.to_account_info(),      split.dev)?;
    do_transfer(player_info,         ctx.accounts.burn_wallet.to_account_info(),     split.burn)?;

    // ------------------------------------------------------------------
    // Step 7 — update each vault_state's counters (checked arithmetic)
    // ------------------------------------------------------------------
    let (open_collected_after_daily,   lifetime_after_daily)   =
        add_share(&mut ctx.accounts.vault_state_daily,   split.daily)?;
    let (open_collected_after_weekly,  lifetime_after_weekly)  =
        add_share(&mut ctx.accounts.vault_state_weekly,  split.weekly)?;
    let (open_collected_after_monthly, lifetime_after_monthly) =
        add_share(&mut ctx.accounts.vault_state_monthly, split.monthly)?;
    let (open_collected_after_jackpot, lifetime_after_jackpot) =
        add_share(&mut ctx.accounts.vault_state_jackpot, split.jackpot)?;

    // ------------------------------------------------------------------
    // Step 8 — emit EntryPaid (24 fields; full snapshot for indexer)
    // ------------------------------------------------------------------
    emit!(EntryPaid {
        player:                          ctx.accounts.player.key(),
        run_id,
        paid_at:                         now,
        entry_fee,
        rounding_remainder:              split.rounding_remainder,
        share_daily:                     split.daily,
        share_weekly:                    split.weekly,
        share_monthly:                   split.monthly,
        share_jackpot:                   split.jackpot,
        share_treasury:                  split.treasury,
        share_dev:                       split.dev,
        share_burn:                      split.burn,
        period_id_daily,
        period_id_weekly,
        period_id_monthly,
        period_id_jackpot,
        open_collected_after_daily,
        open_collected_after_weekly,
        open_collected_after_monthly,
        open_collected_after_jackpot,
        lifetime_after_daily,
        lifetime_after_weekly,
        lifetime_after_monthly,
        lifetime_after_jackpot,
    });

    Ok(())
}

// -----------------------------------------------------------------------
// Helpers (file-private)
// -----------------------------------------------------------------------

/// CPI helper for one of the 7 transfers from player. Takes raw AccountInfos
/// to avoid Context lifetime variance issues. Player signs via the original
/// Signer<'info> wrapper at the call site — no PDA signing needed for
/// outbound transfers from a regular keypair.
fn do_transfer<'info>(
    from:   AccountInfo<'info>,
    to:     AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    system_program::transfer(
        CpiContext::new(
            system_program::ID,
            system_program::Transfer { from, to },
        ),
        amount,
    )
}

/// Adds `share` to vs.open_period_collected and vs.total_collected_lifetime,
/// returning the post-update values for event emission.
fn add_share<'info>(
    vs:    &mut Account<'info, VaultState>,
    share: u64,
) -> Result<(u64, u64)> {
    let new_collected = vs
        .open_period_collected
        .checked_add(share)
        .ok_or(CopperRushError::PayArithmeticOverflow)?;
    let new_lifetime = vs
        .total_collected_lifetime
        .checked_add(share)
        .ok_or(CopperRushError::PayArithmeticOverflow)?;
    vs.open_period_collected    = new_collected;
    vs.total_collected_lifetime = new_lifetime;
    Ok((new_collected, new_lifetime))
}
