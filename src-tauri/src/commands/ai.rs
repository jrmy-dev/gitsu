//! AI features beyond commit messages: explain, compose commits, conflict suggestions,
//! stash messages, style presets, and the summary of what is sent before first use.
//!
//! Every request is built by `build` (blocking git work): the prompt, the files it carries,
//! the secret-looking files left out. The preview command shows that summary without
//! calling the provider; the AI commands send exactly what it describes.

use serde::{Deserialize, Serialize};
use tauri::Emitter;

use super::{blocking, blocking_write, repo_path_of, write_lock};
use crate::ai::{
    cache as ai_cache,
    client::AIClient,
    compose::{compose_output_tokens, compose_prompt, parse_compose_answer, ProposedGroup},
    config::{load_config, resolve_key, AIConfigFile},
    conflict::{conflict_prompt, parse_conflict_answer, parse_conflicts, ConflictHunk, HunkSuggestion},
    prompts::{explain_prompt, fit, stash_prompt},
    secrets,
    styles::{self, AIStyles},
};
use crate::error::user_error;
use crate::git::compose::{ComposeOutcome, ComposeSnapshot, ComposeSource, GroupSpec};
use crate::git::engine::resolve_commit;
use crate::git::GitEngine;

const MAX_EXPLAIN_COMMITS: usize = 30;
const MAX_BRANCH_COMMITS: usize = 50;

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ExplainTarget {
    Commits { shas: Vec<String> },
    Stash { index: usize },
    /// `scope`: "staged" | "unstaged" | "all" (default).
    Working { scope: Option<String> },
    /// Compared with `base`, else the repository's main branch, else its upstream.
    Branch { name: String, base: Option<String> },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "feature", rename_all = "lowercase")]
pub enum AiRequest {
    /// `template`: the composer's (else the saved one).
    Commit { template: Option<String> },
    Pr { base_sha: String, head_sha: String },
    Explain { target: ExplainTarget },
    Compose { source: ComposeSource },
    Stash,
    Conflict { path: String, content: Option<String> },
}

impl AiRequest {
    fn feature(&self) -> &'static str {
        match self {
            AiRequest::Commit { .. } => "commit",
            AiRequest::Pr { .. } => "pr",
            AiRequest::Explain { .. } => "explain",
            AiRequest::Compose { .. } => "compose",
            AiRequest::Stash => "stash",
            AiRequest::Conflict { .. } => "conflict",
        }
    }
}

/// A request ready to send.
#[derive(Default)]
pub struct Payload {
    system: String,
    user: String,
    files: Vec<String>,
    excluded: Vec<String>,
    truncated: bool,
    snapshot: Option<ComposeSnapshot>,
    hunks: Vec<ConflictHunk>,
    /// Repository the request reads (for attribute lookups).
    repo_path: String,
}

impl Payload {
    /// (system, user).
    pub fn into_prompt(self) -> (String, String) {
        (self.system, self.user)
    }
}

#[derive(Debug, Serialize)]
pub struct PayloadSummary {
    pub feature: String,
    pub files: usize,
    /// The first file names (the list can be long).
    pub file_names: Vec<String>,
    pub bytes: usize,
    pub excluded: Vec<String>,
    pub truncated: bool,
    pub provider: String,
    pub model: String,
    pub endpoint: String,
    pub acknowledged: bool,
}

fn config() -> Result<AIConfigFile, String> {
    load_config().ok_or_else(|| "AI not configured: open Settings › AI first".to_string())
}

fn branch_name(repo: &git2::Repository) -> Option<String> {
    repo.head().ok().filter(|h| h.is_branch()).and_then(|h| h.shorthand().map(str::to_string))
}

/// Patch text of a diff, stopping once `limit` bytes are collected.
fn patch_text(diff: &git2::Diff<'_>, limit: usize) -> String {
    let mut out: Vec<u8> = Vec::new();
    let _ = diff.print(git2::DiffFormat::Patch, |_, _, line| {
        if matches!(line.origin(), '+' | '-' | ' ') {
            out.push(line.origin() as u8);
        }
        out.extend_from_slice(line.content());
        out.len() < limit
    });
    String::from_utf8_lossy(&out).into_owned()
}

fn diff_opts() -> git2::DiffOptions {
    let mut o = git2::DiffOptions::new();
    o.ignore_submodules(true);
    o
}

