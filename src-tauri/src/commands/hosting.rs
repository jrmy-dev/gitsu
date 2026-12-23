//! Hosting integrations: pull request view and actions, checking a pull request out locally.

use super::repo::{blocking, repo_path_of};
use super::{blocking_write, prompter_for, write_lock};
use crate::providers::api::{Account, Api};
use crate::providers::pull_detail::{self, PrDetail, PrFiles};
use crate::AppState;
use serde::Deserialize;

/// A repository on a connected account, as the UI names it.
#[derive(Debug, Clone, Deserialize)]
pub struct RepoTarget {
    pub provider: String,
    pub host: Option<String>,
    pub owner: String,
    pub name: String,
}

impl RepoTarget {
    pub fn api(&self) -> Result<Api, String> {
        Account::resolve(&self.provider, self.host.as_deref())?.api()
    }
}

#[tauri::command]
pub async fn cmd_pr_detail(target: RepoTarget, number: u32) -> Result<PrDetail, String> {
    pull_detail::detail(&target.api()?, &target.owner, &target.name, number).await
}

#[tauri::command]
pub async fn cmd_pr_files(target: RepoTarget, number: u32) -> Result<PrFiles, String> {
    pull_detail::files(&target.api()?, &target.owner, &target.name, number).await
}

fn non_empty(body: &str) -> Result<&str, String> {
    let b = body.trim();
    if b.is_empty() { Err("Write a comment first".into()) } else { Ok(b) }
}

#[tauri::command]
pub async fn cmd_pr_comment(target: RepoTarget, number: u32, body: String) -> Result<(), String> {
    let api = target.api()?;
    let req = pull_detail::comment_req(&api.account.provider, &target.owner, &target.name, number, non_empty(&body)?)?;
    api.send(&req).await.map(|_| ())
}

#[tauri::command]
pub async fn cmd_pr_reply(target: RepoTarget, number: u32, thread_id: String, body: String) -> Result<(), String> {
    let api = target.api()?;
    let req = pull_detail::reply_req(&api.account.provider, &target.owner, &target.name, number, &thread_id, non_empty(&body)?)?;
    api.send(&req).await.map(|_| ())
}

/// `event`: `approve`, `request_changes` or `comment`.
#[tauri::command]
pub async fn cmd_pr_review(target: RepoTarget, number: u32, event: String, body: Option<String>) -> Result<(), String> {
    let api = target.api()?;
    let reqs = pull_detail::review_reqs(&api.account.provider, &target.owner, &target.name, number, &event, body.as_deref().unwrap_or(""))?;
    pull_detail::run_all(&api, &reqs).await
}

/// Merges unless the head moved past `expected_sha`; `delete_branch` removes the head branch
/// only when the service says it is in this repository and unchanged. Returns a warning when
/// the branch was kept.
#[tauri::command]
pub async fn cmd_pr_merge(target: RepoTarget, number: u32, method: String, delete_branch: bool, expected_sha: Option<String>) -> Result<Option<String>, String> {
    let api = target.api()?;
    pull_detail::merge(&api, &target.owner, &target.name, number, &method, delete_branch, expected_sha.as_deref()).await
}

#[tauri::command]
pub async fn cmd_pr_set_state(target: RepoTarget, number: u32, open: bool) -> Result<(), String> {
    let api = target.api()?;
    let req = pull_detail::state_req(&api.account.provider, &target.owner, &target.name, number, open)?;
    api.send(&req).await.map(|_| ())
}

#[tauri::command]
pub async fn cmd_pr_mark_ready(target: RepoTarget, number: u32) -> Result<(), String> {
    pull_detail::mark_ready(&target.api()?, &target.owner, &target.name, number).await
}

/// Fetches the pull request's head into `local` and checks it out, or opens it in a new
/// worktree at `worktree` (see `pr_checkout::checkout_pr`). Returns the upstream ("" for none).
#[tauri::command]
pub async fn cmd_checkout_pr(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    source: crate::git::pr_checkout::PrSource,
    local: String,
    worktree: Option<String>,
    interactive: Option<bool>,
) -> Result<String, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || {
        crate::git::prompt::with_prompter(prompter, || crate::git::pr_checkout::checkout_pr(&repo_path, &source, &local, worktree.as_deref()))
    })
    .await
}

