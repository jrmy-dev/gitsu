#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod git;

use commands::*;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            // Pilier 1
            cmd_open_repo,
            cmd_list_commits,
            cmd_get_commit_graph,
            cmd_list_branches,
            cmd_list_tags,
            cmd_list_stashes,
            cmd_get_commit_details,
            // Pilier 2 — Status & Staging
            cmd_get_status,
            cmd_stage_file,
            cmd_unstage_file,
            cmd_discard_changes,
            cmd_stage_hunk,
            cmd_stage_lines,
            // Pilier 2 — Commit
            cmd_create_commit,
            // Pilier 2 — Remotes
            cmd_fetch,
            cmd_pull,
            cmd_push,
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
            // Pilier 2 — Diff & content
            cmd_get_diff,
            cmd_get_file_at_commit,
            // Pilier 2 — Reflog
            cmd_get_reflog,
            cmd_undo_last_operation,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Gitsu");
}