/// Adds a filtered patch to `p` and returns its text.
/// Files with a filter driver (git-crypt, LFS…) are never sent: the work tree may hold
/// the decrypted text of an encrypted file.
fn has_filter_driver(repo: Option<&git2::Repository>, path: &str) -> bool {
    repo.is_some_and(|r| crate::git::lfs::filter_driver(r, path).is_some())
}

fn take_patch(p: &mut Payload, patch: &str) -> String {
    let repo = git2::Repository::open(&p.repo_path).ok();
    let f = secrets::filter_patch_with(patch, |path| has_filter_driver(repo.as_ref(), path));
    for file in f.files {
        if !p.files.contains(&file) {
            p.files.push(file);
        }
    }
    for file in f.excluded {
        if !p.excluded.contains(&file) {
            p.excluded.push(file);
        }
    }
    f.text
}

fn commit_header(c: &git2::Commit<'_>) -> String {
    let when = chrono_like(c.time().seconds());
    format!(
        "Commit {} by {} ({})\n{}\n",
        crate::git::engine::short_sha(c.id()),
        c.author().name().unwrap_or("?"),
        when,
        c.message().unwrap_or("").trim_end()
    )
}

/// `YYYY-MM-DD` of a Unix time (UTC), without a date library.
fn chrono_like(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

fn commit_diff(repo: &git2::Repository, c: &git2::Commit<'_>, limit: usize) -> Result<String, String> {
    let parent_tree = c.parent(0).ok().map(|p| p.tree()).transpose().map_err(|e| e.to_string())?;
    let diff = repo
        .diff_tree_to_tree(parent_tree.as_ref(), Some(&c.tree().map_err(|e| e.to_string())?), Some(&mut diff_opts()))
        .map_err(|e| e.to_string())?;
    Ok(patch_text(&diff, limit))
}

fn stash_message(repo: &mut git2::Repository, index: usize) -> Option<String> {
    let mut msg = None;
    let _ = repo.stash_foreach(|i, m, _| {
        if i == index {
            msg = Some(m.to_string());
        }
        true
    });
    msg
}

/// The base a branch is explained against, and how it was chosen.
fn branch_base<'r>(repo: &'r git2::Repository, tip: git2::Oid, name: &str, base: Option<&str>) -> Result<(git2::Commit<'r>, String), String> {
    if let Some(b) = base.filter(|b| !b.trim().is_empty()) {
        return Ok((resolve_commit(repo, b).map_err(user_error)?, b.to_string()));
    }
    let mut candidates: Vec<String> = Vec::new();
    if let Ok(r) = repo.find_reference("refs/remotes/origin/HEAD") {
        if let Some(t) = r.symbolic_target() {
            candidates.push(t.trim_start_matches("refs/remotes/").to_string());
        }
    }
    let configured = crate::settings_manager::SettingsManager::load().map(|s| s.default_branch).unwrap_or_default();
    for c in [configured.as_str(), "main", "master", "origin/main", "origin/master", "develop"] {
        if !c.is_empty() {
            candidates.push(c.to_string());
        }
    }
    let local = repo.find_branch(name, git2::BranchType::Local).ok();
    if let Some(up) = local.as_ref().and_then(|b| b.upstream().ok()).and_then(|u| u.name().ok().flatten().map(str::to_string)) {
        candidates.push(up);
    }
    for c in candidates {
        if c == name {
            continue;
        }
        let Ok(commit) = resolve_commit(repo, &c) else { continue };
        if commit.id() == tip {
            continue;
        }
        match repo.merge_base(commit.id(), tip) {
            Ok(mb) if mb != tip => return Ok((commit, c)),
            _ => continue,
        }
    }
    Err(format!("{name} has no commits of its own compared with its base or upstream"))
}

/// Raw patch read for a prompt, in multiples of the character budget: secret files are
/// removed after reading and the prompt builders shorten the rest.
const RAW_PATCH_FACTOR: usize = 4;