/// Fetches a pull request's head so it can be shown in the graph and compared with its base.
#[tauri::command]
pub async fn cmd_fetch_pr_head(
    state: tauri::State<'_, AppState>,
    repo_id: String,
    source: crate::git::pr_checkout::PrSource,
    base_sha: Option<String>,
    head_sha: Option<String>,
    interactive: Option<bool>,
) -> Result<crate::git::pr_checkout::PrHeadFetch, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let prompter = prompter_for(interactive);
    blocking_write(write_lock(&repo_path), move || {
        crate::git::prompt::with_prompter(prompter, || crate::git::pr_checkout::fetch_pr_head(&repo_path, &source, base_sha.as_deref(), head_sha.as_deref()))
    })
    .await
}

/// `<number>-<slug>` for a branch made from an issue.
#[tauri::command]
pub async fn cmd_issue_branch_name(number: u32, title: String) -> Result<String, String> {
    blocking(move || Ok(crate::git::pr_checkout::issue_branch_name(number, &title))).await
}

/// Reviewers / assignees, labels and open milestones offered by the creation form.
#[tauri::command]
pub async fn cmd_pr_metadata(target: RepoTarget) -> Result<crate::providers::pulls::RepoMetadata, String> {
    crate::providers::pulls::metadata(&target.api()?, &target.owner, &target.name).await
}

/// Description templates in the working tree (`.github`, `docs`, `.gitlab`).
#[tauri::command]
pub async fn cmd_pr_templates(state: tauri::State<'_, AppState>, repo_id: String) -> Result<Vec<crate::providers::templates::PrTemplate>, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking(move || Ok(crate::providers::templates::discover(std::path::Path::new(&repo_path)))).await
}

/// The pull request of each branch (open, else merged) with CI for open ones; cached, `refresh`
/// after a fetch.
#[tauri::command]
pub async fn cmd_branch_prs(target: RepoTarget, branches: Option<Vec<String>>, refresh: Option<bool>) -> Result<Vec<crate::providers::branch_prs::BranchPr>, String> {
    crate::providers::branch_prs::branch_prs(&target.api()?, &target.owner, &target.name, &branches.unwrap_or_default(), refresh.unwrap_or(false)).await
}

/// Open pull requests and issues of a repository as the service counts them (workspace overview).
#[tauri::command]
pub async fn cmd_open_counts(target: RepoTarget) -> Result<crate::providers::issues::OpenCounts, String> {
    crate::providers::issues::open_counts(&target.api()?, &target.owner, &target.name).await
}

// ── Pipelines (GitHub Actions, GitLab CI) ─────────────────────────────────────

use crate::providers::pipelines::{self, PipelineFilter, PipelineJob, PipelineRun, Workflow};

#[tauri::command]
pub async fn cmd_list_pipelines(target: RepoTarget, filter: PipelineFilter) -> Result<Vec<PipelineRun>, String> {
    pipelines::list(&target.api()?, &target.owner, &target.name, &filter).await
}

#[tauri::command]
pub async fn cmd_pipeline_run(target: RepoTarget, id: u64) -> Result<PipelineRun, String> {
    pipelines::run(&target.api()?, &target.owner, &target.name, id).await
}

#[tauri::command]
pub async fn cmd_pipeline_jobs(target: RepoTarget, id: u64) -> Result<Vec<PipelineJob>, String> {
    pipelines::jobs(&target.api()?, &target.owner, &target.name, id).await
}

#[tauri::command]
pub async fn cmd_pipeline_job_log(target: RepoTarget, job: u64) -> Result<String, String> {
    pipelines::log(&target.api()?, &target.owner, &target.name, job).await
}

/// `action`: `cancel`, `rerun` or `rerun_failed`.
#[tauri::command]
pub async fn cmd_pipeline_action(target: RepoTarget, id: u64, action: String) -> Result<(), String> {
    let api = target.api()?;
    let req = pipelines::run_action_req(&api.account.provider, &target.owner, &target.name, id, &action)?;
    api.send(&req).await.map(|_| ())
}

#[tauri::command]
pub async fn cmd_pipeline_retry_job(target: RepoTarget, job: u64) -> Result<(), String> {
    let api = target.api()?;
    let req = pipelines::retry_job_req(&api.account.provider, &target.owner, &target.name, job)?;
    api.send(&req).await.map(|_| ())
}

