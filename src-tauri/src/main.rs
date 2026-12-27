#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod activity;
mod agents;
mod applog;
mod ai;
mod commands;
mod deeplink;
mod error;
mod git;
mod launcher;
mod library;
mod providers;
mod repo_docs;
pub mod repo_manager;
mod repo_prefs;
mod settings;
mod settings_manager;
mod terminal;
mod updates;
mod tools;
mod util;
mod watcher;
mod wsl;
mod workspace;

use commands::*;
use repo_manager::RepoManager;
use std::sync::Mutex;
use tauri::{Emitter, Manager};

use terminal::TerminalManager;

pub struct AppState {
    pub repo_manager: Mutex<RepoManager>,
    pub terminal_manager: TerminalManager,
    pub watchers: watcher::WatchManager,
    pub launches: launcher::LaunchQueue,
}

/// Emitted with the updated `ManagedRepo` once a restored tab has been checked.
pub const REPO_CHECKED_EVENT: &str = "repo-checked";

/// Restored tabs start unchecked; validate them and fill in status off the main thread so
/// startup never waits on a slow or unplugged drive. Unavailable folders are flagged `missing`.
/// Each result is pushed to the UI as soon as it is known (branch, worktree grouping).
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
            let checked = util::lock(&state.repo_manager).apply_check(&id, status);
            if let Ok(repo) = checked {
                let _ = app.emit(REPO_CHECKED_EVENT, repo);
            }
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

/// Registers the `gitsu://` scheme for this user (installers do it too) and routes links the
/// system hands to the running app (macOS; Windows and Linux pass them as arguments).
fn register_deep_links(app: &tauri::App) {
    use tauri_plugin_deep_link::DeepLinkExt;
    #[cfg(any(windows, target_os = "linux"))]
    if let Err(e) = app.deep_link().register_all() {
        tracing::warn!(error = %e, "cannot register the gitsu:// scheme");
    }
    let handle = app.handle().clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            launcher::handle_link(&handle, url.as_str());
        }
    });
}