fn build_explain(repo_path: &str, target: &ExplainTarget, budget: usize, p: &mut Payload) -> Result<String, String> {
    let mut repo = git2::Repository::open(repo_path).map_err(|e| e.to_string())?;
    let limit = budget * 2;
    let (subject, content) = match target {
        ExplainTarget::Commits { shas } => {
            if shas.is_empty() {
                return Err("No commit selected".to_string());
            }
            let shas = &shas[..shas.len().min(MAX_EXPLAIN_COMMITS)];
            let share = (budget / shas.len()).max(800);
            let mut parts = Vec::new();
            for s in shas {
                let c = resolve_commit(&repo, s).map_err(user_error)?;
                let diff = take_patch(p, &commit_diff(&repo, &c, share * 2)?);
                let (diff, cut) = fit(&diff, share);
                p.truncated |= cut;
                parts.push(format!("{}\n{}", commit_header(&c), diff));
            }
            let subject = if shas.len() == 1 {
                format!("commit {}", crate::util::truncate_str(&shas[0], 10))
            } else {
                format!("these {} commits together (what they change as a whole)", shas.len())
            };
            (subject, parts.join("\n---\n"))
        }
        ExplainTarget::Stash { index } => {
            let msg = stash_message(&mut repo, *index).unwrap_or_default();
            let (patch, cut) = crate::git::patches::stash_patch_for_ai(repo_path, *index, budget * RAW_PATCH_FACTOR).map_err(user_error)?;
            p.truncated |= cut;
            let diff = take_patch(p, &patch);
            (format!("the stash stash@{{{index}}}"), format!("Stash message: {msg}\n\n{diff}"))
        }
        ExplainTarget::Working { scope } => {
            let scope = scope.as_deref().unwrap_or("all");
            let (patch, cut) = crate::git::patches::working_patch_for_ai(repo_path, scope, budget * RAW_PATCH_FACTOR).map_err(user_error)?;
            p.truncated |= cut;
            let diff = take_patch(p, &patch);
            if diff.trim().is_empty() && p.excluded.is_empty() {
                return Err("There are no working changes to explain".to_string());
            }
            let what = match scope {
                "staged" => "the staged changes",
                "unstaged" => "the unstaged changes",
                _ => "the uncommitted changes in the working tree",
            };
            (what.to_string(), diff)
        }
        ExplainTarget::Branch { name, base } => {
            let tip = resolve_commit(&repo, name).map_err(user_error)?;
            let (base_commit, base_name) = branch_base(&repo, tip.id(), name, base.as_deref())?;
            let mb = repo.merge_base(base_commit.id(), tip.id()).map_err(|e| e.to_string())?;
            let mut walk = repo.revwalk().map_err(|e| e.to_string())?;
            walk.push(tip.id()).map_err(|e| e.to_string())?;
            walk.hide(mb).map_err(|e| e.to_string())?;
            let mut subjects = Vec::new();
            let mut count = 0usize;
            for oid in walk.flatten() {
                count += 1;
                if subjects.len() < MAX_BRANCH_COMMITS {
                    if let Ok(c) = repo.find_commit(oid) {
                        subjects.push(format!("- {} {}", crate::git::engine::short_sha(oid), c.summary().unwrap_or("")));
                    }
                }
            }
            let base_tree = repo.find_commit(mb).and_then(|c| c.tree()).map_err(|e| e.to_string())?;
            let diff = repo
                .diff_tree_to_tree(Some(&base_tree), Some(&tip.tree().map_err(|e| e.to_string())?), Some(&mut diff_opts()))
                .map_err(|e| e.to_string())?;
            let diff = take_patch(p, &patch_text(&diff, limit));
            let more = if count > subjects.len() { format!("\n(and {} older commits)", count - subjects.len()) } else { String::new() };
            (
                format!("the branch {name} compared with {base_name}"),
                format!("{count} commits on {name} since it diverged from {base_name}:\n{}{more}\n\nCombined diff:\n{diff}", subjects.join("\n")),
            )
        }
    };
    let note = secrets::excluded_note(&p.excluded);
    Ok(format!("{subject}{note}\u{0}{content}"))
}

