//! Agent sessions: coding agent CLIs started in terminal sessions inside worktrees, and the
//! live status Claude Code reports through hooks.

pub mod cli;
pub mod hooks;
pub mod integrations;
pub mod status;
pub mod worktrees;
