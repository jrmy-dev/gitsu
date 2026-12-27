//! Branches, remotes and tags beyond the basics: remotes, fast-forward, upstream.

use super::repo::{blocking, repo_path_of};
use super::{blocking_write, prompter_for, write_lock};
use crate::git::prompt::with_prompter;
use crate::git::GitEngine;
use crate::error::user_error;
use crate::git::{branches, tags};
use crate::git::remotes::{self, RemoteInfo, RemoteOutcome};
use crate::providers::links;
use crate::AppState;

#[tauri::command]
pub async fn cmd_get_remotes(state: tauri::State<'_, AppState>, repo_id: String) -> Result<Vec<RemoteInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let mut list = remotes::list_remotes(&repo_path).map_err(user_error)?;
        let connected = links::link_hosts(&crate::providers::hosts::load_hosts(), Vec::new());
        flag_hosting(&mut list, &link_hosts(), &connected);
        Ok(list)
    })
    .await
}

/// `link` decides `hosted` (web links); `api` (the connected servers only) decides `api`, on
/// top of the cloud services `parse_remote` always knows.
fn flag_hosting(list: &mut [RemoteInfo], link: &[links::HostingHost], api: &[links::HostingHost]) {
    for r in list {
        r.hosted = links::parse_remote(&r.url, link).is_some();
        r.api = r.hosted && links::parse_remote(&r.url, api).is_some();
    }
}

/// Hosts that get web links: connected self-hosted servers and the link-only ones of the settings.
fn link_hosts() -> Vec<links::HostingHost> {
    let links_only = crate::settings_manager::SettingsManager::load().map(|s| s.hosting_hosts).unwrap_or_default();
    links::link_hosts(&crate::providers::hosts::load_hosts(), links_only)
}

#[tauri::command]
pub async fn cmd_add_remote(state: tauri::State<'_, AppState>, repo_id: String, name: String, url: String, push_url: Option<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || remotes::add_remote(&repo_path, &name, &url, push_url.as_deref()).map_err(user_error)).await
}

/// `pushUrl` empty or absent removes the separate push URL.
#[tauri::command]
pub async fn cmd_edit_remote(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    name: String,
    new_name: String,
    url: String,
    push_url: Option<String>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        remotes::edit_remote(&repo_path, &name, &new_name, &url, push_url.as_deref()).map_err(user_error)
    })
    .await
}

#[tauri::command]
pub async fn cmd_remove_remote(state: tauri::State<'_, AppState>, repo_id: String, name: String) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || remotes::remove_remote(&repo_path, &name).map_err(user_error)).await
}

// ── Branches ──────────────────────────────────────────────────────────────────

/// Fast-forwards local `branch` to `target` (default: its upstream); see
/// `branches::fast_forward_branch`.
#[tauri::command]
pub async fn cmd_fast_forward_branch(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    branch: String,
    target: Option<String>,
) -> Result<branches::FastForwardResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        super::lfs_sync(&repo_path, branches::fast_forward_branch(&repo_path, &branch, target.as_deref()).map_err(user_error))
    })
    .await
}

/// Local branches among `candidates` that `head` is built on, nearest first (stacked pull requests).
#[tauri::command]
pub async fn cmd_stack_ancestors(state: tauri::State<'_, AppState>, repo_id: String, head: String, candidates: Vec<String>) -> Result<Vec<String>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || branches::ancestor_branches(&repo_path, &head, &candidates).map_err(user_error)).await
}

/// `upstream`: "origin/main" (need not be pushed yet); absent removes it.
#[tauri::command]
pub async fn cmd_set_upstream(state: tauri::State<'_, AppState>, repo_id: String, branch: String, upstream: Option<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || branches::set_upstream(&repo_path, &branch, upstream.as_deref()).map_err(user_error)).await
}

/// Remote a branch with no upstream is published to, so Publish follows the user's Git config.
#[tauri::command]
pub async fn cmd_publish_remote(state: tauri::State<'_, AppState>, repo_id: String, branch: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let repo = git2::Repository::open(&repo_path).map_err(user_error)?;
        Ok(publish_remote(&repo, &branch))
    })
    .await
}

/// Git's own push order (pushRemote, pushDefault, then the branch's remote), keeping only
/// remotes that still exist; then the only remote, else "origin".
fn publish_remote(repo: &git2::Repository, branch: &str) -> String {
    let names: Vec<String> = repo.remotes().map(|r| r.iter().flatten().map(str::to_owned).collect()).unwrap_or_default();
    let config = repo.config().ok();
    let get = |key: String| config.as_ref().and_then(|c| c.get_string(&key).ok());
    [format!("branch.{branch}.pushRemote"), "remote.pushDefault".to_owned(), format!("branch.{branch}.remote")]
        .into_iter()
        .filter_map(get)
        .find(|name| names.contains(name))
        .or_else(|| if names.len() == 1 { names.first().cloned() } else { None })
        .unwrap_or_else(|| "origin".to_owned())
}

// ── Push ──────────────────────────────────────────────────────────────────────

