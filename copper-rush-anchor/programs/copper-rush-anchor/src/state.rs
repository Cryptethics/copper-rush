// ============================================================================
// Copper Rush — account layouts
// ============================================================================
// 5 program-owned account types. The 6th referenced PDA is `Vault`, which is
// system-owned and has zero data — it is not represented as a struct here.
// See anchor-program-spec.md §5.

use anchor_lang::prelude::*;

// ----------------------------------------------------------------------------
// Config (singleton). Total: 8 (discriminator) + 202 = 210 bytes.
// ----------------------------------------------------------------------------
#[account]
pub struct Config {
    pub admin:           Pubkey,    // 32
    pub treasury_pubkey: Pubkey,    // 32
    pub dev_pubkey:      Pubkey,    // 32
    pub burn_pubkey:     Pubkey,    // 32
    pub entry_fee:       u64,       //  8
    pub paused:          bool,      //  1
    pub bump:            u8,        //  1
    /// Pubkey::default() means "no pending proposal".
    pub pending_admin:   Pubkey,    // 32
    pub _reserved:       [u8; 32],  // 32
}

impl Config {
    pub const LEN: usize = 32 + 32 + 32 + 32 + 8 + 1 + 1 + 32 + 32; // 202
}

// ----------------------------------------------------------------------------
// VaultState (per pool × 4). Total: 8 + 143 = 151 bytes.
// ----------------------------------------------------------------------------
#[account]
pub struct VaultState {
    pub pool_kind:                 u8,        //  1
    pub bump:                      u8,        //  1
    pub vault_bump:                u8,        //  1
    /// Anchor unix_timestamp for period 0 (set at init_pool).
    /// Irrelevant if `period_duration_seconds == MANUAL_ROTATION_SENTINEL`.
    pub epoch_zero:                i64,       //  8
    /// 0 = MANUAL_ROTATION_SENTINEL (jackpot in MVP).
    pub period_duration_seconds:   u32,       //  4
    /// For jackpot, this is the current jackpot_round_id.
    pub open_period_id:            u64,       //  8
    pub open_period_collected:     u64,       //  8
    /// Sum of unposted PendingSettlement.total_collected for this pool.
    pub awaiting_settlement_total: u64,       //  8
    /// Sum of (Period.total_payout - claimed_so_far) across settled periods.
    pub obligations_lamports:      u64,       //  8
    pub total_collected_lifetime:  u64,       //  8
    pub total_paid_lifetime:       u64,       //  8
    pub last_seal_at:              i64,       //  8
    pub last_settlement_at:        i64,       //  8
    pub _reserved:                 [u8; 64],  // 64
}

impl VaultState {
    pub const LEN: usize = 1 + 1 + 1 + 8 + 4 + 8 + 8 + 8 + 8 + 8 + 8 + 8 + 8 + 64; // 143
}

// ----------------------------------------------------------------------------
// PendingSettlement (per (pool, period), transient). Total: 8 + 90 = 98 bytes.
// Created by seal_period or advance_jackpot_round iff open_period_collected > 0.
// Closed by post_settlement; rent → rent_payer.
// ----------------------------------------------------------------------------
#[account]
pub struct PendingSettlement {
    pub pool_kind:       u8,        //  1
    pub bump:            u8,        //  1
    pub period_id:       u64,       //  8
    /// Frozen at seal time; equals VaultState.open_period_collected at that moment.
    pub total_collected: u64,       //  8
    /// Receives rent on close.
    pub rent_payer:      Pubkey,    // 32
    pub sealed_at:       i64,       //  8
    pub _reserved:       [u8; 32],  // 32
}

impl PendingSettlement {
    pub const LEN: usize = 1 + 1 + 8 + 8 + 32 + 8 + 32; // 90
}

// ----------------------------------------------------------------------------
// Period (per (pool, period), permanent). Total: 8 + 107 = 115 bytes.
// Created by post_settlement. Mutated by claim. Never closed.
// ----------------------------------------------------------------------------
#[account]
pub struct Period {
    pub pool_kind:      u8,        //  1
    pub bump:           u8,        //  1
    pub period_id:      u64,       //  8
    pub merkle_root:    [u8; 32],  // 32
    /// Strict-equal to PendingSettlement.total_collected at post_settlement time.
    pub total_payout:   u64,       //  8
    pub claimed_so_far: u64,       //  8
    pub num_winners:    u32,       //  4
    pub num_claimed:    u32,       //  4
    /// True after post_settlement; never unset.
    pub is_finalized:   bool,      //  1
    pub posted_at:      i64,       //  8
    pub _reserved:      [u8; 32],  // 32
}

impl Period {
    pub const LEN: usize = 1 + 1 + 8 + 32 + 8 + 8 + 4 + 4 + 1 + 8 + 32; // 107
}

// ----------------------------------------------------------------------------
// ClaimMarker (per (period, leaf_index), permanent). Total: 8 + 101 = 109 bytes.
// Existence is the dedupe sentinel — `init` constraint blocks double-claim.
// ----------------------------------------------------------------------------
#[account]
pub struct ClaimMarker {
    pub bump:       u8,        //  1
    /// Period PDA address (full pool/period attribution).
    pub period:     Pubkey,    // 32
    pub winner:     Pubkey,    // 32
    pub leaf_index: u32,       //  4
    pub amount:     u64,       //  8
    pub claimed_at: i64,       //  8
    pub _reserved:  [u8; 16],  // 16
}

impl ClaimMarker {
    pub const LEN: usize = 1 + 32 + 32 + 4 + 8 + 8 + 16; // 101
}
