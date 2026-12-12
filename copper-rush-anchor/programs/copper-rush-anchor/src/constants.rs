// ============================================================================
// Copper Rush — program constants
// ============================================================================
// All values pinned at compile time. Splits and pool durations are NOT in
// Config — admin cannot redirect funds without a visible program upgrade.
// See anchor-program-spec.md §3.

// ----------------------------------------------------------------------------
// Pool kinds
// ----------------------------------------------------------------------------
pub const POOL_DAILY:   u8    = 0;
pub const POOL_WEEKLY:  u8    = 1;
pub const POOL_MONTHLY: u8    = 2;
pub const POOL_JACKPOT: u8    = 3;
pub const NUM_POOLS:    usize = 4;

// ----------------------------------------------------------------------------
// Merkle tree parameters
// ----------------------------------------------------------------------------
pub const MAX_PROOF_LEN: usize = 24;     // ≤ 2^24 winners per period
pub const DOMAIN_LEAF:   u8    = 0x00;   // leaf hash domain separator
pub const DOMAIN_NODE:   u8    = 0x01;   // internal node domain separator (sorted-pair)

// ----------------------------------------------------------------------------
// Entry-fee split (basis points, MUST sum to TOTAL_BPS)
// Order: [daily, weekly, monthly, jackpot, treasury, dev, burn]
// ----------------------------------------------------------------------------
pub const SPLIT_BPS: [u32; 7] = [5500, 0, 0, 200, 3300, 500, 500];
pub const TOTAL_BPS: u32      = 10_000;

// Indices into SPLIT_BPS, mirrored against pay_entry's transfer order.
pub const SPLIT_IDX_DAILY:    usize = 0;
pub const SPLIT_IDX_WEEKLY:   usize = 1;
pub const SPLIT_IDX_MONTHLY:  usize = 2;
pub const SPLIT_IDX_JACKPOT:  usize = 3;
pub const SPLIT_IDX_TREASURY: usize = 4;
pub const SPLIT_IDX_DEV:      usize = 5;
pub const SPLIT_IDX_BURN:     usize = 6;

// ----------------------------------------------------------------------------
// Pool durations (seconds). Three pools auto-rotate; jackpot is manual.
// ----------------------------------------------------------------------------
pub const DAILY_DURATION_SECONDS:   u32 =     86_400;   // 1 day
pub const WEEKLY_DURATION_SECONDS:  u32 =    604_800;   // 7 days
pub const MONTHLY_DURATION_SECONDS: u32 =  2_592_000;   // 30 days

/// Sentinel value for `VaultState.period_duration_seconds` indicating that
/// the pool uses MANUAL rotation (jackpot in MVP). When this is set:
///   - `seal_period` rejects with `ManualRotationOnly`
///   - `pay_entry` skips the `open_period_id == current_period_id` check
///   - `open_period_id` advances only via `advance_jackpot_round` (admin)
pub const MANUAL_ROTATION_SENTINEL: u32 = 0;

// ----------------------------------------------------------------------------
// PDA seed prefixes
// ----------------------------------------------------------------------------
pub const SEED_CONFIG:  &[u8] = b"config";
pub const SEED_VAULT:   &[u8] = b"vault";
pub const SEED_VS:      &[u8] = b"vault_state";
pub const SEED_PENDING: &[u8] = b"pending";
pub const SEED_PERIOD:  &[u8] = b"period";
pub const SEED_CLAIM:   &[u8] = b"claim";