/// Builds the request (blocking). The prompt carries no file the secret filter rejected.
pub fn build(repo_path: &str, req: &AiRequest, st: &AIStyles) -> Result<Payload, String> {
    let budget = st.char_budget();
    let repo = git2::Repository::open(repo_path).map_err(|e| e.to_string())?;
    let branch = branch_name(&repo);
    let feature = req.feature();
    let mut p = Payload { repo_path: repo_path.to_string(), ..Payload::default() };
    match req {
        AiRequest::Commit { template } => {
            let diff = GitEngine::get_staged_diff(repo_path).map_err(user_error)?;
            let diff = take_patch(&mut p, &diff);
            if diff.trim().is_empty() {
                return Err(if p.excluded.is_empty() {
                    "No staged changes: stage some files first".to_string()
                } else {
                    format!("Only secret-looking files are staged ({}): they are never sent to an AI provider", p.excluded.join(", "))
                });
            }
            let recent: Vec<String> = GitEngine::open_repo(repo_path)
                .and_then(|engine| engine.walk_commits(5))
                .unwrap_or_default()
                .into_iter()
                .map(|c| c.message_short)
                .collect();
            let template = template.clone().or_else(|| load_config().map(|c| c.template)).unwrap_or_default();
            p.truncated = diff.len() > budget;
            let (system, user) = crate::ai::prompts::commit_prompt(&diff, &recent, crate::ai::prompts::CommitTemplate::from_str(&template), budget);
            p.system = system;
            p.user = user;
        }
        AiRequest::Pr { base_sha, head_sha } => {
            let commits = GitEngine::walk_commits_range(repo_path, base_sha, head_sha).map_err(user_error)?;
            if commits.is_empty() {
                return Err("No commits in range".to_string());
            }
            let messages: Vec<String> = commits.iter().map(|c| c.message_short.clone()).collect();
            let diffs: String = commits
                .iter()
                .filter_map(|c| c.parents.first().map(|parent| (parent.clone(), c.sha.clone())))
                .filter_map(|(from, to)| GitEngine::get_diff(repo_path, &from, &to, None).ok())
                .take(5)
                .collect::<Vec<_>>()
                .join("\n");
            let diffs = take_patch(&mut p, &diffs);
            p.truncated = diffs.len() > budget;
            let (system, user) = crate::ai::prompts::pr_summary_prompt(&messages, &diffs, budget);
            p.system = system;
            p.user = user;
        }
        AiRequest::Explain { target } => {
            let built = build_explain(repo_path, target, budget, &mut p)?;
            let (subject, content) = built.split_once('\u{0}').unwrap_or((&built, ""));
            let (system, user, cut) = explain_prompt(subject, content, budget);
            p.system = system;
            p.user = user;
            p.truncated |= cut;
        }
        AiRequest::Compose { source } => {
            let snap = crate::git::compose::snapshot(repo_path, source).map_err(user_error)?;
            if snap.units.is_empty() {
                return Err(if snap.excluded.is_empty() {
                    "There are no changes to compose".to_string()
                } else {
                    format!("Only secret-looking files changed ({}): they are never sent to an AI provider", snap.excluded.join(", "))
                });
            }
            let context: Vec<String> = if snap.commits.is_empty() {
                GitEngine::open_repo(repo_path)
                    .and_then(|engine| engine.walk_commits(5))
                    .unwrap_or_default()
                    .into_iter()
                    .map(|c| c.message_short)
                    .collect()
            } else {
                snap.commits.clone()
            };
            let template = load_config().map(|c| c.template).unwrap_or_default();
            let format = crate::ai::prompts::format_instruction(crate::ai::prompts::CommitTemplate::from_str(&template));
            let (system, user, cut) = compose_prompt(&snap.units, &context, format, budget);
            p.system = system;
            p.user = user;
            p.truncated = cut;
            for u in &snap.units {
                if !p.files.contains(&u.path) {
                    p.files.push(u.path.clone());
                }
            }
            p.excluded = snap.excluded.clone();
            p.snapshot = Some(snap);
        }
        AiRequest::Stash => {
            let (patch, cut) = crate::git::patches::working_patch_for_ai(repo_path, "all", budget * RAW_PATCH_FACTOR).map_err(user_error)?;
            p.truncated |= cut;
            let diff = take_patch(&mut p, &patch);
            if diff.trim().is_empty() {
                return Err("There are no changes to describe".to_string());
            }
            let (system, user, cut) = stash_prompt(&diff, budget);
            p.system = system;
            p.user = user;
            p.truncated = cut;
        }
        AiRequest::Conflict { path, content } => {
            if secrets::is_secret_path(path) {
                return Err(format!("{path} looks like a secret file: it is never sent to an AI provider"));
            }
            let details = GitEngine::get_conflict_details(repo_path, path).map_err(user_error)?;
            if details.lfs {
                return Err("Git LFS files cannot be resolved with AI".to_string());
            }
            if has_filter_driver(Some(&repo), path) {
                return Err(format!("{path} is handled by a filter driver (encrypted files such as git-crypt): it is never sent to an AI provider"));
            }
            let text = content.clone().unwrap_or(details.current);
            if secrets::contains_secret(&text) {
                return Err(format!("{path} contains a key, token or password: it is never sent to an AI provider"));
            }
            let hunks = parse_conflicts(&text);
            if hunks.is_empty() {
                return Err("No conflict markers left in this file".to_string());
            }
            let (system, user) = conflict_prompt(path, &hunks, budget)?;
            p.system = system;
            p.user = user;
            p.files.push(path.clone());
            p.hunks = hunks;
        }
    }
    p.system = styles::styled(&p.system, st, feature, branch.as_deref());
    Ok(p)
}