#[tauri::command]
pub async fn cmd_pipeline_workflows(target: RepoTarget) -> Result<Vec<Workflow>, String> {
    pipelines::workflows(&target.api()?, &target.owner, &target.name).await
}

/// Starts a run on `git_ref`: the GitHub workflow `workflow` or a GitLab pipeline.
#[tauri::command]
pub async fn cmd_trigger_pipeline(target: RepoTarget, git_ref: String, workflow: Option<u64>) -> Result<(), String> {
    let api = target.api()?;
    let req = pipelines::trigger_req(&api.account.provider, &target.owner, &target.name, &git_ref, workflow)?;
    api.send(&req).await.map(|_| ())
}

// ── Issues ────────────────────────────────────────────────────────────────────

use crate::providers::issues::{self, Issue, IssueDetail, IssueFilter, IssuePage, NewIssue};

/// `page` counts from 1 (the default).
#[tauri::command]
pub async fn cmd_list_issues(target: RepoTarget, filter: IssueFilter, page: Option<u32>) -> Result<IssuePage, String> {
    issues::list(&target.api()?, &target.owner, &target.name, &filter, page.unwrap_or(1)).await
}

#[tauri::command]
pub async fn cmd_issue_detail(target: RepoTarget, number: u32) -> Result<IssueDetail, String> {
    issues::detail(&target.api()?, &target.owner, &target.name, number).await
}

#[tauri::command]
pub async fn cmd_issue_comment(target: RepoTarget, number: u32, body: String) -> Result<(), String> {
    let api = target.api()?;
    let req = issues::comment_req(&api.account.provider, &target.owner, &target.name, number, non_empty(&body)?)?;
    api.send(&req).await.map(|_| ())
}

#[tauri::command]
pub async fn cmd_issue_set_state(target: RepoTarget, number: u32, open: bool) -> Result<(), String> {
    let api = target.api()?;
    let req = issues::state_req(&api.account.provider, &target.owner, &target.name, number, open)?;
    api.send(&req).await.map(|_| ())
}

#[tauri::command]
pub async fn cmd_create_issue(target: RepoTarget, issue: NewIssue) -> Result<Issue, String> {
    issues::create(&target.api()?, &target.owner, &target.name, &issue).await
}

/// Creates `name` from `base` and checks it out, or opens it in a new worktree at `worktree`.
#[tauri::command]
pub async fn cmd_create_issue_branch(state: tauri::State<'_, AppState>, repo_id: String, name: String, base: String, worktree: Option<String>) -> Result<(), String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    blocking_write(write_lock(&repo_path), move || crate::git::pr_checkout::create_issue_branch(&repo_path, name.trim(), base.trim(), worktree.as_deref())).await
}

// ── Launchpad ─────────────────────────────────────────────────────────────────

/// Pull requests and issues that concern one connected account (see `providers::launchpad`).
#[tauri::command]
pub async fn cmd_launchpad(provider: String, host: Option<String>) -> Result<crate::providers::launchpad::Launch, String> {
    use crate::providers::{bitbucket, gitlab, ProviderType};
    let api = Account::resolve(&provider, host.as_deref())?.api()?;
    let me = match api.account.provider {
        ProviderType::GitHub => String::new(),
        ProviderType::GitLab => gitlab::get_user(&api).await?.login,
        ProviderType::Bitbucket => bitbucket::get_user(&api).await?.id,
    };
    crate::providers::launchpad::items(&api, &me).await
}

#[derive(serde::Serialize)]
pub struct RemotesAt {
    pub path: String,
    /// `(name, url)`; empty when the folder is not a repository.
    pub remotes: Vec<(String, String)>,
}

/// Remotes of repositories that are not open in a tab (workspace overview, launchpad filter).
#[tauri::command]
pub async fn cmd_remotes_by_path(paths: Vec<String>) -> Result<Vec<RemotesAt>, String> {
    blocking(move || {
        Ok(paths
            .into_iter()
            .take(500)
            .map(|path| {
                let remotes = crate::git::GitEngine::list_remotes(&path).unwrap_or_default();
                RemotesAt { path, remotes }
            })
            .collect())
    })
    .await
}