/// Pushes `branch` (default: current) to `remote` as `remoteBranch` (default: its upstream
/// name there, else the same name); `setUpstream` tracks it afterwards.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn cmd_push_to(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    branch: Option<String>,
    remote: String,
    remote_branch: Option<String>,
    set_upstream: Option<bool>,
    force: Option<bool>,
    interactive: Option<bool>,
) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || {
        with_prompter(prompter, || {
            GitEngine::push_to(&repo_path, branch.as_deref(), Some(&remote), remote_branch.as_deref(), set_upstream.unwrap_or(false), force.unwrap_or(false))
        })
        .map_err(user_error)
    })
    .await
}

/// Pushes `branch` (default: current) to every remote; one outcome per remote.
#[tauri::command]
pub async fn cmd_push_all_remotes(state: tauri::State<'_, AppState>, repo_id: String, branch: Option<String>, interactive: Option<bool>) -> Result<Vec<RemoteOutcome>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || with_prompter(prompter, || GitEngine::push_all_remotes(&repo_path, branch.as_deref())).map_err(user_error)).await
}

/// What deleting each branch implies (checked out, other worktree, unmerged, remote branch).
#[tauri::command]
pub async fn cmd_branch_delete_info(state: tauri::State<'_, AppState>, repo_id: String, names: Vec<String>) -> Result<Vec<branches::BranchDeleteInfo>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || branches::delete_info(&repo_path, &names).map_err(user_error)).await
}

/// How the local branch of a remote branch differs from it (before checking it out).
#[tauri::command]
pub async fn cmd_remote_checkout_status(state: tauri::State<'_, AppState>, repo_id: String, remote_branch: String) -> Result<branches::RemoteCheckoutStatus, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || branches::remote_checkout_status(&repo_path, &remote_branch).map_err(user_error)).await
}

/// Resets the local branch of `remoteBranch` to it (local commits kept in a backup ref when
/// `allowUnpushed`), then checks it out.
#[tauri::command]
pub async fn cmd_reset_branch_to_remote(state: tauri::State<'_, AppState>, repo_id: String, remote_branch: String, allow_unpushed: bool) -> Result<branches::ResetToRemote, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        let reset = branches::reset_branch_to_remote(&repo_path, &remote_branch, allow_unpushed).map_err(user_error)?;
        let checked_out = GitEngine::checkout(&repo_path, &reset.local).map_err(|e| {
            format!(
                "{} was reset to {}{}, but could not be checked out: {}",
                reset.local,
                remote_branch,
                reset.backup.as_ref().map(|b| format!(" (previous commits kept in {})", b)).unwrap_or_default(),
                user_error(e)
            )
        });
        super::lfs_sync(&repo_path, checked_out.map(|_| reset))
    })
    .await
}

// ── Merge ─────────────────────────────────────────────────────────────────────

/// `git merge --squash <fromBranch>`: stages the combined changes; the user commits.
#[tauri::command]
pub async fn cmd_merge_squash(state: tauri::State<'_, AppState>, repo_id: String, from_branch: String) -> Result<crate::git::SquashResult, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || super::lfs_sync(&repo_path, GitEngine::merge_squash(&repo_path, &from_branch).map_err(user_error))).await
}

// ── Tags ──────────────────────────────────────────────────────────────────────

/// Pushes tag `tag` to `remotes` (absent: every remote); one outcome per remote.
#[tauri::command]
pub async fn cmd_push_tag_remotes(state: tauri::State<'_, AppState>, repo_id: String, tag: String, remotes: Option<Vec<String>>, interactive: Option<bool>) -> Result<Vec<RemoteOutcome>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || with_prompter(prompter, || tags::push_tag_to_remotes(&repo_path, &tag, remotes)).map_err(user_error)).await
}

/// Deletes tag `tag` on `remotes` (absent: every remote); the local tag is kept.
#[tauri::command]
pub async fn cmd_delete_tag_remotes(state: tauri::State<'_, AppState>, repo_id: String, tag: String, remotes: Option<Vec<String>>, interactive: Option<bool>) -> Result<Vec<RemoteOutcome>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || with_prompter(prompter, || tags::delete_tag_on_remotes(&repo_path, &tag, remotes)).map_err(user_error)).await
}

#[tauri::command]
pub async fn cmd_tag_details(state: tauri::State<'_, AppState>, repo_id: String, name: String) -> Result<tags::TagDetails, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || tags::tag_details(&repo_path, &name).map_err(user_error)).await
}

/// Re-creates annotated tag `name` on its target with `message`; `sign` as for `cmd_create_tag`.
#[tauri::command]
pub async fn cmd_edit_tag_message(state: tauri::State<'_, AppState>, repo_id: String, name: String, message: String, sign: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || {
        let sign = sign.or_else(|| crate::repo_prefs::effective(&repo_path).0.gpg_sign_tags.then_some(true));
        tags::edit_tag_message(&repo_path, &name, &message, sign).map_err(user_error)
    })
    .await
}