fn summary(feature: &str, p: &Payload, cfg: &AIConfigFile, st: &AIStyles) -> PayloadSummary {
    PayloadSummary {
        feature: feature.to_string(),
        files: p.files.len(),
        file_names: p.files.iter().take(20).cloned().collect(),
        bytes: p.system.len() + p.user.len(),
        excluded: p.excluded.clone(),
        truncated: p.truncated,
        provider: cfg.provider.display_name().to_string(),
        model: cfg.model.clone(),
        endpoint: crate::ai::config::display_endpoint(cfg),
        acknowledged: st.is_acknowledged(feature),
    }
}

async fn prepare(state: &tauri::State<'_, crate::AppState>, repo_id: &str, req: AiRequest) -> Result<(Payload, AIStyles), String> {
    let repo_path = repo_path_of(state, repo_id)?;
    let st = styles::load();
    let st2 = st.clone();
    let p = blocking(move || build(&repo_path, &req, &st2)).await?;
    Ok((p, st))
}

fn client() -> Result<AIClient, String> {
    let cfg = config()?;
    let key = resolve_key(&cfg.provider)?;
    Ok(AIClient::new(&cfg, key))
}

/// What a request would send (file count, size, files left out) — no provider call.
#[tauri::command]
pub async fn cmd_ai_preview(state: tauri::State<'_, crate::AppState>, repo_id: String, request: AiRequest) -> Result<PayloadSummary, String> {
    let cfg = config()?;
    let feature = request.feature();
    let (p, st) = prepare(&state, &repo_id, request).await?;
    Ok(summary(feature, &p, &cfg, &st))
}

/// The user saw the summary of `feature` once: it is not shown again.
#[tauri::command]
pub async fn cmd_ai_acknowledge(feature: String) -> Result<(), String> {
    if !styles::FEATURES.contains(&feature.as_str()) {
        return Err(format!("Unknown AI feature '{feature}'"));
    }
    blocking(move || {
        let mut st = styles::load();
        st.acknowledged.push(feature);
        styles::save(&styles::sanitize(st))
    })
    .await
}

#[tauri::command]
pub async fn cmd_get_ai_styles() -> Result<AIStyles, String> {
    blocking(|| Ok(styles::load())).await
}

/// Saves presets, custom instructions and the input budget (acknowledgements are kept).
#[tauri::command]
pub async fn cmd_save_ai_styles(styles: AIStyles) -> Result<AIStyles, String> {
    blocking(move || {
        let current = styles::load();
        let next = styles::sanitize(AIStyles { acknowledged: current.acknowledged, ..styles });
        styles::save(&next)?;
        Ok(next)
    })
    .await
}

