// Glob re-exports are required so the `#[program]` macro can find each
// instruction's auto-generated `__client_accounts_*` module at the crate
// root. Every handler function is named `handler`, which produces an
// ambiguous_glob_reexports warning — suppressed here because the resolution
// is only ever done via fully-qualified `<module>::handler` paths from
// lib.rs, never via the bare name.
#![allow(ambiguous_glob_reexports)]

pub mod accept_admin;
pub mod advance_jackpot_round;
pub mod claim;
pub mod init_config;
pub mod init_pool;
pub mod pay_entry;
pub mod post_settlement;
pub mod propose_admin;
pub mod seal_period;
pub mod set_paused;
pub mod update_treasury_addrs;

pub use accept_admin::*;
pub use advance_jackpot_round::*;
pub use claim::*;
pub use init_config::*;
pub use init_pool::*;
pub use pay_entry::*;
pub use post_settlement::*;
pub use propose_admin::*;
pub use seal_period::*;
pub use set_paused::*;
pub use update_treasury_addrs::*;
