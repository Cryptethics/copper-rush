// ============================================================================
// Copper Rush — Anchor program entry point
// ============================================================================
// MVP scope: 4 runtime instructions (pay_entry, seal_period, post_settlement,
// claim) + 6 admin instructions (init_config, init_pool, set_paused,
// update_treasury_addrs, propose_admin/accept_admin, advance_jackpot_round).
//
// Currently only the placeholder `initialize` from the Anchor scaffold is
// wired up — handlers will be implemented in subsequent commits, in the order
// declared in anchor-program-spec.md §10.

pub mod constants;
pub mod error;
pub mod events;
pub mod instructions;
pub mod state;
pub mod utils;

use anchor_lang::prelude::*;

pub use constants::*;
pub use events::*;
pub use instructions::*;
pub use state::*;
// Note: `utils` is intentionally NOT re-exported. Helpers are referenced
// fully-qualified (`utils::compute_split`, etc.) from instruction handlers.

declare_id!("EdYmMfzFidw4epQkBBiEP3bzJLYRGbKe6uqUuqq1Ggsg");

#[program]
pub mod copper_rush_anchor {
    use super::*;

    /// Bootstrap the program. Gated by program upgrade authority.
    /// See anchor-program-spec.md §7.1.
    pub fn init_config(
        ctx:             Context<InitConfig>,
        admin:           Pubkey,
        treasury_pubkey: Pubkey,
        dev_pubkey:      Pubkey,
        burn_pubkey:     Pubkey,
        entry_fee:       u64,
    ) -> Result<()> {
        init_config::handler(ctx, admin, treasury_pubkey, dev_pubkey, burn_pubkey, entry_fee)
    }

    /// Create Vault + VaultState for one pool. Admin-only.
    /// Called 4× at deploy (POOL_DAILY, POOL_WEEKLY, POOL_MONTHLY, POOL_JACKPOT).
    /// See anchor-program-spec.md §7.2.
    pub fn init_pool(ctx: Context<InitPool>, pool_kind: u8) -> Result<()> {
        init_pool::handler(ctx, pool_kind)
    }

    /// Publish a settled period: create Period PDA from PendingSettlement,
    /// commit Merkle root, move accounting from awaiting to obligations,
    /// close pending and refund its rent. Admin-only.
    /// See anchor-program-spec.md §6.3.
    pub fn post_settlement(
        ctx:          Context<PostSettlement>,
        pool_kind:    u8,
        period_id:    u64,
        merkle_root:  [u8; 32],
        total_payout: u64,
        num_winners:  u32,
    ) -> Result<()> {
        post_settlement::handler(
            ctx,
            pool_kind,
            period_id,
            merkle_root,
            total_payout,
            num_winners,
        )
    }

    /// Winner-signed payout. Verifies SHA-256 sorted-pair Merkle proof
    /// against `period.merkle_root`, increments period + vault counters,
    /// and transfers `amount` lamports from the system-owned Vault PDA
    /// to the winner via `system_program::transfer` + invoke_signed.
    /// Pause-immune (Rule 5). See anchor-program-spec.md §6.4.
    pub fn claim(
        ctx:        Context<Claim>,
        pool_kind:  u8,
        period_id:  u64,
        leaf_index: u32,
        amount:     u64,
        proof:      Vec<[u8; 32]>,
    ) -> Result<()> {
        claim::handler(ctx, pool_kind, period_id, leaf_index, amount, proof)
    }

    /// Permissionless: closes an expired open period for an auto-rotating
    /// pool (daily/weekly/monthly). If the period had any contribution,
    /// creates a PendingSettlement (rent paid by caller, refunded later
    /// when post_settlement closes it). If empty, no account is born.
    /// Pause-immune. See anchor-program-spec.md §6.2.
    pub fn seal_period(
        ctx:                     Context<SealPeriod>,
        pool_kind:               u8,
        expected_open_period_id: u64,
    ) -> Result<()> {
        seal_period::handler(ctx, pool_kind, expected_open_period_id)
    }

    /// Sole inbound path for SOL into the program. Splits `entry_fee`
    /// across 4 reward vaults (35/25/5/5%) and 3 operator wallets
    /// (20/5/5%) atomically. Rounding remainder (≤6 lamports) folds into
    /// daily — never to operator side. THIS IS THE ONLY INSTRUCTION
    /// gated by `config.paused`. See anchor-program-spec.md §6.1.
    pub fn pay_entry(
        ctx:             Context<PayEntry>,
        run_id:          [u8; 16],
        expected_amount: u64,
    ) -> Result<()> {
        pay_entry::handler(ctx, run_id, expected_amount)
    }

    /// Admin-only toggle of `config.paused`. Idempotent.
    /// See anchor-program-spec.md §7.3.
    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        set_paused::handler(ctx, paused)
    }

    /// Admin-only. Replaces all 3 operator wallet pubkeys atomically.
    /// Validates non-zero and pairwise distinct.
    /// See anchor-program-spec.md §7.4.
    pub fn update_treasury_addrs(
        ctx:          Context<UpdateTreasuryAddrs>,
        new_treasury: Pubkey,
        new_dev:      Pubkey,
        new_burn:     Pubkey,
    ) -> Result<()> {
        update_treasury_addrs::handler(ctx, new_treasury, new_dev, new_burn)
    }

    /// Admin-only first half of 2-step admin transfer. Sets pending_admin.
    /// `new_admin == Pubkey::default()` cancels a pending proposal.
    /// See anchor-program-spec.md §7.5a.
    pub fn propose_admin(ctx: Context<ProposeAdmin>, new_admin: Pubkey) -> Result<()> {
        propose_admin::handler(ctx, new_admin)
    }

    /// Second half of 2-step admin transfer. Pending admin signs to take
    /// over. Atomic: old admin revoked + new admin established in same tx.
    /// See anchor-program-spec.md §7.5b.
    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        accept_admin::handler(ctx)
    }

    /// Admin-only manual-rotation analog of seal_period for the jackpot pool.
    /// Closes the current jackpot round, creates PendingSettlement (rent
    /// paid by admin), advances open_period_id by 1, opens the next round.
    /// Empty rounds are rejected — admin must wait for at least 1 contribution.
    /// Pause-immune. See anchor-program-spec.md §7.6.
    pub fn advance_jackpot_round(
        ctx:               Context<AdvanceJackpotRound>,
        expected_round_id: u64,
    ) -> Result<()> {
        advance_jackpot_round::handler(ctx, expected_round_id)
    }
}
