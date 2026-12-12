// ============================================================================
// Copper Rush — pure helper functions
// ============================================================================
// SHA-256 leaf/node hashing, Merkle proof verification, period_id derivation,
// and entry-fee split computation. All pure functions — no account access.
// See anchor-program-spec.md §1 (hashing rule) and §6.1 (split rule).

use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;

use crate::constants::*;

// ----------------------------------------------------------------------------
// Merkle: leaf hashing
// ----------------------------------------------------------------------------
/// Computes leaf = sha256( [DOMAIN_LEAF] || pool_kind || period_id_le
///                         || winner_32 || amount_le || leaf_index_le ).
/// Uses the on-chain `sol_sha256` syscall (cheap on BPF).
pub fn compute_leaf(
    pool_kind:  u8,
    period_id:  u64,
    winner:     &Pubkey,
    amount:     u64,
    leaf_index: u32,
) -> [u8; 32] {
    let pool_kind_bytes  = [pool_kind];
    let period_id_bytes  = period_id.to_le_bytes();
    let amount_bytes     = amount.to_le_bytes();
    let leaf_index_bytes = leaf_index.to_le_bytes();
    let domain           = [DOMAIN_LEAF];

    hashv(&[
        domain.as_slice(),
        pool_kind_bytes.as_slice(),
        period_id_bytes.as_slice(),
        winner.as_ref(),
        amount_bytes.as_slice(),
        leaf_index_bytes.as_slice(),
    ])
    .to_bytes()
}

// ----------------------------------------------------------------------------
// Merkle: sorted-pair proof verification
// ----------------------------------------------------------------------------
/// Walks the proof from leaf to root using sorted-pair hashing:
///   node = sha256( [DOMAIN_NODE] || min(L,R) || max(L,R) ).
/// Returns true iff the walk produces `root`.
///
/// Caller MUST verify `proof.len() <= MAX_PROOF_LEN` before invoking.
pub fn verify_merkle_proof(
    leaf:  [u8; 32],
    proof: &[[u8; 32]],
    root:  [u8; 32],
) -> bool {
    let mut current = leaf;
    let domain      = [DOMAIN_NODE];

    for sibling in proof {
        let (lo, hi) = if current <= *sibling {
            (current, *sibling)
        } else {
            (*sibling, current)
        };
        current = hashv(&[domain.as_slice(), lo.as_slice(), hi.as_slice()]).to_bytes();
    }

    current == root
}

// ----------------------------------------------------------------------------
// Period ID derivation
// ----------------------------------------------------------------------------
/// Derives the current period_id from Clock for an auto-rotating pool.
/// Returns:
///   - `None` if `duration_seconds == 0` (manual-rotation pool — caller
///     must not invoke this for jackpot)
///   - `None` if `now < epoch_zero` (Clock corruption — caller should
///     surface ClockBeforeEpochZero)
///   - `Some(id)` otherwise.
pub fn compute_period_id(
    now:              i64,
    epoch_zero:       i64,
    duration_seconds: u32,
) -> Option<u64> {
    if duration_seconds == 0 {
        return None;
    }
    let delta_signed = now.checked_sub(epoch_zero)?;
    if delta_signed < 0 {
        return None;
    }
    let delta_u64: u64 = u64::try_from(delta_signed).ok()?;
    Some(delta_u64 / duration_seconds as u64)
}

// ----------------------------------------------------------------------------
// Entry-fee split
// ----------------------------------------------------------------------------
/// Result of [`compute_split`]. `daily` already includes `rounding_remainder`.
pub struct EntryFeeSplit {
    pub daily:    u64,
    pub weekly:   u64,
    pub monthly:  u64,
    pub jackpot:  u64,
    pub treasury: u64,
    pub dev:      u64,
    pub burn:     u64,
    /// 0..=6 lamports; informational mirror — already folded into `daily`.
    pub rounding_remainder: u64,
}

/// Computes the 7-way split per the player-side dust rule.
/// All shares are integer-floor of `entry_fee * SPLIT_BPS[i] / 10_000`,
/// except `daily` which absorbs the residual remainder.
///
/// Returns `None` only on arithmetic overflow (extremely unlikely for any
/// realistic `entry_fee`).
pub fn compute_split(entry_fee: u64) -> Option<EntryFeeSplit> {
    let total_bps = TOTAL_BPS as u64;

    let daily_floor = entry_fee.checked_mul(SPLIT_BPS[SPLIT_IDX_DAILY]    as u64)? / total_bps;
    let weekly      = entry_fee.checked_mul(SPLIT_BPS[SPLIT_IDX_WEEKLY]   as u64)? / total_bps;
    let monthly     = entry_fee.checked_mul(SPLIT_BPS[SPLIT_IDX_MONTHLY]  as u64)? / total_bps;
    let jackpot     = entry_fee.checked_mul(SPLIT_BPS[SPLIT_IDX_JACKPOT]  as u64)? / total_bps;
    let treasury    = entry_fee.checked_mul(SPLIT_BPS[SPLIT_IDX_TREASURY] as u64)? / total_bps;
    let dev         = entry_fee.checked_mul(SPLIT_BPS[SPLIT_IDX_DEV]      as u64)? / total_bps;
    let burn        = entry_fee.checked_mul(SPLIT_BPS[SPLIT_IDX_BURN]     as u64)? / total_bps;

    let sum_floors = daily_floor
        .checked_add(weekly)?
        .checked_add(monthly)?
        .checked_add(jackpot)?
        .checked_add(treasury)?
        .checked_add(dev)?
        .checked_add(burn)?;

    let rounding_remainder = entry_fee.checked_sub(sum_floors)?;
    let daily              = daily_floor.checked_add(rounding_remainder)?;

    Some(EntryFeeSplit {
        daily,
        weekly,
        monthly,
        jackpot,
        treasury,
        dev,
        burn,
        rounding_remainder,
    })
}

