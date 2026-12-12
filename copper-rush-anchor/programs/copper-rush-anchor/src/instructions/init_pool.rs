// ============================================================================
// init_pool — admin-only. Creates Vault (system-owned PDA) + VaultState
// for a single pool_kind. Called 4× at deploy. See spec §7.2.
// ============================================================================

use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::constants::{
    DAILY_DURATION_SECONDS, MANUAL_ROTATION_SENTINEL, MONTHLY_DURATION_SECONDS, POOL_DAILY,
    POOL_JACKPOT, POOL_MONTHLY, POOL_WEEKLY, SEED_CONFIG, SEED_VAULT, SEED_VS,
    WEEKLY_DURATION_SECONDS,
};
use crate::error::CopperRushError;
use crate::events::PoolInitialized;
use crate::state::{Config, VaultState};

#[derive(Accounts)]
#[instruction(pool_kind: u8)]
pub struct InitPool<'info> {
    /// Admin signs and pays rent for both vault + vault_state.
    #[account(mut)]
    pub admin: Signer<'info>,

    /// Singleton Config — read-only here, used to gate caller.
    #[account(
        seeds = [SEED_CONFIG],
        bump = config.bump,
        constraint = config.admin == admin.key() @ CopperRushError::InitPoolNotAdmin,
    )]
    pub config: Account<'info, Config>,

    /// VaultState PDA — created by Anchor `init`. Per-pool seeds bind
    /// pool_kind into the address; double-init blocked automatically.
    #[account(
        init,
        payer = admin,
        space = 8 + VaultState::LEN,
        seeds = [SEED_VS, &[pool_kind]],
        bump,
    )]
    pub vault_state: Account<'info, VaultState>,

    /// CHECK: System-owned PDA created via CPI in the handler. Address is
    /// verified manually with `find_program_address` in step 3.
    /// Has 0 data — only holds SOL.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<InitPool>, pool_kind: u8) -> Result<()> {
    // ------------------------------------------------------------------
    // Step 1 — validate pool_kind ∈ [0..=3]
    // ------------------------------------------------------------------
    require!(
        pool_kind <= POOL_JACKPOT,
        CopperRushError::InitPoolInvalidPoolKind,
    );

    // ------------------------------------------------------------------
    // Step 2 — resolve duration from compile-time constants
    // ------------------------------------------------------------------
    let duration: u32 = match pool_kind {
        POOL_DAILY   => DAILY_DURATION_SECONDS,
        POOL_WEEKLY  => WEEKLY_DURATION_SECONDS,
        POOL_MONTHLY => MONTHLY_DURATION_SECONDS,
        POOL_JACKPOT => MANUAL_ROTATION_SENTINEL,
        // unreachable — gated by step 1 — but make it explicit for the compiler.
        _ => return err!(CopperRushError::InitPoolInvalidPoolKind),
    };

    // ------------------------------------------------------------------
    // Step 3 — derive vault PDA + verify it does not pre-exist
    // ------------------------------------------------------------------
    let (vault_pda, vault_bump) = Pubkey::find_program_address(
        &[SEED_VAULT, &[pool_kind]],
        ctx.program_id,
    );
    require_keys_eq!(
        vault_pda,
        ctx.accounts.vault.key(),
        CopperRushError::InitPoolPdaMismatch,
    );
    require!(
        ctx.accounts.vault.lamports() == 0
            && ctx.accounts.vault.data_is_empty(),
        CopperRushError::InitPoolVaultAlreadyExists,
    );

    // ------------------------------------------------------------------
    // Step 4 — CPI create_account for vault (system-owned, 0 data)
    // ------------------------------------------------------------------
    let rent_lamports = Rent::get()?.minimum_balance(0);

    let pool_kind_bytes: [u8; 1] = [pool_kind];
    let bump_bytes:      [u8; 1] = [vault_bump];
    let vault_signer_seeds: &[&[u8]] = &[
        SEED_VAULT,
        pool_kind_bytes.as_slice(),
        bump_bytes.as_slice(),
    ];

    // Anchor 1.0: CpiContext::new_with_signer takes Pubkey, not AccountInfo.
    // The actual program AccountInfo is still required in the tx (validated
    // by `system_program: Program<'info, System>` in the accounts struct).
    system_program::create_account(
        CpiContext::new_with_signer(
            system_program::ID,
            system_program::CreateAccount {
                from: ctx.accounts.admin.to_account_info(),
                to:   ctx.accounts.vault.to_account_info(),
            },
            &[vault_signer_seeds],
        ),
        rent_lamports,
        0,                          // 0 bytes of data — vault holds only SOL
        &system_program::ID,        // owner = System Program (system-owned PDA)
    )?;

    // ------------------------------------------------------------------
    // Step 5 — initialize VaultState fields
    // ------------------------------------------------------------------
    let now = Clock::get()?.unix_timestamp;
    let vs = &mut ctx.accounts.vault_state;
    vs.pool_kind                 = pool_kind;
    vs.bump                      = ctx.bumps.vault_state;
    vs.vault_bump                = vault_bump;
    vs.epoch_zero                = now;
    vs.period_duration_seconds   = duration;
    vs.open_period_id            = 0;
    vs.open_period_collected     = 0;
    vs.awaiting_settlement_total = 0;
    vs.obligations_lamports      = 0;
    vs.total_collected_lifetime  = 0;
    vs.total_paid_lifetime       = 0;
    vs.last_seal_at              = 0;       // never sealed yet
    vs.last_settlement_at        = 0;       // never settled yet
    // _reserved is left at zero (Solana zeros newly allocated buffers).

    // ------------------------------------------------------------------
    // Step 6 — emit event
    // ------------------------------------------------------------------
    emit!(PoolInitialized {
        admin:                   ctx.accounts.admin.key(),
        pool_kind,
        vault:                   ctx.accounts.vault.key(),
        vault_state:             ctx.accounts.vault_state.key(),
        epoch_zero:              now,
        period_duration_seconds: duration,
        initialized_at:          now,
    });

    Ok(())
}