/// Models `provider` offers at `base_url` (else the saved / default endpoint). Never fails:
/// when the provider cannot be asked, a short built-in list comes back with the reason.
/// `api_key` is an unsaved key typed in the form; the saved one is read from the keychain only
/// for providers whose list needs it, and only for its own endpoint. `current` is checked
/// against the list (`current_known`).
#[tauri::command]
pub async fn cmd_ai_list_models(
    provider: String,
    base_url: Option<String>,
    api_key: Option<String>,
    refresh: Option<bool>,
    current: Option<String>,
) -> Result<crate::ai::models::ModelList, String> {
    use crate::ai::{config::AIProvider, models};
    let p = AIProvider::from_str(&provider)?;
    let saved = load_config();
    if p == AIProvider::Azure {
        let reason = "Azure OpenAI deployments cannot be listed with an API key: type the deployment name".to_string();
        return Ok(models::with_current(models::fallback_list(&p, reason), &p, current.as_deref()));
    }
    let list = match models::list_target(&p, base_url, api_key, saved.as_ref(), || resolve_key(&p)) {
        Ok((base, key)) => models::list_models(&p, &base, &key, refresh.unwrap_or(false)).await,
        Err(e) => models::fallback_list(&p, e),
    };
    Ok(models::with_current(list, &p, current.as_deref()))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StreamChunk<'a> {
    request_id: &'a str,
    delta: &'a str,
}

#[derive(Debug, Serialize)]
pub struct ExplainResult {
    pub text: String,
    pub excluded: Vec<String>,
    pub truncated: bool,
    pub cached: bool,
}

/// Explains commits, a stash, working changes or a branch in Markdown. The text streams as
/// `ai-stream` events tagged with `request_id`; the full text is also returned.
#[tauri::command]
pub async fn cmd_ai_explain(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    target: ExplainTarget,
    request_id: String,
    regenerate: Option<bool>,
) -> Result<ExplainResult, String> {
    let cfg = config()?;
    let (p, _) = prepare(&state, &repo_id, AiRequest::Explain { target }).await?;
    let key = {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        p.system.hash(&mut h);
        p.user.hash(&mut h);
        format!("explain:{}:{}:{:016x}", cfg.provider.to_str(), cfg.model, h.finish())
    };
    if !regenerate.unwrap_or(false) {
        if let Some(text) = ai_cache::get(&key) {
            return Ok(ExplainResult { text, excluded: p.excluded, truncated: p.truncated, cached: true });
        }
    }
    ai_cache::check_rate_limit()?;
    let client = client()?;
    let cancel = crate::ai::client::CancelGuard::register(&request_id);
    let text = client
        .complete_stream(&p.system, &p.user, 1500, Some(cancel), |delta| {
            let _ = app.emit("ai-stream", StreamChunk { request_id: &request_id, delta });
        })
        .await
        .map_err(|e| format!("AI explanation failed: {e}"))?;
    ai_cache::set(&key, text.clone());
    Ok(ExplainResult { text, excluded: p.excluded, truncated: p.truncated, cached: false })
}

/// Stops a streamed request (`cmd_ai_explain`'s `request_id`), e.g. when its dialog closes.
#[tauri::command]
pub async fn cmd_ai_cancel(request_id: String) -> Result<(), String> {
    crate::ai::client::cancel_request(&request_id);
    Ok(())
}

/// Asks once more when the answer does not validate, telling the model what was wrong.
async fn complete_validated<T>(
    client: &AIClient,
    system: &str,
    user: &str,
    max_tokens: u32,
    parse: impl Fn(&str) -> Result<T, String>,
) -> Result<T, String> {
    let first = client.complete(system, user, max_tokens).await.map_err(|e| format!("AI request failed: {e}"))?;
    match parse(&first) {
        Ok(v) => Ok(v),
        Err(reason) => {
            let retry = format!(
                "{user}\n\nYour previous answer was rejected: {reason}. Answer again with only the JSON object, in the exact shape requested."
            );
            let second = client.complete(system, &retry, max_tokens).await.map_err(|e| format!("AI request failed: {e}"))?;
            parse(&second).map_err(|e| format!("The AI answer was not usable twice in a row ({e})"))
        }
    }
}

#[derive(Debug, Serialize)]
pub struct ComposeDraft {
    #[serde(flatten)]
    pub snapshot: ComposeSnapshot,
    pub groups: Vec<ProposedGroup>,
    pub truncated: bool,
}