// ============================================================================
// Unit tests (host-side; cargo test, not BPF)
// ============================================================================
#[cfg(test)]
mod tests {
    use super::*;

    // --- compute_split ---
    #[test]
    fn split_clean_amount() {
        // 0.01 SOL = 10_000_000 lamports → splits exactly, no remainder
        let s = compute_split(10_000_000).unwrap();
        assert_eq!(s.daily,    5_500_000);
        assert_eq!(s.weekly,           0);
        assert_eq!(s.monthly,          0);
        assert_eq!(s.jackpot,    200_000);
        assert_eq!(s.treasury, 3_300_000);
        assert_eq!(s.dev,        500_000);
        assert_eq!(s.burn,       500_000);
        assert_eq!(s.rounding_remainder, 0);
    }

    #[test]
    fn split_with_remainder_goes_to_daily() {
        // entry_fee = 10_001 → all floors lose <1 lamport each;
        // remainder up to 6 must be folded into daily.
        let s = compute_split(10_001).unwrap();
        let sum = s.daily + s.weekly + s.monthly + s.jackpot
                + s.treasury + s.dev + s.burn;
        assert_eq!(sum, 10_001, "split must sum exactly to entry_fee");
        assert!(s.rounding_remainder <= 6);
        // dust must NOT pollute operator side
        let daily_floor = 10_001u64 * 5500 / 10_000;
        assert_eq!(s.daily, daily_floor + s.rounding_remainder);
    }

    #[test]
    fn split_remainder_bound() {
        // For any entry_fee, remainder is bounded by NUM_SPLITS - 1 = 6.
        for fee in [1u64, 7, 99, 12345, 10_000_001, u64::MAX / 10_000] {
            let s = compute_split(fee).unwrap();
            assert!(s.rounding_remainder <= 6,
                    "remainder {} > 6 for fee {}", s.rounding_remainder, fee);
            let sum = s.daily + s.weekly + s.monthly + s.jackpot
                    + s.treasury + s.dev + s.burn;
            assert_eq!(sum, fee);
        }
    }

    // --- compute_period_id ---
    #[test]
    fn period_id_basic() {
        // epoch_zero = 0, duration = 86_400 (daily), now = 86_400 → period 1
        assert_eq!(compute_period_id(86_400, 0, 86_400), Some(1));
        assert_eq!(compute_period_id(86_399, 0, 86_400), Some(0));
        assert_eq!(compute_period_id(172_800, 0, 86_400), Some(2));
    }

    #[test]
    fn period_id_manual_rotation_returns_none() {
        // duration == 0 ⇒ None (jackpot path)
        assert_eq!(compute_period_id(123_456, 0, 0), None);
    }

    #[test]
    fn period_id_clock_before_epoch_returns_none() {
        assert_eq!(compute_period_id(100, 200, 86_400), None);
    }

    // --- merkle ---
    #[test]
    fn merkle_single_leaf_self_root() {
        // Empty proof: leaf == root
        let leaf = [42u8; 32];
        assert!(verify_merkle_proof(leaf, &[], leaf));
        let other = [43u8; 32];
        assert!(!verify_merkle_proof(leaf, &[], other));
    }

    #[test]
    fn merkle_two_leaves_sorted_pair() {
        // Build root manually: hash([0x01] || min(a,b) || max(a,b))
        let a: [u8; 32] = [1u8; 32];
        let b: [u8; 32] = [2u8; 32];
        let domain = [DOMAIN_NODE];
        let expected_root = hashv(&[domain.as_slice(), a.as_slice(), b.as_slice()]).to_bytes();

        // Proving 'a' with sibling 'b' must yield the root.
        assert!(verify_merkle_proof(a, &[b], expected_root));
        // Proving 'b' with sibling 'a' must also yield the root (commutative).
        assert!(verify_merkle_proof(b, &[a], expected_root));
    }

    #[test]
    fn merkle_invalid_proof_rejected() {
        let leaf  = [1u8; 32];
        let bad   = [9u8; 32];
        let wrong = [7u8; 32];
        assert!(!verify_merkle_proof(leaf, &[bad], wrong));
    }

    // --- compute_leaf ---
    #[test]
    fn leaf_changes_with_each_field() {
        let w = Pubkey::new_unique();
        let base = compute_leaf(0, 1, &w, 100, 0);

        // any change in any field flips the leaf hash
        assert_ne!(base, compute_leaf(1, 1, &w, 100, 0));   // pool_kind
        assert_ne!(base, compute_leaf(0, 2, &w, 100, 0));   // period_id
        assert_ne!(base, compute_leaf(0, 1, &Pubkey::new_unique(), 100, 0)); // winner
        assert_ne!(base, compute_leaf(0, 1, &w, 101, 0));   // amount
        assert_ne!(base, compute_leaf(0, 1, &w, 100, 1));   // leaf_index
    }
}