/// Points tag `name` at `target` (any revision); resolves the commit it pointed at before.
#[tauri::command]
pub async fn cmd_move_tag(state: tauri::State<'_, AppState>, repo_id: String, name: String, target: String) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || tags::move_tag(&repo_path, &name, &target).map_err(user_error)).await
}

/// Which of `remotes` (absent: every remote) have tag `tag`, and where it points there.
#[tauri::command]
pub async fn cmd_probe_remote_tags(state: tauri::State<'_, AppState>, repo_id: String, tag: String, remotes: Option<Vec<String>>, interactive: Option<bool>) -> Result<Vec<tags::RemoteTagState>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || with_prompter(prompter, || tags::probe_remote_tags(&repo_path, &tag, remotes)).map_err(user_error)).await
}

/// Overwrites tag `tag` on `remote` with the local tag, only while the remote still has it at
/// `expected_sha` (the value `cmd_probe_remote_tags` returned): a force push with a lease.
#[tauri::command]
pub async fn cmd_force_push_tag(state: tauri::State<'_, AppState>, repo_id: String, tag: String, remote: String, expected_sha: String, interactive: Option<bool>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || with_prompter(prompter, || tags::force_push_tag_with_lease(&repo_path, &remote, &tag, &expected_sha)).map_err(user_error)).await
}

// ── Hosting links ─────────────────────────────────────────────────────────────

/// Web link to `target` on the hosting service of `remote` (default: the current branch's
/// upstream remote, else `origin`, else the first remote on a known service).
#[tauri::command]
pub async fn cmd_hosting_link(state: tauri::State<'_, AppState>, repo_id: String, target: links::LinkTarget, remote: Option<String>) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || {
        let custom = link_hosts();
        let list = remotes::list_remotes(&repo_path).map_err(user_error)?;
        let repo = git2::Repository::open(&repo_path).map_err(user_error)?;
        let upstream = crate::git::engine::current_branch(&repo)
            .ok()
            .and_then(|(full, _)| repo.branch_upstream_remote(&full).ok())
            .and_then(|b| b.as_str().map(str::to_string));
        let find = |name: &str| list.iter().find(|r| r.name == name);
        let chosen = match &remote {
            Some(name) => Some(find(name).ok_or_else(|| format!("Remote '{}' not found", name))?),
            None => upstream.as_deref().and_then(find).or_else(|| find("origin")),
        };
        let hosted = match chosen {
            Some(r) => links::parse_remote(&r.url, &custom).ok_or_else(|| {
                format!("Remote '{}' is not on GitHub, GitLab or Bitbucket. Connect its self-hosted server, or add it under Web links for other servers, in Settings › Accounts.", r.name)
            })?,
            None => list
                .iter()
                .find_map(|r| links::parse_remote(&r.url, &custom))
                .ok_or("No remote of this repository is on GitHub, GitLab or Bitbucket")?,
        };
        Ok(links::link(&hosted, &target))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use links::{HostKind, HostingHost};

    #[test]
    fn api_flag_needs_a_cloud_service_or_a_connected_server() {
        let remote = |url: &str| RemoteInfo { name: "r".into(), url: url.into(), push_url: None, hosted: false, api: false };
        let mut list = vec![
            remote("https://github.com/aurora-dev/aurora.git"),
            remote("git@bitbucket.org:team/app.git"),
            remote("https://ghe.corp.example/team/app.git"),
            remote("https://links.corp.example/team/app.git"),
            remote("C:/repos/local"),
        ];
        let connected = vec![HostingHost { host: "ghe.corp.example".into(), provider: HostKind::Github }];
        let mut link = connected.clone();
        link.push(HostingHost { host: "links.corp.example".into(), provider: HostKind::Gitlab });
        flag_hosting(&mut list, &link, &connected);
        let flags: Vec<(bool, bool)> = list.iter().map(|r| (r.hosted, r.api)).collect();
        assert_eq!(flags, vec![(true, true), (true, true), (true, true), (true, false), (false, false)]);
    }

    #[test]
    fn publish_remote_follows_the_git_push_order() {
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        // No remote at all: the conventional name.
        assert_eq!(publish_remote(&repo, "feat"), "origin");

        repo.remote("upstream", "https://example.com/a.git").unwrap();
        assert_eq!(publish_remote(&repo, "feat"), "upstream", "the only remote");

        repo.remote("fork", "https://example.com/b.git").unwrap();
        assert_eq!(publish_remote(&repo, "feat"), "origin", "several remotes, none configured");

        let mut config = repo.config().unwrap();
        config.set_str("branch.feat.remote", "upstream").unwrap();
        assert_eq!(publish_remote(&repo, "feat"), "upstream");
        config.set_str("remote.pushDefault", "fork").unwrap();
        assert_eq!(publish_remote(&repo, "feat"), "fork");
        config.set_str("branch.feat.pushRemote", "gone").unwrap();
        assert_eq!(publish_remote(&repo, "feat"), "fork", "a missing remote is skipped");
        config.set_str("branch.feat.pushRemote", "upstream").unwrap();
        assert_eq!(publish_remote(&repo, "feat"), "upstream");
    }
}
