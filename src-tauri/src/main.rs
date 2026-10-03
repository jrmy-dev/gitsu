#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod commands;
mod error;
mod git;
mod providers;
pub mod repo_manager;
mod settings;
mod settings_manager;
mod terminal;
mod util;
mod workspace;

use commands::*;
use repo_manager::RepoManager;
use std::sync::Mutex;
use tauri::Manager;

use terminal::TerminalManager;

pub struct AppState {
    pub repo_manager: Mutex<RepoManager>,
    pub terminal_manager: TerminalManager,
}

/// Restored tabs start unchecked; validate them and fill in status off the main thread so
/// startup never waits on a slow or unplugged drive. Unavailable folders are flagged `missing`.
fn refresh_restored_repos(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let repos: Vec<(String, String)> = util::lock(&state.repo_manager)
            .list_repos()
            .into_iter()
            .map(|r| (r.id, r.path))
            .collect();
        for (id, path) in repos {
            let status = repo_manager::check_repo(&path);
            let _ = util::lock(&state.repo_manager).apply_check(&id, status);
        }
    });
}

/// Bounded network waits: without them a dead server or stalled connection keeps a
/// fetch / push (and the repository's write lock) busy forever.
fn configure_git_timeouts() {
    // SAFETY: called once at startup, before any libgit2 network operation runs.
    unsafe {
        let _ = git2::opts::set_server_connect_timeout_in_milliseconds(20_000);
        let _ = git2::opts::set_server_timeout_in_milliseconds(120_000);
    }
}

fn main() {
    // Quiet by default; `RUST_LOG=gitsu_app=debug` turns on diagnostics.
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn")),
        )
        .init();

    settings_manager::migrate_legacy_config();
    configure_git_timeouts();

    let app_state = AppState {
        repo_manager: Mutex::new(RepoManager::load_default()),
        terminal_manager: TerminalManager::new(),
    };

    tauri::Builder::default()
        .manage(app_state)
        .setup(|app| {
            refresh_restored_repos(app.handle().clone());
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            // Pilier 1
            cmd_open_repo,
            cmd_list_commits,
            cmd_get_commit_graph,
            cmd_list_branches,
            cmd_list_tags,
            cmd_list_remotes,
            cmd_list_stashes,
            cmd_get_commit_details,
            // Pilier 2 — Status & Staging
            cmd_get_status,
            cmd_stage_file,
            cmd_stage_all,
            cmd_unstage_file,
            cmd_unstage_all,
            cmd_discard_changes,
            cmd_stage_hunk,
            cmd_stage_lines,
            cmd_unstage_hunk,
            cmd_unstage_lines,
            // Pilier 2 — Commit
            cmd_create_commit,
            // Pilier 2 — Remotes
            cmd_fetch,
            cmd_pull,
            cmd_push,
            cmd_delete_remote_branch,
            cmd_cancel_operation,
            // Pilier 2 — Branches
            cmd_create_branch,
            cmd_delete_branch,
            cmd_rename_branch,
            cmd_checkout,
            cmd_merge,
            cmd_rebase,
            // Pilier 2 — Advanced ops
            cmd_cherry_pick,
            cmd_revert,
            cmd_reset,
            // Pilier 2 — Stash
            cmd_stash_create,
            cmd_stash_apply,
            cmd_stash_pop,
            cmd_stash_drop,
            // Pilier 2 — Tags
            cmd_create_tag,
            cmd_delete_tag,
            cmd_push_tags,
            cmd_push_tag,
            cmd_delete_remote_tag,
            // Pilier 2 — Diff & content
            cmd_get_commit_hunks,
            cmd_get_diff,
            cmd_get_workdir_diff,
            cmd_get_file_at_commit,
            // Pilier 2 — Reflog
            cmd_get_reflog,
            cmd_undo_last_operation,
            cmd_describe_undo,
            // Pilier 3 — Conflicts
            cmd_get_conflicts,
            cmd_get_conflict_details,
            cmd_resolve_conflict,
            cmd_mark_conflict_resolved,
            cmd_complete_merge,
            cmd_abort_merge,
            cmd_continue_rebase,
            cmd_abort_rebase,
            cmd_skip_rebase_step,
            cmd_is_in_merge_state,
            cmd_get_merge_head,
            // Pilier 3 — Git Profiles
            cmd_get_profiles,
            cmd_save_profile,
            cmd_delete_profile,
            cmd_apply_profile,
            // Pilier 3 — Providers
            cmd_set_provider_token,
            cmd_get_provider_user,
            cmd_is_provider_authenticated,
            cmd_provider_logout,
            cmd_get_provider_settings_url,
            cmd_list_prs,
            cmd_create_pr,
            cmd_get_commit_status,
            // Pilier 6 — Multi-Repo Workspaces
            cmd_create_workspace,
            cmd_list_workspaces,
            cmd_get_workspace,
            cmd_rename_workspace,
            cmd_delete_workspace,
            cmd_add_repo_to_workspace,
            cmd_remove_repo_from_workspace,
            cmd_get_aggregated_commits,
            cmd_get_workspace_stats,
            // Pilier 4 — AI Superpowers
            cmd_save_ai_settings,
            cmd_get_ai_settings,
            cmd_test_ai_connection,
            cmd_generate_commit_message,
            cmd_generate_pr_summary,
            cmd_generate_changelog,
            cmd_clone,
            // Pilier 7 — Interactive Rebase
            cmd_prepare_rebase,
            cmd_generate_rebase_preview,
            cmd_apply_rebase,
            // Settings
            cmd_get_settings,
            cmd_save_settings,
            cmd_reset_settings,
            // Pilier 8 — Multi-Repo Management
            cmd_register_repo,
            cmd_close_repo,
            cmd_list_open_repos,
            cmd_get_active_repo,
            cmd_set_active_repo,
            cmd_refresh_repo_status,
            cmd_get_repo_info_by_id,
            // Terminal
            cmd_create_terminal,
            cmd_terminal_input,
            cmd_terminal_resize,
            cmd_close_terminal,
            // Worktrees
            cmd_list_worktrees,
            cmd_add_worktree,
            cmd_remove_worktree,
            cmd_prune_worktrees,
            // Submodules
            cmd_list_submodules,
            cmd_init_submodules,
            cmd_update_submodules,
            cmd_sync_submodules,
            // Bisect
            cmd_start_bisect,
            cmd_bisect_good,
            cmd_bisect_bad,
            cmd_bisect_skip,
            cmd_get_bisect_status,
            cmd_get_operation_state,
            cmd_abort_bisect,
            // Blame & semantic search
            cmd_get_blame,
            cmd_semantic_search,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Gitsu")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit) {
                // Shells must not outlive the app.
                app.state::<AppState>().terminal_manager.close_all();
            }
        });
}