fn main() {
    // Quiet by default; `RUST_LOG=gitsu_app=debug` turns on diagnostics.
    // Warnings and errors go to stderr and to the log file shown by "View logs".
    let log_writer = applog::LogWriter::open();
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn")),
        )
        .with_ansi(false)
        .with_writer(move || log_writer.clone())
        .init();

    settings_manager::migrate_legacy_config();
    configure_git_timeouts();

    let context = tauri::generate_context!();
    let updater_key = updates::configured_pubkey(context.config());

    let app_state = AppState {
        repo_manager: Mutex::new(RepoManager::load_default()),
        terminal_manager: TerminalManager::new(),
        watchers: watcher::WatchManager::default(),
        launches: launcher::LaunchQueue::default(),
    };

    let builder = tauri::Builder::default()
        // First plugin: a second `gitsu <path>` hands its command line to this instance and exits.
        .plugin(tauri_plugin_single_instance::init(launcher::handle));
    updates::with_updater(builder, updater_key.as_deref())
        .manage(app_state)
        .manage(updates::Updates { can_install: updater_key.is_some(), pending: Mutex::new(None) })
        .setup(|app| {
            refresh_restored_repos(app.handle().clone());
            register_deep_links(app);
            let cwd = std::env::current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
            launcher::handle(app.handle(), std::env::args().collect(), cwd);
            let handle = app.handle().clone();
            git::hooks::set_sink(Box::new(move |run| {
                let _ = handle.emit("hook-run", run);
            }));
            let handle = app.handle().clone();
            git::prompt::install(Box::new(move |event, payload| {
                let _ = handle.emit(event, payload);
            }));
            let handle = app.handle().clone();
            let terminals = app.state::<AppState>().terminal_manager.clone();
            agents::status::start(handle.clone(), move |id| terminals.contains(id));
            activity::set_sink(Box::new(move |entry| {
                let _ = handle.emit("activity", entry);
            }));
            Ok(())
        })
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            // Pilier 1
            cmd_list_commits,
            cmd_list_branches,
            cmd_list_tags,
            cmd_list_remotes,
            cmd_publish_remote,
            cmd_get_remotes,
            cmd_add_remote,
            cmd_edit_remote,
            cmd_remove_remote,
            cmd_fast_forward_branch,
            cmd_set_upstream,
            cmd_push_to,
            cmd_push_all_remotes,
            cmd_branch_delete_info,
            cmd_remote_checkout_status,
            cmd_reset_branch_to_remote,
            cmd_merge_squash,
            cmd_push_tag_remotes,
            cmd_delete_tag_remotes,
            cmd_tag_details,
            cmd_edit_tag_message,
            cmd_move_tag,
            cmd_probe_remote_tags,
            cmd_force_push_tag,
            cmd_hosting_link,
            cmd_list_stashes,
            cmd_get_commit_details,
            // Pilier 2 — Status & Staging
            cmd_get_status,
            cmd_prepared_commit_message,
            cmd_stage_file,
            cmd_stage_all,
            cmd_unstage_file,
            cmd_unstage_all,
            cmd_discard_changes,
            cmd_stage_files,
            cmd_unstage_files,
            cmd_discard_files,
            cmd_stage_hunk,
            cmd_stage_lines,
            cmd_unstage_hunk,
            cmd_unstage_lines,
            // Pilier 2 — Commit
            cmd_create_commit,
            cmd_get_activity_log,
            cmd_clear_activity_log,
            cmd_lfs_info,
            cmd_lfs_install,
            cmd_lfs_track,
            cmd_lfs_untrack,
            cmd_lfs_run,
            cmd_get_commit_template,
            cmd_list_authors,
            // Pilier 2 — Remotes
            cmd_fetch,
            cmd_pull,
            cmd_push,
            cmd_delete_remote_branch,
            cmd_cancel_operation,
            cmd_answer_credential_request,
            // Pilier 2 — Branches
            cmd_create_branch,
            cmd_delete_branch,
            cmd_rename_branch,
            cmd_checkout,
            cmd_checkout_with_stash,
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
            // Pilier 2 — Diff & content
            cmd_get_commit_hunks,
            cmd_get_diff,
            cmd_get_workdir_diff,
            // Pilier 2 — Reflog
            cmd_get_reflog,
            cmd_undo_last_operation,
            cmd_discard_coverage,
            cmd_describe_undo,
            cmd_describe_redo,
            cmd_redo,
            // Pilier 3 — Conflicts
            cmd_get_conflicts,
            cmd_get_conflict_details,
            cmd_predict_conflicts,
            cmd_predict_branch_conflicts,
            cmd_smart_branch_refs,
            cmd_resolve_conflict,
            cmd_mark_conflict_resolved,
            cmd_complete_merge,
            cmd_abort_merge,
            cmd_continue_rebase,
            cmd_abort_rebase,
            cmd_skip_rebase_step,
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
            cmd_forget_credentials,
            cmd_count_saved_credentials,
            cmd_list_provider_hosts,
            cmd_list_prs,
            cmd_create_pr,
            cmd_get_commit_status,
            // Hosting: pull request view
            cmd_pr_detail,
            cmd_pr_files,
            cmd_pr_comment,
            cmd_pr_reply,
            cmd_pr_review,
            cmd_pr_merge,
            cmd_pr_set_state,
            cmd_pr_mark_ready,
            cmd_checkout_pr,
            cmd_fetch_pr_head,
            cmd_stack_ancestors,
            cmd_list_bitbucket_workspaces,
            cmd_issue_branch_name,
            cmd_pr_metadata,
            cmd_pr_templates,
            cmd_branch_prs,
            cmd_open_counts,
            // Hosting: issues
            cmd_list_pipelines,
            cmd_pipeline_run,
            cmd_pipeline_jobs,
            cmd_pipeline_job_log,
            cmd_pipeline_action,
            cmd_pipeline_retry_job,
            cmd_pipeline_workflows,
            cmd_trigger_pipeline,
            cmd_list_issues,
            cmd_issue_detail,
            cmd_issue_comment,
            cmd_issue_set_state,
            cmd_create_issue,
            cmd_create_issue_branch,
            cmd_launchpad,
            cmd_remotes_by_path,
            // Pilier 6 — Multi-Repo Workspaces
            cmd_create_workspace,
            cmd_list_workspaces,
            cmd_delete_workspace,
            cmd_add_repo_to_workspace,
            cmd_remove_repo_from_workspace,
            // Pilier 4 — AI Superpowers
            cmd_save_ai_settings,
            cmd_get_ai_settings,
            cmd_test_ai_connection,
            cmd_ai_list_models,
            cmd_generate_commit_message,
            cmd_generate_pr_summary,
            cmd_generate_changelog,
            cmd_ai_preview,
            cmd_ai_acknowledge,
            cmd_get_ai_styles,
            cmd_save_ai_styles,
            cmd_ai_explain,
            cmd_ai_cancel,
            cmd_ai_compose_prepare,
            cmd_ai_compose_apply,
            cmd_ai_conflict_suggest,
            cmd_ai_stash_message,
            cmd_clone,
            cmd_cancel_clone,
            // Pilier 7 — Interactive Rebase
            cmd_prepare_rebase,
            cmd_generate_rebase_preview,
            cmd_apply_rebase,
            cmd_get_rebase_progress,
            cmd_plan_rewrite,
            cmd_cherry_pick_sequence,
            cmd_commits_between,
            cmd_export_commit_patches,
            cmd_export_changes_patch,
            cmd_preview_patch,
            cmd_apply_patch,
            // Settings
            cmd_get_settings,
            cmd_save_settings,
            cmd_reset_settings,
            cmd_get_repo_settings,
            cmd_set_repo_settings,
            cmd_list_hidden_repos,
            cmd_take_whats_new,
            cmd_check_for_update,
            cmd_install_update,
            cmd_restart_app,
            cmd_skip_update,
            cmd_remind_update_later,
            cmd_notification_permission,
            cmd_request_notification_permission,
            cmd_notify,
            // Pilier 8 — Multi-Repo Management
            cmd_register_repo,
            cmd_close_repo,
            cmd_list_open_repos,
            cmd_get_active_repo,
            cmd_set_active_repo,
            cmd_refresh_repo_status,
            cmd_set_watched_repos,
            cmd_take_launch_requests,
            // Repository lifecycle
            cmd_init_defaults,
            cmd_init_repository,
            cmd_create_remote_repo,
            cmd_list_provider_repos,
            cmd_publish_repo,
            cmd_fork_repo,
            cmd_fork_ready,
            cmd_scan_project_folders,
            cmd_cancel_scan,
            cmd_repo_summary,
            cmd_fetch_path,
            cmd_pull_ff_path,
            cmd_reveal_path,
            cmd_read_readme,
            cmd_read_logs,
            cmd_open_logs_folder,
            cmd_read_commit_template_file,
            cmd_write_commit_template_file,
            cmd_allowed_signers_info,
            cmd_add_allowed_signer,
            cmd_parse_code_workspace,
            cmd_update_workspace,
            cmd_repo_maintenance,
            cmd_get_git_config,
            cmd_set_git_config,
            cmd_trust_repo_path,
            // Signing and keys
            cmd_list_signing_keys,
            cmd_test_signing,
            cmd_ssh_signing_check,
            cmd_generate_gpg_key,
            cmd_suggest_ssh_key_path,
            cmd_generate_ssh_key,
            cmd_export_public_key,
            cmd_list_account_keys,
            cmd_add_account_key,
            cmd_get_signature_statuses,
            cmd_clear_signature_cache,
            cmd_get_repo_signing_programs,
            cmd_set_repo_signing_programs_trusted,
            cmd_set_repo_alias,
            cmd_list_files,
            // Terminal
            cmd_create_terminal,
            cmd_terminal_input,
            cmd_terminal_resize,
            cmd_close_terminal,
            cmd_open_external_terminal,
            // Agent sessions
            cmd_detect_agents,
            cmd_agent_worktree_cards,
            cmd_create_agent_worktree,
            cmd_get_agent_setup,
            cmd_set_agent_setup,
            cmd_claude_hooks_state,
            cmd_install_claude_hooks,
            cmd_uninstall_claude_hooks,
            cmd_agent_integrations,
            cmd_install_agent_integration,
            cmd_uninstall_agent_integration,
            cmd_agent_statuses,
            // Worktrees
            cmd_list_worktrees,
            cmd_add_worktree,
            cmd_prune_worktrees,
            cmd_add_worktree_at,
            cmd_lock_worktree,
            cmd_unlock_worktree,
            cmd_repair_worktrees,
            cmd_remove_worktree_and_branch,
            // Submodules
            cmd_list_submodules,
            cmd_update_submodules,
            cmd_sync_submodules,
            cmd_add_submodule,
            cmd_remove_submodule,
            cmd_submodule_removal_risks,
            cmd_submodule_pointer_loss,
            cmd_stage_submodule_pointer,
            cmd_discard_submodule_changes,
            cmd_edit_submodule,
            cmd_get_submodule_settings,
            cmd_set_submodule_settings,
            // GitFlow and sparse checkout
            cmd_gitflow_status,
            cmd_gitflow_init,
            cmd_gitflow_start,
            cmd_gitflow_finish,
            cmd_gitflow_continue,
            cmd_gitflow_abort,
            cmd_sparse_status,
            cmd_sparse_set,
            cmd_sparse_reapply,
            cmd_sparse_disable,
            // Bisect
            cmd_start_bisect,
            cmd_bisect_good,
            cmd_bisect_bad,
            cmd_bisect_skip,
            cmd_get_bisect_status,
            cmd_get_operation_state,
            cmd_abort_bisect,
            cmd_bisect_run,
            // Blame & semantic search
            cmd_get_blame,
            // File history, blame and file views
            cmd_file_history,
            cmd_get_file_blame,
            cmd_read_file,
            cmd_read_file_bytes,
            cmd_write_worktree_file,
            // Commit graph
            cmd_graph_commits,
            cmd_graph_locate,
            cmd_graph_search,
            cmd_graph_authors,
            cmd_commit_stats,
            cmd_worktree_wips,
            cmd_semantic_search,
            // Working tree, stash extras and external tools
            cmd_discard_hunk,
            cmd_discard_lines,
            cmd_stage_mode_change,
            cmd_unstage_mode_change,
            cmd_disable_filemode,
            cmd_ignore_plan,
            cmd_ignore_path,
            cmd_create_file,
            cmd_rename_path,
            cmd_delete_path,
            cmd_restore_conflicts,
            cmd_restore_files,
            cmd_resolve_conflicts,
            cmd_mark_conflicts_resolved,
            cmd_resolved_conflict_paths,
            cmd_unresolve_conflicts,
            cmd_stash_paths,
            cmd_rename_stash,
            cmd_stash_files,
            cmd_take_stash_file,
            cmd_stash_apply_check,
            cmd_detect_tools,
            cmd_open_in_editor,
            cmd_open_terminal,
            cmd_reveal_in_file_manager,
            cmd_open_diff_tool,
            cmd_open_merge_tool,
        ])
        .build(context)
        .expect("error while building Gitsu")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit) {
                // Shells must not outlive the app.
                app.state::<AppState>().terminal_manager.close_all();
                git::auth::forget_passphrases();
            }
        });
}