/// Proposes commits for the working changes or a range of unpushed commits. Nothing is
/// changed until `cmd_ai_compose_apply`.
#[tauri::command]
pub async fn cmd_ai_compose_prepare(state: tauri::State<'_, crate::AppState>, repo_id: String, source: ComposeSource) -> Result<ComposeDraft, String> {
    let (mut p, _) = prepare(&state, &repo_id, AiRequest::Compose { source }).await?;
    let snapshot = p.snapshot.take().ok_or("Nothing to compose")?;
    ai_cache::check_rate_limit()?;
    let client = client()?;
    let ids: Vec<String> = snapshot.units.iter().map(|u| u.id.clone()).collect();
    let groups = complete_validated(&client, &p.system, &p.user, compose_output_tokens(ids.len()), |t| parse_compose_answer(t, &ids)).await?;
    Ok(ComposeDraft { snapshot, groups, truncated: p.truncated })
}

/// Creates the reviewed commits, one per group, with hooks and signing as for any commit.
/// A failure leaves the repository as it was (a recompose keeps its backup ref only on success).
#[tauri::command]
pub async fn cmd_ai_compose_apply(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    source: ComposeSource,
    fingerprint: String,
    groups: Vec<GroupSpec>,
    skip_hooks: Option<bool>,
) -> Result<ComposeOutcome, String> {
    let repo_path = repo_path_of(&state, &repo_id)?;
    let settings = crate::settings_manager::SettingsManager::load().ok();
    let sign = settings.as_ref().is_some_and(|s| s.gpg_sign_commits);
    let skip = skip_hooks.unwrap_or_else(|| settings.as_ref().is_some_and(|s| s.skip_hooks_by_default));
    blocking_write(write_lock(&repo_path), move || {
        crate::git::compose::apply(&repo_path, &source, &fingerprint, &groups, sign, skip).map_err(user_error)
    })
    .await
}

#[derive(Debug, Serialize)]
pub struct ConflictSuggestions {
    pub hunks: Vec<ConflictHunk>,
    pub suggestions: Vec<HunkSuggestion>,
}

/// Suggested resolutions for the conflict blocks of `path` (`content`: the resolver's
/// current text, else the file on disk). Never writes anything.
#[tauri::command]
pub async fn cmd_ai_conflict_suggest(
    state: tauri::State<'_, crate::AppState>,
    repo_id: String,
    path: String,
    content: Option<String>,
) -> Result<ConflictSuggestions, String> {
    let (p, _) = prepare(&state, &repo_id, AiRequest::Conflict { path, content }).await?;
    ai_cache::check_rate_limit()?;
    let client = client()?;
    let hunks = p.hunks.clone();
    let suggestions = complete_validated(&client, &p.system, &p.user, 4000, |t| parse_conflict_answer(t, &hunks)).await?;
    Ok(ConflictSuggestions { hunks: p.hunks, suggestions })
}

