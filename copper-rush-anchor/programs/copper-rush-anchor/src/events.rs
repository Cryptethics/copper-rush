// ============================================================================
// Copper Rush — events
// ============================================================================
// All program-emitted events. Indexers (e.g. prize-pool.html) read these to
// reconstruct lifetime totals and per-period progress without follow-up RPCs.
// See anchor-program-spec.md §6 and §7.

use anchor_lang::prelude::*;

// ----------------------------------------------------------------------------
// pay_entry
// ----------------------------------------------------------------------------
#[event]
pub struct EntryPaid {
    pub player:    Pubkey,
    pub run_id:    [u8; 16],
    pub paid_at:   i64,
    pub entry_fee: u64,

    /// 0..=6 lamports; INCLUDED inside `share_daily`. Dust is attributed to
    /// the player side (daily pool), never to operator side.
    pub rounding_remainder: u64,

    pub share_daily:    u64, // = floor(entry_fee * 3500 / 10_000) + rounding_remainder
    pub share_weekly:   u64,
    pub share_monthly:  u64,
    pub share_jackpot:  u64,
    pub share_treasury: u64,
    pub share_dev:      u64,
    pub share_burn:     u64,

    pub period_id_daily:   u64,
    pub period_id_weekly:  u64,
    pub period_id_monthly: u64,
    /// For jackpot, this is the current jackpot_round_id.
    pub period_id_jackpot: u64,

    pub open_collected_after_daily:   u64,
    pub open_collected_after_weekly:  u64,
    pub open_collected_after_monthly: u64,
    pub open_collected_after_jackpot: u64,

    pub lifetime_after_daily:   u64,
    pub lifetime_after_weekly:  u64,
    pub lifetime_after_monthly: u64,
    pub lifetime_after_jackpot: u64,
}

// ----------------------------------------------------------------------------
// seal_period
// ----------------------------------------------------------------------------
#[event]
pub struct PeriodSealed {
    pub caller:                  Pubkey,
    pub pool_kind:               u8,
    pub sealed_period_id:        u64,
    /// 0 in branch B (empty period).
    pub sealed_period_collected: u64,
    /// None in branch B.
    pub pending_settlement:      Option<Pubkey>,
    /// 0 in branch B.
    pub rent_paid_by_caller:     u64,
    /// = current_period_id derived from Clock.
    pub new_open_period_id:      u64,
    /// = new_open_period_id - sealed_period_id - 1; nonzero iff late seal.
    pub skipped_empty_periods:   u32,
    pub vault_awaiting_after:    u64,
    pub vault_obligations_after: u64,
    pub sealed_at:               i64,
}

// ----------------------------------------------------------------------------
// post_settlement
// ----------------------------------------------------------------------------
#[event]
pub struct SettlementPosted {
    pub admin:                   Pubkey,
    /// Address of the newly-created Period PDA.
    pub period:                  Pubkey,
    pub pool_kind:               u8,
    pub period_id:               u64,
    pub merkle_root:             [u8; 32],
    pub total_payout:            u64,
    pub num_winners:             u32,
    pub vault_awaiting_after:    u64,
    pub vault_obligations_after: u64,
    pub rent_payer:              Pubkey,
    /// Lamports moved out of pending_settlement on close.
    pub rent_returned_lamports:  u64,
    pub posted_at:               i64,
}

// ----------------------------------------------------------------------------
// claim
// ----------------------------------------------------------------------------
#[event]
pub struct ClaimEvent {
    pub winner:                      Pubkey,
    /// Period PDA address.
    pub period:                      Pubkey,
    pub pool_kind:                   u8,
    pub period_id:                   u64,
    pub leaf_index:                  u32,
    pub amount:                      u64,
    pub period_claimed_so_far_after: u64,
    pub period_num_claimed_after:    u32,
    pub period_total_payout:         u64,
    pub vault_obligations_after:     u64,
    pub vault_total_paid_lifetime:   u64,
    pub timestamp:                   i64,
}

// ----------------------------------------------------------------------------
// init_config
// ----------------------------------------------------------------------------
#[event]
pub struct ConfigInitialized {
    pub payer:           Pubkey,
    pub admin:           Pubkey,
    pub treasury_pubkey: Pubkey,
    pub dev_pubkey:      Pubkey,
    pub burn_pubkey:     Pubkey,
    pub entry_fee:       u64,
    pub initialized_at:  i64,
}

// ----------------------------------------------------------------------------
// init_pool
// ----------------------------------------------------------------------------
#[event]
pub struct PoolInitialized {
    pub admin:                   Pubkey,
    pub pool_kind:               u8,
    pub vault:                   Pubkey,
    pub vault_state:             Pubkey,
    pub epoch_zero:              i64,
    /// 0 = MANUAL_ROTATION_SENTINEL (jackpot).
    pub period_duration_seconds: u32,
    pub initialized_at:          i64,
}

// ----------------------------------------------------------------------------
// set_paused
// ----------------------------------------------------------------------------
#[event]
pub struct PauseToggled {
    pub admin:      Pubkey,
    pub was_paused: bool,
    pub now_paused: bool,
    pub toggled_at: i64,
}

// ----------------------------------------------------------------------------
// update_treasury_addrs
// ----------------------------------------------------------------------------
#[event]
pub struct OperatorAddrsUpdated {
    pub admin:        Pubkey,
    pub old_treasury: Pubkey,
    pub new_treasury: Pubkey,
    pub old_dev:      Pubkey,
    pub new_dev:      Pubkey,
    pub old_burn:     Pubkey,
    pub new_burn:     Pubkey,
    pub updated_at:   i64,
}

// ----------------------------------------------------------------------------
// propose_admin
// ----------------------------------------------------------------------------
#[event]
pub struct AdminProposed {
    pub admin:        Pubkey,
    /// Pubkey::default() if no prior pending proposal.
    pub old_pending:  Pubkey,
    /// Pubkey::default() if this call cancels a proposal.
    pub new_pending:  Pubkey,
    pub proposed_at:  i64,
}

// ----------------------------------------------------------------------------
// accept_admin
// ----------------------------------------------------------------------------
#[event]
pub struct AdminTransferred {
    pub old_admin:   Pubkey,
    pub new_admin:   Pubkey,
    pub accepted_at: i64,
}

// ----------------------------------------------------------------------------
// advance_jackpot_round
// ----------------------------------------------------------------------------
#[event]
pub struct JackpotRoundAdvanced {
    pub admin:                   Pubkey,
    pub sealed_round_id:         u64,
    pub sealed_round_collected:  u64,
    pub pending_settlement:      Pubkey,
    pub rent_paid_by_admin:      u64,
    /// = sealed_round_id + 1.
    pub new_open_round_id:       u64,
    pub vault_awaiting_after:    u64,
    pub vault_obligations_after: u64,
    pub sealed_at:               i64,
}