/// One-line description for the stash dialog.
#[tauri::command]
pub async fn cmd_ai_stash_message(state: tauri::State<'_, crate::AppState>, repo_id: String) -> Result<String, String> {
    let (p, _) = prepare(&state, &repo_id, AiRequest::Stash).await?;
    ai_cache::check_rate_limit()?;
    let client = client()?;
    let text = client.complete(&p.system, &p.user, 60).await.map_err(|e| format!("AI suggestion failed: {e}"))?;
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    Ok(line.trim_matches(|c| c == '"' || c == '`' || c == '\'').trim_end_matches('.').to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_from_unix_time() {
        assert_eq!(chrono_like(0), "1970-01-01");
        assert_eq!(chrono_like(951_782_400), "2000-02-29");
        assert_eq!(chrono_like(1_791_590_400), "2026-10-10");
    }

    #[test]
    fn requests_deserialize_from_the_frontend_shape() {
        let r: AiRequest = serde_json::from_str(r#"{"feature":"explain","target":{"kind":"commits","shas":["abc"]}}"#).unwrap();
        assert!(matches!(r, AiRequest::Explain { target: ExplainTarget::Commits { .. } }));
        let r: AiRequest = serde_json::from_str(r#"{"feature":"compose","source":{"kind":"range","base":null}}"#).unwrap();
        assert!(matches!(r, AiRequest::Compose { source: ComposeSource::Range { base: None } }));
        let r: AiRequest = serde_json::from_str(r#"{"feature":"conflict","path":"a.rs"}"#).unwrap();
        assert_eq!(r.feature(), "conflict");
        let r: AiRequest = serde_json::from_str(r#"{"feature":"pr","base_sha":"a","head_sha":"b"}"#).unwrap();
        assert_eq!(r.feature(), "pr");
    }

    fn repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::TempDir::new().unwrap();
        let path = dir.path().to_string_lossy().to_string();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git").args(args).current_dir(&path).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        };
        git(&["init", "-q", "-b", "main"]);
        git(&["config", "user.email", "t@t.t"]);
        git(&["config", "user.name", "T"]);
        std::fs::write(format!("{path}/a.txt"), "a\n").unwrap();
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", "init"]);
        (dir, path)
    }

    #[test]
    fn explain_payload_leaves_secrets_out_and_applies_styles() {
        let (_d, path) = repo();
        std::fs::write(format!("{path}/a.txt"), "changed\n").unwrap();
        std::fs::write(format!("{path}/.env"), "API_TOKEN=hunter2\n").unwrap();
        let mut st = AIStyles::default();
        st.features.insert("explain".into(), styles::FeatureStyle { presets: vec!["language".into()], language: "French".into(), custom: String::new() });
        let req = AiRequest::Explain { target: ExplainTarget::Working { scope: None } };
        let p = build(&path, &req, &st).unwrap();
        assert_eq!(p.files, vec!["a.txt"]);
        assert_eq!(p.excluded, vec![".env"]);
        assert!(!p.user.contains("hunter2"));
        assert!(p.user.contains("+changed"));
        assert!(p.user.contains("may contain secrets: .env"));
        assert!(p.system.contains("in French"));
    }

    #[test]
    fn explain_commit_and_branch_payloads() {
        let (_d, path) = repo();
        let git = |args: &[&str]| {
            std::process::Command::new("git").args(args).current_dir(&path).output().unwrap();
        };
        git(&["checkout", "-q", "-b", "feat/42-thing"]);
        std::fs::write(format!("{path}/b.txt"), "b\n").unwrap();
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", "feat: add b"]);
        let st = AIStyles::default();
        let p = build(&path, &AiRequest::Explain { target: ExplainTarget::Commits { shas: vec!["HEAD".into()] } }, &st).unwrap();
        assert!(p.user.contains("feat: add b") && p.user.contains("+b"));
        let p = build(&path, &AiRequest::Explain { target: ExplainTarget::Branch { name: "feat/42-thing".into(), base: None } }, &st).unwrap();
        assert!(p.user.contains("compared with main"), "{}", p.user);
        assert!(p.user.contains("1 commits on feat/42-thing"));
        let e = build(&path, &AiRequest::Explain { target: ExplainTarget::Branch { name: "main".into(), base: None } }, &st).err().unwrap();
        assert!(e.contains("no commits of its own"), "{e}");
    }

    #[test]
    fn commit_payload_respects_budget_and_issue_style() {
        let (_d, path) = repo();
        let git = |args: &[&str]| {
            std::process::Command::new("git").args(args).current_dir(&path).output().unwrap();
        };
        git(&["checkout", "-q", "-b", "fix/77-crash"]);
        std::fs::write(format!("{path}/big.txt"), "x\n".repeat(50_000)).unwrap();
        git(&["add", "big.txt"]);
        let mut st = AIStyles { max_input_tokens: 1000, ..AIStyles::default() };
        st.features.insert("commit".into(), styles::FeatureStyle { presets: vec!["issue".into()], ..Default::default() });
        let p = build(&path, &AiRequest::Commit { template: None }, &st).unwrap();
        assert!(p.truncated);
        assert!(p.user.len() < 4_600, "{}", p.user.len());
        assert!(p.system.contains("#77"));
    }

    #[test]
    fn only_secret_changes_are_refused() {
        let (_d, path) = repo();
        std::fs::write(format!("{path}/server.pem"), "-----BEGIN PRIVATE KEY-----\n").unwrap();
        let git = |args: &[&str]| {
            std::process::Command::new("git").args(args).current_dir(&path).output().unwrap();
        };
        git(&["add", "server.pem"]);
        let e = build(&path, &AiRequest::Commit { template: None }, &AIStyles::default()).err().unwrap();
        assert!(e.contains("never sent"), "{e}");
        let e = build(&path, &AiRequest::Compose { source: ComposeSource::Working { scope: "all".into() } }, &AIStyles::default()).err().unwrap();
        assert!(e.contains("never sent"), "{e}");
    }
}
