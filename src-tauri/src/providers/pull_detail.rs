//! One pull / merge request in full (description, reviews, threads, checks, files) and the
//! actions on it: comment, reply, review, merge, close / reopen, mark ready.
//! GitHub and GitLab fully; Bitbucket Cloud: view, comment, approve / request changes, merge.

use super::api::{query, Api, Method, Paged, Req};
use super::types::*;
use super::{bitbucket, github, gitlab, path_segment, pulls, ProviderType};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrReviewer {
    pub login: String,
    /// `approved`, `changes_requested`, `commented`, `pending` (requested, no review yet), `dismissed`.
    pub state: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrComment {
    pub id: String,
    pub author: String,
    pub body: String,
    pub created_at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrThread {
    /// What `reply` takes: the root comment (GitHub, Bitbucket) or the discussion (GitLab).
    pub id: String,
    pub path: Option<String>,
    /// Last line of the commented range (new side of the diff).
    pub line: Option<u32>,
    /// First line of a multi-line comment.
    #[serde(default)]
    pub start_line: Option<u32>,
    /// The commented code changed since: `line` is where it used to be.
    #[serde(default)]
    pub outdated: bool,
    /// Head commit the comment was made on (GitLab positions); `line` refers to that version.
    #[serde(default)]
    pub commit: Option<String>,
    /// The comment is on a removed line: `line` numbers the old file.
    #[serde(default)]
    pub old_side: bool,
    pub resolved: bool,
    pub comments: Vec<PrComment>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrCheck {
    pub name: String,
    pub state: StatusState,
    pub description: Option<String>,
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrDetail {
    pub pr: PR,
    pub base_sha: Option<String>,
    /// HTTPS clone URL of the repository the head branch lives in.
    pub head_clone_url: Option<String>,
    /// Owner of that repository (the fork's owner for a pull request from a fork).
    pub head_owner: Option<String>,
    pub is_fork: bool,
    /// None while the service is still computing it.
    pub mergeable: Option<bool>,
    /// A real merge conflict (the only state that makes merging pointless).
    #[serde(default)]
    pub has_conflicts: bool,
    /// Why `mergeable` is false when it is not a conflict (approvals, discussions, pipeline, rebase…).
    #[serde(default)]
    pub merge_blocker: Option<String>,
    /// Allowed methods among `merge`, `squash`, `rebase`.
    pub merge_methods: Vec<String>,
    pub milestone: Option<String>,
    pub reviewers: Vec<PrReviewer>,
    /// General (not line) comments, oldest first; review summaries included.
    pub comments: Vec<PrComment>,
    pub threads: Vec<PrThread>,
    pub checks: Vec<PrCheck>,
    pub checks_state: StatusState,
    /// GitHub GraphQL id (mark ready for review).
    pub node_id: Option<String>,
    /// Parts that could not be loaded or were cut, shown in the view instead of silently missing.
    pub warnings: Vec<String>,
}

/// Pages read for comments, reviews and files (100 per page).
pub const PAGES: u32 = 10;

/// Collects what could not be loaded while a view is assembled.
#[derive(Debug, Default)]
pub struct Notes(pub Vec<String>);

impl Notes {
    pub fn take<T: Default>(&mut self, what: &str, r: Result<T, String>) -> T {
        r.unwrap_or_else(|e| {
            self.0.push(format!("{} could not be loaded: {}", what, e));
            T::default()
        })
    }

    /// The items as one JSON array; a cut list is reported.
    pub fn paged(&mut self, what: &str, r: Result<Paged, String>) -> Value {
        let paged = self.take(what, r);
        if paged.truncated {
            self.0.push(format!("Only the first {} {} are shown", paged.items.len(), what.to_lowercase()));
        }
        Value::Array(paged.items)
    }
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string).filter(|s| !s.is_empty())
}

fn id_of(v: &Value) -> String {
    v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(str::to_string)).unwrap_or_default()
}

pub fn overall(checks: &[PrCheck]) -> StatusState {
    if checks.iter().any(|c| c.state == StatusState::Failure) {
        StatusState::Failure
    } else if checks.iter().any(|c| c.state == StatusState::Pending) {
        StatusState::Pending
    } else if !checks.is_empty() && checks.iter().all(|c| c.state == StatusState::Success) {
        StatusState::Success
    } else {
        StatusState::Unknown
    }
}

fn status_checks(status: &CommitStatus) -> Vec<PrCheck> {
    status
        .contexts
        .iter()
        .map(|c| PrCheck { name: c.context.clone(), state: c.state.clone(), description: c.description.clone(), url: c.target_url.clone() })
        .collect()
}

// ── GitHub ─────────────────────────────────────────────────────────────────

fn gh_pull(owner: &str, repo: &str, number: u32) -> Result<String, String> {
    Ok(format!("{}/pulls/{}", github::repo_path(owner, repo)?, number))
}

/// Latest decisive review per reviewer; requested reviewers without a review are `pending`.
pub fn gh_reviewers(pr: &Value, reviews: &Value) -> Vec<PrReviewer> {
    let mut by_user: BTreeMap<String, String> = BTreeMap::new();
    for r in reviews.as_array().into_iter().flatten() {
        let Some(login) = text(&r["user"]["login"]) else { continue };
        let state = match r["state"].as_str().unwrap_or("") {
            "APPROVED" => "approved",
            "CHANGES_REQUESTED" => "changes_requested",
            "DISMISSED" => "dismissed",
            "COMMENTED" => "commented",
            _ => continue,
        };
        // A comment after an approval does not withdraw it.
        let keep = state == "commented" && by_user.get(&login).is_some_and(|s| s != "commented");
        if !keep {
            by_user.insert(login, state.to_string());
        }
    }
    for login in names(&pr["requested_reviewers"], "login") {
        by_user.insert(login, "pending".into());
    }
    by_user.into_iter().map(|(login, state)| PrReviewer { login, state }).collect()
}

fn gh_comment(c: &Value) -> PrComment {
    PrComment {
        id: id_of(&c["id"]),
        author: text(&c["user"]["login"]).unwrap_or_default(),
        body: c["body"].as_str().unwrap_or("").to_string(),
        created_at: epoch(&c["created_at"]).max(epoch(&c["submitted_at"])),
    }
}

/// Review comments grouped by the comment they reply to.
pub fn gh_threads(review_comments: &Value) -> Vec<PrThread> {
    let mut threads: Vec<PrThread> = Vec::new();
    for c in review_comments.as_array().into_iter().flatten() {
        let root = c["in_reply_to_id"].as_u64().map(|n| n.to_string()).unwrap_or_else(|| id_of(&c["id"]));
        let comment = gh_comment(c);
        match threads.iter_mut().find(|t| t.id == root) {
            Some(t) => t.comments.push(comment),
            None => threads.push(PrThread {
                id: root,
                path: text(&c["path"]),
                line: c["line"].as_u64().or(c["original_line"].as_u64()).map(|n| n as u32),
                // Both ends must come from the same version of the diff.
                start_line: (if c["line"].is_null() { c["original_start_line"].as_u64() } else { c["start_line"].as_u64() }).map(|n| n as u32),
                outdated: c["line"].is_null() && !c["original_line"].is_null(),
                commit: None,
                old_side: c["side"].as_str() == Some("LEFT"),
                resolved: false,
                comments: vec![comment],
            }),
        }
    }
    threads
}

pub fn gh_check_runs(body: &Value) -> Vec<PrCheck> {
    body["check_runs"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| {
            let state = match (r["status"].as_str(), r["conclusion"].as_str()) {
                (Some("completed"), Some("success" | "neutral" | "skipped")) => StatusState::Success,
                (Some("completed"), Some(_)) => StatusState::Failure,
                (Some("completed"), None) => StatusState::Unknown,
                _ => StatusState::Pending,
            };
            PrCheck { name: text(&r["name"]).unwrap_or_default(), state, description: text(&r["output"]["title"]), url: text(&r["html_url"]) }
        })
        .collect()
}

pub fn gh_merge_methods(repo: &Value) -> Vec<String> {
    let mut m = Vec::new();
    for (key, name) in [("allow_merge_commit", "merge"), ("allow_squash_merge", "squash"), ("allow_rebase_merge", "rebase")] {
        // Missing keys (no admin view of the repository): offer it, the service decides.
        if repo[key].as_bool().unwrap_or(true) {
            m.push(name.to_string());
        }
    }
    m
}

async fn gh_detail(api: &Api, owner: &str, repo: &str, number: u32) -> Result<PrDetail, String> {
    let base = gh_pull(owner, repo, number)?;
    let issue = format!("{}/issues/{}", github::repo_path(owner, repo)?, number);
    let pr_req = Req::get(base.clone());
    let repo_req = Req::get(github::repo_path(owner, repo)?);
    let reviews_req = Req::get(format!("{}/reviews?per_page=100", base));
    let comments_req = Req::get(format!("{}/comments?per_page=100", issue));
    let review_comments_req = Req::get(format!("{}/comments?per_page=100", base));
    let (pr, repo_info, reviews, comments, review_comments) = tokio::join!(
        api.send(&pr_req),
        api.send(&repo_req),
        api.send_paged(&reviews_req, PAGES),
        api.send_paged(&comments_req, PAGES),
        api.send_paged(&review_comments_req, PAGES),
    );
    let pr = pr?;
    let mut notes = Notes::default();
    let reviews = notes.paged("Reviews", reviews);
    let comments = notes.paged("Comments", comments);
    let review_comments = notes.paged("Line comments", review_comments);
    let repo_info = notes.take("The repository's merge settings", repo_info);
    let summary = github::parse_pr(&pr);
    let mut checks = Vec::new();
    if let Some(sha) = &summary.head_sha {
        let runs_req = Req::get(format!("{}/commits/{}/check-runs?per_page=100", github::repo_path(owner, repo)?, path_segment(sha)?));
        let (runs, status) = tokio::join!(api.send(&runs_req), github::commit_status(api, owner, repo, sha));
        checks.extend(notes.take("Check runs", runs.map(|r| gh_check_runs(&r))));
        checks.extend(notes.take("Commit statuses", status.map(|s| status_checks(&s))));
    }
    let mut general: Vec<PrComment> = comments.as_array().into_iter().flatten().map(gh_comment).collect();
    // Review summaries ("Looks good, one nit") read like general comments.
    general.extend(reviews.as_array().into_iter().flatten().filter(|r| text(&r["body"]).is_some()).map(gh_comment));
    general.sort_by_key(|c| c.created_at);
    let head_repo = &pr["head"]["repo"];
    // A deleted fork has no head repository: treat it as a fork, never as this repository.
    let is_fork = !same_repository(&ProviderType::GitHub, &pr);
    Ok(PrDetail {
        base_sha: text(&pr["base"]["sha"]),
        head_clone_url: text(&head_repo["clone_url"]),
        head_owner: text(&head_repo["owner"]["login"]),
        is_fork,
        mergeable: pr["mergeable"].as_bool(),
        has_conflicts: pr["mergeable_state"].as_str() == Some("dirty"),
        merge_blocker: gh_merge_blocker(&pr),
        merge_methods: gh_merge_methods(&repo_info),
        milestone: text(&pr["milestone"]["title"]),
        reviewers: gh_reviewers(&pr, &reviews),
        comments: general,
        threads: gh_threads(&review_comments),
        checks_state: overall(&checks),
        checks,
        node_id: text(&pr["node_id"]),
        pr: summary,
        warnings: notes.0,
    })
}

// ── GitLab ─────────────────────────────────────────────────────────────────

fn gl_mr(owner: &str, repo: &str, number: u32) -> Result<String, String> {
    Ok(format!("{}/merge_requests/{}", gitlab::project_path(owner, repo)?, number))
}

fn gl_note(n: &Value) -> PrComment {
    PrComment {
        id: id_of(&n["id"]),
        author: text(&n["author"]["username"]).unwrap_or_default(),
        body: n["body"].as_str().unwrap_or("").to_string(),
        created_at: epoch(&n["created_at"]),
    }
}

/// Discussions split into general comments and line threads; system notes are left out.
pub fn gl_discussions(body: &Value) -> (Vec<PrComment>, Vec<PrThread>) {
    let mut general = Vec::new();
    let mut threads = Vec::new();
    for d in body.as_array().into_iter().flatten() {
        let notes: Vec<&Value> = d["notes"].as_array().into_iter().flatten().filter(|n| !n["system"].as_bool().unwrap_or(false)).collect();
        let Some(first) = notes.first() else { continue };
        let position = &first["position"];
        if d["individual_note"].as_bool().unwrap_or(false) && position.is_null() {
            general.push(gl_note(first));
            continue;
        }
        threads.push(PrThread {
            id: id_of(&d["id"]),
            path: text(&position["new_path"]).or_else(|| text(&position["old_path"])),
            line: position["new_line"].as_u64().or(position["old_line"].as_u64()).map(|n| n as u32),
            start_line: None,
            outdated: false,
            commit: text(&position["head_sha"]),
            old_side: position["new_line"].is_null() && !position["old_line"].is_null(),
            resolved: notes.iter().all(|n| !n["resolvable"].as_bool().unwrap_or(false) || n["resolved"].as_bool().unwrap_or(false))
                && notes.iter().any(|n| n["resolvable"].as_bool().unwrap_or(false)),
            comments: notes.iter().map(|n| gl_note(n)).collect(),
        });
    }
    (general, threads)
}

pub fn gl_reviewers(mr: &Value, approvals: &Value) -> Vec<PrReviewer> {
    let approved: Vec<String> = approvals["approved_by"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| text(&a["user"]["username"]))
        .collect();
    let mut out: Vec<PrReviewer> = names(&mr["reviewers"], "username")
        .into_iter()
        .map(|login| {
            let state = if approved.contains(&login) { "approved" } else { "pending" };
            PrReviewer { login, state: state.into() }
        })
        .collect();
    for login in approved {
        if !out.iter().any(|r| r.login == login) {
            out.push(PrReviewer { login, state: "approved".into() });
        }
    }
    out
}

pub fn gl_mergeable(mr: &Value) -> Option<bool> {
    match mr["detailed_merge_status"].as_str().or(mr["merge_status"].as_str()) {
        Some("mergeable" | "can_be_merged") => Some(true),
        Some("checking" | "unchecked" | "preparing" | "approvals_syncing" | "cannot_be_merged_recheck") | None => None,
        Some(_) => Some(false),
    }
}

pub fn gl_has_conflicts(mr: &Value) -> bool {
    mr["has_conflicts"].as_bool().unwrap_or(false)
        || matches!(mr["detailed_merge_status"].as_str(), Some("broken_status" | "conflict"))
}

/// Readable reason of a not-mergeable GitLab status other than a conflict.
pub fn gl_merge_blocker(mr: &Value) -> Option<String> {
    if gl_mergeable(mr) != Some(false) || gl_has_conflicts(mr) {
        return None;
    }
    let text = match mr["detailed_merge_status"].as_str()? {
        "not_approved" => "It needs approval before it can be merged.",
        "discussions_not_resolved" => "Some discussions are not resolved yet.",
        "ci_must_pass" => "The pipeline must pass first.",
        "ci_still_running" => "The pipeline is still running.",
        "need_rebase" => "The source branch needs a rebase.",
        "draft_status" => "It is still a draft.",
        "blocked_status" => "Another merge request blocks it.",
        "external_status_checks" => "External status checks must pass first.",
        "requested_changes" => "Changes were requested.",
        _ => "The merge request rules do not allow merging yet.",
    };
    Some(text.to_string())
}

/// Readable reason of a not-mergeable GitHub state other than a conflict.
pub fn gh_merge_blocker(pr: &Value) -> Option<String> {
    if pr["mergeable"].as_bool() != Some(false) {
        return None;
    }
    match pr["mergeable_state"].as_str()? {
        "dirty" => None,
        "behind" => Some("The branch is behind its base.".to_string()),
        "blocked" => Some("Branch rules block the merge (reviews or checks).".to_string()),
        _ => Some("The branch rules do not allow merging yet.".to_string()),
    }
}

async fn gl_detail(api: &Api, owner: &str, repo: &str, number: u32) -> Result<PrDetail, String> {
    let base = gl_mr(owner, repo, number)?;
    let mr_req = Req::get(base.clone());
    let approvals_req = Req::get(format!("{}/approvals", base));
    let discussions_req = Req::get(format!("{}/discussions?per_page=100", base));
    let project_req = Req::get(gitlab::project_path(owner, repo)?);
    let (mr, approvals, discussions, project) =
        tokio::join!(api.send(&mr_req), api.send(&approvals_req), api.send_paged(&discussions_req, PAGES), api.send(&project_req));
    let mr = mr?;
    let mut notes = Notes::default();
    let approvals = notes.take("Approvals", approvals);
    let discussions = notes.paged("Discussions", discussions);
    let project = notes.take("The project's merge settings", project);
    let summary = gitlab::parse_mr(&mr);
    let checks = match &summary.head_sha {
        Some(sha) => notes.take("Pipelines", gitlab::commit_status(api, owner, repo, sha).await.map(|s| status_checks(&s))),
        None => Vec::new(),
    };
    let (comments, threads) = gl_discussions(&discussions);
    let is_fork = !same_repository(&ProviderType::GitLab, &mr);
    let (head_clone_url, head_owner) = if is_fork {
        // A deleted source project has no id: nothing to fetch from.
        let source = match mr["source_project_id"].as_u64() {
            Some(id) => notes.take("The fork", api.send(&Req::get(format!("/projects/{}", id))).await),
            None => Value::Null,
        };
        (text(&source["http_url_to_repo"]), text(&source["namespace"]["full_path"]))
    } else {
        (text(&project["http_url_to_repo"]), Some(owner.to_string()))
    };
    let squash_never = project["squash_option"].as_str() == Some("never");
    let mut merge_methods = vec!["merge".to_string()];
    if !squash_never {
        merge_methods.push("squash".into());
    }
    Ok(PrDetail {
        base_sha: text(&mr["diff_refs"]["base_sha"]),
        head_clone_url,
        head_owner,
        is_fork,
        mergeable: gl_mergeable(&mr),
        has_conflicts: gl_has_conflicts(&mr),
        merge_blocker: gl_merge_blocker(&mr),
        merge_methods,
        milestone: text(&mr["milestone"]["title"]),
        reviewers: gl_reviewers(&mr, &approvals),
        comments,
        threads,
        checks_state: overall(&checks),
        checks,
        node_id: None,
        pr: summary,
        warnings: notes.0,
    })
}

// ── Bitbucket ──────────────────────────────────────────────────────────────

fn bb_pull(owner: &str, repo: &str, number: u32) -> Result<String, String> {
    Ok(format!("{}/pullrequests/{}", bitbucket::repo_path(owner, repo)?, number))
}

fn bb_comment(c: &Value) -> PrComment {
    PrComment {
        id: id_of(&c["id"]),
        author: text(&c["user"]["display_name"]).or_else(|| text(&c["user"]["nickname"])).unwrap_or_default(),
        body: c["content"]["raw"].as_str().unwrap_or("").to_string(),
        created_at: epoch(&c["created_on"]),
    }
}

pub fn bb_comments(body: &Value) -> (Vec<PrComment>, Vec<PrThread>) {
    let mut general = Vec::new();
    let mut threads: Vec<PrThread> = Vec::new();
    let items: Vec<&Value> = body["values"].as_array().into_iter().flatten().filter(|c| !c["deleted"].as_bool().unwrap_or(false)).collect();
    // Replies point at their parent; a thread is keyed by its first comment.
    let parent_of: BTreeMap<String, String> = items
        .iter()
        .filter_map(|c| {
            let parent = id_of(&c["parent"]["id"]);
            (!parent.is_empty()).then(|| (id_of(&c["id"]), parent))
        })
        .collect();
    let root_of = |mut id: String| {
        let mut guard = 0;
        while let Some(p) = parent_of.get(&id) {
            id = p.clone();
            guard += 1;
            if guard > 100 {
                break;
            }
        }
        id
    };
    for c in &items {
        let id = id_of(&c["id"]);
        let root = root_of(id.clone());
        let inline = &c["inline"];
        if root == id && inline.is_null() && !items.iter().any(|o| id_of(&o["parent"]["id"]) == id) {
            general.push(bb_comment(c));
            continue;
        }
        match threads.iter_mut().find(|t| t.id == root) {
            Some(t) => t.comments.push(bb_comment(c)),
            None => threads.push(PrThread {
                id: root,
                path: text(&inline["path"]),
                line: inline["to"].as_u64().or(inline["from"].as_u64()).map(|n| n as u32),
                start_line: None,
                outdated: false,
                commit: None,
                old_side: false,
                resolved: false,
                comments: vec![bb_comment(c)],
            }),
        }
    }
    (general, threads)
}

pub fn bb_reviewers(pr: &Value) -> Vec<PrReviewer> {
    pr["participants"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["role"].as_str() == Some("REVIEWER") || p["approved"].as_bool().unwrap_or(false) || !p["state"].is_null())
        .filter_map(|p| {
            let login = text(&p["user"]["nickname"]).or_else(|| text(&p["user"]["display_name"]))?;
            let state = match (p["approved"].as_bool().unwrap_or(false), p["state"].as_str()) {
                (true, _) | (_, Some("approved")) => "approved",
                (_, Some("changes_requested")) => "changes_requested",
                _ => "pending",
            };
            Some(PrReviewer { login, state: state.into() })
        })
        .collect()
}

async fn bb_detail(api: &Api, owner: &str, repo: &str, number: u32) -> Result<PrDetail, String> {
    let base = bb_pull(owner, repo, number)?;
    let pr_req = Req::get(base.clone());
    let comments_req = Req::get(format!("{}/comments?pagelen=100", base));
    let statuses_req = Req::get(format!("{}/statuses?pagelen=100", base));
    let (pr, comments, statuses) = tokio::join!(api.send(&pr_req), api.send_paged(&comments_req, PAGES), api.send(&statuses_req));
    let pr = pr?;
    let mut notes = Notes::default();
    let comments = notes.paged("Comments", comments);
    let (general, threads) = bb_comments(&json!({ "values": comments }));
    let checks: Vec<PrCheck> = notes.take("Build statuses", statuses)["values"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|s| PrCheck {
            name: text(&s["name"]).or_else(|| text(&s["key"])).unwrap_or_default(),
            state: bitbucket::parse_build_state(s["state"].as_str().unwrap_or("")),
            description: text(&s["description"]),
            url: text(&s["url"]),
        })
        .collect();
    let source = &pr["source"]["repository"];
    let is_fork = !same_repository(&ProviderType::Bitbucket, &pr);
    let head_clone_url = source["full_name"].as_str().map(|f| format!("https://bitbucket.org/{}.git", f));
    let head_owner = source["full_name"].as_str().and_then(|f| f.split('/').next()).map(str::to_string);
    Ok(PrDetail {
        base_sha: text(&pr["destination"]["commit"]["hash"]),
        head_clone_url,
        head_owner,
        is_fork,
        mergeable: None,
        has_conflicts: false,
        merge_blocker: None,
        merge_methods: vec!["merge".into(), "squash".into(), "rebase".into()],
        milestone: None,
        reviewers: bb_reviewers(&pr),
        comments: general,
        threads,
        checks_state: overall(&checks),
        checks,
        node_id: None,
        pr: bitbucket::parse_pr(&pr),
        warnings: notes.0,
    })
}

pub async fn detail(api: &Api, owner: &str, repo: &str, number: u32) -> Result<PrDetail, String> {
    match api.account.provider {
        ProviderType::GitHub => gh_detail(api, owner, repo, number).await,
        ProviderType::GitLab => gl_detail(api, owner, repo, number).await,
        ProviderType::Bitbucket => bb_detail(api, owner, repo, number).await,
    }
}

// ── Files ──────────────────────────────────────────────────────────────────

/// The pull request's changes as one unified diff (git headers synthesized from the API's
/// per-file patches), ready for the diff parser. Files the service sends without a patch
/// (binary, too large) appear with a `Binary files … differ` line.
#[derive(Debug, Clone, Serialize)]
pub struct PrFiles {
    pub diff: String,
    pub files: usize,
    /// The service has more files than were read.
    pub truncated: bool,
}

pub fn file_header(old: &str, new: &str, status: &str) -> String {
    let mut h = format!("diff --git a/{} b/{}\n", old, new);
    match status {
        "added" => h.push_str("new file mode 100644\n"),
        "removed" | "deleted" => h.push_str("deleted file mode 100644\n"),
        "renamed" if old != new => h.push_str(&format!("rename from {}\nrename to {}\n", old, new)),
        _ => {}
    }
    h
}

fn file_diff(old: &str, new: &str, status: &str, patch: Option<&str>) -> String {
    let mut out = file_header(old, new, status);
    let (from, to) = match status {
        "added" => ("/dev/null".to_string(), format!("b/{}", new)),
        "removed" | "deleted" => (format!("a/{}", old), "/dev/null".to_string()),
        _ => (format!("a/{}", old), format!("b/{}", new)),
    };
    match patch.filter(|p| !p.trim().is_empty()) {
        Some(p) => {
            out.push_str(&format!("--- {}\n+++ {}\n", from, to));
            out.push_str(p);
            if !p.ends_with('\n') {
                out.push('\n');
            }
        }
        None if status == "renamed" => {}
        None => out.push_str(&format!("Binary files {} and {} differ\n", from, to)),
    }
    out
}

pub fn gh_files(body: &Value) -> PrFiles {
    let items: Vec<&Value> = body.as_array().into_iter().flatten().collect();
    let diff = items
        .iter()
        .map(|f| {
            let new = f["filename"].as_str().unwrap_or("");
            let old = f["previous_filename"].as_str().unwrap_or(new);
            file_diff(old, new, f["status"].as_str().unwrap_or("modified"), f["patch"].as_str())
        })
        .collect();
    PrFiles { diff, files: items.len(), truncated: false }
}

pub fn gl_files(body: &Value) -> PrFiles {
    let items: Vec<&Value> = body.as_array().or(body["changes"].as_array()).into_iter().flatten().collect();
    let diff = items
        .iter()
        .map(|f| {
            let new = f["new_path"].as_str().unwrap_or("");
            let old = f["old_path"].as_str().unwrap_or(new);
            let status = if f["new_file"].as_bool().unwrap_or(false) {
                "added"
            } else if f["deleted_file"].as_bool().unwrap_or(false) {
                "removed"
            } else if f["renamed_file"].as_bool().unwrap_or(false) {
                "renamed"
            } else {
                "modified"
            };
            file_diff(old, new, status, f["diff"].as_str())
        })
        .collect();
    PrFiles { diff, files: items.len(), truncated: false }
}

pub async fn files(api: &Api, owner: &str, repo: &str, number: u32) -> Result<PrFiles, String> {
    match api.account.provider {
        ProviderType::GitHub => {
            // GitHub lists at most 3000 files, 100 per page.
            let paged = api.send_paged(&Req::get(format!("{}/files?per_page=100", gh_pull(owner, repo, number)?)), 30).await?;
            Ok(PrFiles { truncated: paged.truncated, ..gh_files(&Value::Array(paged.items)) })
        }
        ProviderType::GitLab => {
            let base = gl_mr(owner, repo, number)?;
            // `/diffs` needs GitLab 15.7; older servers only have `/changes`.
            match api.send_paged(&Req::get(format!("{}/diffs?per_page=100", base)), PAGES * 3).await {
                Ok(paged) => Ok(PrFiles { truncated: paged.truncated, ..gl_files(&Value::Array(paged.items)) }),
                Err(_) => Ok(gl_files(&api.send(&Req::get(format!("{}/changes", base))).await?)),
            }
        }
        ProviderType::Bitbucket => {
            let diff = api.send_text(&Req::get(format!("{}/diff", bb_pull(owner, repo, number)?))).await?;
            let files = diff.lines().filter(|l| l.starts_with("diff --git ")).count();
            Ok(PrFiles { diff, files, truncated: false })
        }
    }
}

// ── Actions ────────────────────────────────────────────────────────────────

/// A comment on the whole pull request.
pub fn comment_req(provider: &ProviderType, owner: &str, repo: &str, number: u32, body: &str) -> Result<Req, String> {
    Ok(match provider {
        ProviderType::GitHub => Req::with(Method::Post, format!("{}/issues/{}/comments", github::repo_path(owner, repo)?, number), json!({ "body": body })),
        ProviderType::GitLab => Req::with(Method::Post, format!("{}/notes", gl_mr(owner, repo, number)?), json!({ "body": body })),
        ProviderType::Bitbucket => Req::with(Method::Post, format!("{}/comments", bb_pull(owner, repo, number)?), json!({ "content": { "raw": body } })),
    })
}

pub fn reply_req(provider: &ProviderType, owner: &str, repo: &str, number: u32, thread: &str, body: &str) -> Result<Req, String> {
    let thread_seg = path_segment(thread)?;
    Ok(match provider {
        ProviderType::GitHub => Req::with(Method::Post, format!("{}/comments/{}/replies", gh_pull(owner, repo, number)?, thread_seg), json!({ "body": body })),
        ProviderType::GitLab => Req::with(Method::Post, format!("{}/discussions/{}/notes", gl_mr(owner, repo, number)?, thread_seg), json!({ "body": body })),
        ProviderType::Bitbucket => {
            let parent: u64 = thread.parse().map_err(|_| "Invalid comment id".to_string())?;
            Req::with(Method::Post, format!("{}/comments", bb_pull(owner, repo, number)?), json!({ "content": { "raw": body }, "parent": { "id": parent } }))
        }
    })
}

/// `event`: `approve`, `request_changes` or `comment`. Requests run in order; the flag marks
/// a request whose failure does not stop the review (GitLab's unapprove when not approved).
pub fn review_reqs(provider: &ProviderType, owner: &str, repo: &str, number: u32, event: &str, body: &str) -> Result<Vec<(Req, bool)>, String> {
    let body = body.trim();
    let mut reqs: Vec<(Req, bool)> = Vec::new();
    match provider {
        ProviderType::GitHub => {
            let gh_event = match event {
                "approve" => "APPROVE",
                "request_changes" => "REQUEST_CHANGES",
                "comment" => "COMMENT",
                _ => return Err(format!("Unknown review '{}'", event)),
            };
            if gh_event != "APPROVE" && body.is_empty() {
                return Err("Write what should change".into());
            }
            reqs.push((Req::with(Method::Post, format!("{}/reviews", gh_pull(owner, repo, number)?), json!({ "event": gh_event, "body": body })), false));
        }
        ProviderType::GitLab => {
            let base = gl_mr(owner, repo, number)?;
            match event {
                "approve" | "request_changes" | "comment" => {}
                _ => return Err(format!("Unknown review '{}'", event)),
            }
            if body.is_empty() && event != "approve" {
                return Err(if event == "comment" { "Write a comment".into() } else { "Write what should change".into() });
            }
            // The note goes first: it is what the author must read, whatever happens next.
            if !body.is_empty() {
                reqs.push((Req::with(Method::Post, format!("{}/notes", base), json!({ "body": body })), false));
            }
            match event {
                "approve" => reqs.push((Req::with(Method::Post, format!("{}/approve", base), json!({})), false)),
                // No REST "request changes": withdraw my approval, which fails (404) when there is none.
                "request_changes" => reqs.push((Req::with(Method::Post, format!("{}/unapprove", base), json!({})), true)),
                _ => {}
            }
        }
        ProviderType::Bitbucket => {
            let base = bb_pull(owner, repo, number)?;
            match event {
                "approve" => reqs.push((Req::bare(Method::Post, format!("{}/approve", base)), false)),
                "request_changes" => reqs.push((Req::bare(Method::Post, format!("{}/request-changes", base)), false)),
                "comment" => {}
                _ => return Err(format!("Unknown review '{}'", event)),
            }
            if !body.is_empty() {
                reqs.push((Req::with(Method::Post, format!("{}/comments", base), json!({ "content": { "raw": body } })), false));
            } else if event == "comment" {
                return Err("Write a comment".into());
            }
        }
    }
    Ok(reqs)
}

/// The ref path of a branch, each segment escaped (`feat/x` → `feat/x`, `a b` → `a%20b`).
fn branch_ref_path(branch: &str) -> Result<String, String> {
    branch.split('/').map(path_segment).collect::<Result<Vec<_>, _>>().map(|s| s.join("/"))
}

/// The head branch lives in the repository the pull request targets. Unknown (a deleted fork,
/// a missing field) counts as another repository.
pub fn same_repository(provider: &ProviderType, pr: &Value) -> bool {
    match provider {
        ProviderType::GitHub => {
            let (head, base) = (pr["head"]["repo"]["full_name"].as_str(), pr["base"]["repo"]["full_name"].as_str());
            head.is_some() && head == base
        }
        ProviderType::GitLab => {
            let (src, dst) = (&pr["source_project_id"], &pr["target_project_id"]);
            src.as_u64().is_some() && src == dst
        }
        ProviderType::Bitbucket => {
            let (src, dst) = (pr["source"]["repository"]["full_name"].as_str(), pr["destination"]["repository"]["full_name"].as_str());
            src.is_some() && src == dst
        }
    }
}

/// What a merge relies on, read from the service right before merging (never from the UI).
#[derive(Debug, Clone, PartialEq)]
pub struct MergeFacts {
    pub head_branch: String,
    pub head_sha: Option<String>,
    pub same_repo: bool,
}

pub fn merge_facts(provider: &ProviderType, pr: &Value) -> MergeFacts {
    let parsed = pulls::parse_pr(provider, pr);
    MergeFacts { head_branch: parsed.head_branch, head_sha: parsed.head_sha, same_repo: same_repository(provider, pr) }
}

/// The merge request itself. `sha` makes GitHub and GitLab refuse when commits were pushed
/// after the reviewed head; the head branch is removed by the service only when it lives in
/// this repository (GitLab, Bitbucket). GitHub's deletion is a separate, checked step.
pub fn merge_req(provider: &ProviderType, owner: &str, repo: &str, number: u32, method: &str, facts: &MergeFacts, delete_branch: bool) -> Result<Req, String> {
    if !["merge", "squash", "rebase"].contains(&method) {
        return Err(format!("Unknown merge method '{}'", method));
    }
    let delete = delete_branch && facts.same_repo;
    Ok(match provider {
        ProviderType::GitHub => {
            let mut body = json!({ "merge_method": method });
            if let Some(sha) = &facts.head_sha {
                body["sha"] = json!(sha);
            }
            Req::with(Method::Put, format!("{}/merge", gh_pull(owner, repo, number)?), body)
        }
        ProviderType::GitLab => {
            if method == "rebase" {
                return Err("GitLab merges with the project's merge method: choose Merge or Squash".into());
            }
            let mut body = json!({ "squash": method == "squash", "should_remove_source_branch": delete });
            if let Some(sha) = &facts.head_sha {
                body["sha"] = json!(sha);
            }
            Req::with(Method::Put, format!("{}/merge", gl_mr(owner, repo, number)?), body)
        }
        ProviderType::Bitbucket => {
            let strategy = match method {
                "squash" => "squash",
                "rebase" => "fast_forward",
                _ => "merge_commit",
            };
            Req::with(
                Method::Post,
                format!("{}/merge", bb_pull(owner, repo, number)?),
                json!({ "merge_strategy": strategy, "close_source_branch": delete }),
            )
        }
    })
}

/// GitHub: the head branch is deleted only when it is in this repository and still points at
/// the merged head (nothing was pushed to it meanwhile).
pub fn gh_branch_ref(owner: &str, repo: &str, branch: &str) -> Result<String, String> {
    Ok(format!("{}/git/ref/heads/{}", github::repo_path(owner, repo)?, branch_ref_path(branch)?))
}

pub fn gh_delete_branch_req(owner: &str, repo: &str, branch: &str) -> Result<Req, String> {
    Ok(Req::bare(Method::Delete, format!("{}/git/refs/heads/{}", github::repo_path(owner, repo)?, branch_ref_path(branch)?)))
}

/// Merges, refusing when the head moved since `expected_sha` (what the user reviewed). Returns
/// a warning when the merge succeeded but the branch was kept.
pub async fn merge(api: &Api, owner: &str, repo: &str, number: u32, method: &str, delete_branch: bool, expected_sha: Option<&str>) -> Result<Option<String>, String> {
    let provider = api.account.provider.clone();
    let path = match provider {
        ProviderType::GitHub => gh_pull(owner, repo, number)?,
        ProviderType::GitLab => gl_mr(owner, repo, number)?,
        ProviderType::Bitbucket => bb_pull(owner, repo, number)?,
    };
    let pr = api.send(&Req::get(path)).await?;
    let facts = merge_facts(&provider, &pr);
    if let (Some(expected), Some(now)) = (expected_sha, facts.head_sha.as_deref()) {
        if expected != now {
            return Err("New commits were pushed since this view was loaded: reload it and review them before merging".into());
        }
    }
    api.send(&merge_req(&provider, owner, repo, number, method, &facts, delete_branch)?).await.map_err(|e| {
        if e.contains("Head branch was modified") || e.contains("SHA does not match") {
            "New commits were pushed to the branch: reload and review them before merging".to_string()
        } else {
            e
        }
    })?;
    if !delete_branch {
        return Ok(None);
    }
    if !facts.same_repo {
        return Ok(Some(format!("{} belongs to another repository (a fork): it was kept", facts.head_branch)));
    }
    if provider != ProviderType::GitHub {
        return Ok(None);
    }
    let tip = api.send(&Req::get(gh_branch_ref(owner, repo, &facts.head_branch)?)).await.ok().and_then(|r| text(&r["object"]["sha"]));
    if tip.is_none() || tip != facts.head_sha {
        return Ok(Some(format!("{} moved after the merge: it was kept", facts.head_branch)));
    }
    api.send(&gh_delete_branch_req(owner, repo, &facts.head_branch)?).await.map(|_| None).or_else(|e| Ok(Some(format!("Merged, but {} was kept: {}", facts.head_branch, e))))
}

/// `open`: false closes (declines on Bitbucket), true reopens.
pub fn state_req(provider: &ProviderType, owner: &str, repo: &str, number: u32, open: bool) -> Result<Req, String> {
    Ok(match provider {
        ProviderType::GitHub => Req::with(Method::Patch, gh_pull(owner, repo, number)?, json!({ "state": if open { "open" } else { "closed" } })),
        ProviderType::GitLab => Req::with(Method::Put, gl_mr(owner, repo, number)?, json!({ "state_event": if open { "reopen" } else { "close" } })),
        ProviderType::Bitbucket if !open => Req::bare(Method::Post, format!("{}/decline", bb_pull(owner, repo, number)?)),
        ProviderType::Bitbucket => return Err("Bitbucket cannot reopen a declined pull request".into()),
    })
}

/// GitLab marks drafts by a title prefix.
pub fn strip_draft_prefix(title: &str) -> String {
    let t = title.trim_start();
    for prefix in ["Draft:", "[Draft]", "(Draft)", "draft:", "WIP:", "[WIP]"] {
        if let Some(rest) = t.strip_prefix(prefix) {
            return rest.trim_start().to_string();
        }
    }
    t.to_string()
}

/// The reference marks no field required, but PUT has been reported to reject a body without
/// `title`, so the current title is sent back unchanged; the description is left out and kept.
pub fn bb_ready_req(owner: &str, repo: &str, number: u32, title: &str) -> Result<Req, String> {
    Ok(Req::with(Method::Put, bb_pull(owner, repo, number)?, json!({ "title": title, "draft": false })))
}

pub const GH_READY_MUTATION: &str =
    "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }";

pub async fn mark_ready(api: &Api, owner: &str, repo: &str, number: u32) -> Result<(), String> {
    match api.account.provider {
        ProviderType::GitHub => {
            let pr = api.send(&Req::get(gh_pull(owner, repo, number)?)).await?;
            let id = text(&pr["node_id"]).ok_or("GitHub: missing pull request id")?;
            api.graphql(GH_READY_MUTATION, json!({ "id": id })).await.map(|_| ())
        }
        ProviderType::GitLab => {
            let base = gl_mr(owner, repo, number)?;
            let mr = api.send(&Req::get(base.clone())).await?;
            let title = strip_draft_prefix(mr["title"].as_str().unwrap_or(""));
            api.send(&Req::with(Method::Put, base, json!({ "title": title }))).await.map(|_| ())
        }
        ProviderType::Bitbucket => {
            let pr = api.send(&Req::get(bb_pull(owner, repo, number)?)).await?;
            let title = pr["title"].as_str().ok_or("Bitbucket: missing pull request title")?;
            api.send(&bb_ready_req(owner, repo, number, title)?).await.map(|_| ())
        }
    }
}

/// Runs the requests in order; a failing optional one is skipped.
pub async fn run_all(api: &Api, reqs: &[(Req, bool)]) -> Result<(), String> {
    for (r, optional) in reqs {
        match api.send(r).await {
            Ok(_) => {}
            Err(_) if *optional => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// Open pull requests whose head branch is `branch`, newest first (fetched by branch name).
pub fn by_branch_req(provider: &ProviderType, owner: &str, repo: &str, branch: &str) -> Result<Req, String> {
    Ok(match provider {
        ProviderType::GitHub => Req::get(format!(
            "{}/pulls?{}",
            github::repo_path(owner, repo)?,
            query(&[("state", "all"), ("head", &format!("{}:{}", owner, branch)), ("per_page", "5")])
        )),
        ProviderType::GitLab => Req::get(format!(
            "{}/merge_requests?{}",
            gitlab::project_path(owner, repo)?,
            query(&[("source_branch", branch), ("per_page", "5")])
        )),
        ProviderType::Bitbucket => Req::get(format!(
            "{}/pullrequests?{}",
            bitbucket::repo_path(owner, repo)?,
            query(&[("q", &format!("source.branch.name = \"{}\"", branch.replace('"', ""))), ("state", "OPEN"), ("state", "MERGED")])
        )),
    })
}

pub fn parse_by_branch(provider: &ProviderType, body: &Value) -> Vec<PR> {
    pulls::parse_list(provider, body, "all")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_reviewers_keep_decisions_over_later_comments() {
        let pr = json!({"requested_reviewers": [{"login": "dee"}]});
        let reviews = json!([
            {"user": {"login": "ann"}, "state": "CHANGES_REQUESTED"},
            {"user": {"login": "ann"}, "state": "APPROVED"},
            {"user": {"login": "ann"}, "state": "COMMENTED"},
            {"user": {"login": "bob"}, "state": "COMMENTED"},
            {"user": {"login": "cid"}, "state": "PENDING"}
        ]);
        let r = gh_reviewers(&pr, &reviews);
        let pairs: Vec<(String, String)> = r.into_iter().map(|r| (r.login, r.state)).collect();
        assert_eq!(pairs, vec![
            ("ann".into(), "approved".into()),
            ("bob".into(), "commented".into()),
            ("dee".into(), "pending".into()),
        ]);
    }

    #[test]
    fn github_threads_and_checks() {
        let comments = json!([
            {"id": 10, "user": {"login": "ann"}, "body": "nit", "path": "src/a.rs", "line": 4, "created_at": "2026-10-01T00:00:00Z"},
            {"id": 11, "in_reply_to_id": 10, "user": {"login": "bob"}, "body": "fixed", "path": "src/a.rs"},
            {"id": 12, "user": {"login": "ann"}, "body": "other", "path": "b.rs", "line": null, "original_line": 9},
            {"id": 13, "user": {"login": "ann"}, "body": "```suggestion\nx\n```", "path": "c.rs", "line": 12, "start_line": 10, "side": "RIGHT"},
            {"id": 14, "user": {"login": "ann"}, "body": "gone", "path": "d.rs", "line": 3, "side": "LEFT"}
        ]);
        let t = gh_threads(&comments);
        assert_eq!(t.len(), 4);
        assert!(t[3].old_side && !t[2].old_side);
        assert_eq!((t[0].id.as_str(), t[0].comments.len(), t[0].line), ("10", 2, Some(4)));
        assert!(!t[0].outdated);
        assert_eq!(t[1].line, Some(9));
        assert!(t[1].outdated, "no current line: the code changed");
        assert_eq!((t[2].start_line, t[2].line, t[2].outdated), (Some(10), Some(12), false));
        let runs = json!({"check_runs": [
            {"name": "build", "status": "completed", "conclusion": "success", "html_url": "https://x/1"},
            {"name": "lint", "status": "completed", "conclusion": "failure"},
            {"name": "e2e", "status": "in_progress", "conclusion": null}
        ]});
        let checks = gh_check_runs(&runs);
        assert_eq!(checks.iter().map(|c| c.state.clone()).collect::<Vec<_>>(), vec![StatusState::Success, StatusState::Failure, StatusState::Pending]);
        assert_eq!(overall(&checks), StatusState::Failure);
        assert_eq!(overall(&checks[2..]), StatusState::Pending);
        assert_eq!(overall(&[]), StatusState::Unknown);
        assert_eq!(gh_merge_methods(&json!({"allow_merge_commit": false, "allow_squash_merge": true, "allow_rebase_merge": false})), vec!["squash"]);
        assert_eq!(gh_merge_methods(&json!({})), vec!["merge", "squash", "rebase"]);
    }

    #[test]
    fn gitlab_discussions_reviewers_and_mergeability() {
        let d = json!([
            {"id": "d1", "individual_note": true, "notes": [{"id": 1, "body": "LGTM", "author": {"username": "ann"}, "system": false}]},
            {"id": "d2", "individual_note": true, "notes": [{"id": 2, "body": "added 1 commit", "system": true}]},
            {"id": "d3", "individual_note": false, "notes": [
                {"id": 3, "body": "why?", "author": {"username": "bob"}, "position": {"new_path": "a.c", "new_line": 7, "head_sha": "abc123"}, "resolvable": true, "resolved": true},
                {"id": 4, "body": "because", "author": {"username": "ann"}, "resolvable": true, "resolved": true}
            ]}
        ]);
        let (general, threads) = gl_discussions(&d);
        assert_eq!(general.len(), 1);
        assert_eq!(general[0].body, "LGTM");
        assert_eq!(threads.len(), 1);
        assert_eq!((threads[0].id.as_str(), threads[0].path.as_deref(), threads[0].line, threads[0].resolved), ("d3", Some("a.c"), Some(7), true));
        assert_eq!(threads[0].commit.as_deref(), Some("abc123"));
        let mr = json!({"reviewers": [{"username": "ann"}, {"username": "bob"}]});
        let approvals = json!({"approved_by": [{"user": {"username": "bob"}}, {"user": {"username": "cid"}}]});
        let r: Vec<(String, String)> = gl_reviewers(&mr, &approvals).into_iter().map(|r| (r.login, r.state)).collect();
        assert_eq!(r, vec![("ann".into(), "pending".into()), ("bob".into(), "approved".into()), ("cid".into(), "approved".into())]);
        assert_eq!(gl_mergeable(&json!({"detailed_merge_status": "mergeable"})), Some(true));
        assert_eq!(gl_mergeable(&json!({"detailed_merge_status": "broken_status"})), Some(false));
        assert_eq!(gl_mergeable(&json!({"merge_status": "checking"})), None);
        assert!(gl_has_conflicts(&json!({"detailed_merge_status": "broken_status"})));
        assert!(!gl_has_conflicts(&json!({"detailed_merge_status": "not_approved"})));
        assert_eq!(gl_merge_blocker(&json!({"detailed_merge_status": "not_approved"})).as_deref(), Some("It needs approval before it can be merged."));
        assert_eq!(gl_merge_blocker(&json!({"detailed_merge_status": "broken_status"})), None);
        assert_eq!(gh_merge_blocker(&json!({"mergeable": false, "mergeable_state": "dirty"})), None);
        assert!(gh_merge_blocker(&json!({"mergeable": false, "mergeable_state": "blocked"})).is_some());
    }

    #[test]
    fn bitbucket_comments_and_reviewers() {
        let c = json!({"values": [
            {"id": 1, "content": {"raw": "general"}, "user": {"display_name": "Ann"}},
            {"id": 2, "content": {"raw": "inline"}, "user": {"display_name": "Bob"}, "inline": {"path": "x.py", "to": 3}},
            {"id": 3, "content": {"raw": "reply"}, "user": {"display_name": "Ann"}, "parent": {"id": 2}},
            {"id": 4, "content": {"raw": "gone"}, "deleted": true}
        ]});
        let (general, threads) = bb_comments(&c);
        assert_eq!(general.iter().map(|c| c.body.as_str()).collect::<Vec<_>>(), vec!["general"]);
        assert_eq!(threads.len(), 1);
        assert_eq!((threads[0].id.as_str(), threads[0].comments.len(), threads[0].line), ("2", 2, Some(3)));
        let pr = json!({"participants": [
            {"user": {"nickname": "ann"}, "role": "REVIEWER", "approved": true},
            {"user": {"nickname": "bob"}, "role": "REVIEWER", "approved": false, "state": "changes_requested"},
            {"user": {"nickname": "cid"}, "role": "PARTICIPANT", "approved": false, "state": null}
        ]});
        let r: Vec<(String, String)> = bb_reviewers(&pr).into_iter().map(|r| (r.login, r.state)).collect();
        assert_eq!(r, vec![("ann".into(), "approved".into()), ("bob".into(), "changes_requested".into())]);
    }

    #[test]
    fn files_become_one_unified_diff() {
        let gh = json!([
            {"filename": "src/new.rs", "status": "added", "patch": "@@ -0,0 +1 @@\n+fn x() {}"},
            {"filename": "b.txt", "previous_filename": "a.txt", "status": "renamed", "patch": null},
            {"filename": "logo.png", "status": "modified"},
            {"filename": "gone.rs", "status": "removed", "patch": "@@ -1 +0,0 @@\n-x"}
        ]);
        let f = gh_files(&gh);
        assert_eq!(f.files, 4);
        assert!(f.diff.starts_with("diff --git a/src/new.rs b/src/new.rs\nnew file mode 100644\n--- /dev/null\n+++ b/src/new.rs\n@@ -0,0 +1 @@\n+fn x() {}\n"), "{}", f.diff);
        assert!(f.diff.contains("diff --git a/a.txt b/b.txt\nrename from a.txt\nrename to b.txt\n"));
        assert!(f.diff.contains("Binary files a/logo.png and b/logo.png differ\n"));
        assert!(f.diff.contains("deleted file mode 100644\n--- a/gone.rs\n+++ /dev/null\n"));
        let gl = json!({"changes": [{"old_path": "a", "new_path": "a", "diff": "@@ -1 +1 @@\n-a\n+b\n"}]});
        assert_eq!(gl_files(&gl).diff, "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b\n");
    }

    #[test]
    fn action_requests() {
        let gh = ProviderType::GitHub;
        let gl = ProviderType::GitLab;
        let bb = ProviderType::Bitbucket;
        assert_eq!(comment_req(&gh, "o", "r", 7, "hi").unwrap().path, "/repos/o/r/issues/7/comments");
        assert_eq!(comment_req(&gl, "g", "a", 7, "hi").unwrap().path, "/projects/g%2Fa/merge_requests/7/notes");
        assert_eq!(comment_req(&bb, "t", "a", 7, "hi").unwrap().body.unwrap()["content"]["raw"], "hi");
        assert_eq!(reply_req(&gh, "o", "r", 7, "10", "ok").unwrap().path, "/repos/o/r/pulls/7/comments/10/replies");
        assert_eq!(reply_req(&gl, "g", "a", 7, "d3", "ok").unwrap().path, "/projects/g%2Fa/merge_requests/7/discussions/d3/notes");
        assert_eq!(reply_req(&bb, "t", "a", 7, "2", "ok").unwrap().body.unwrap()["parent"]["id"], 2);
        assert!(reply_req(&gh, "o", "r", 7, "../x", "ok").is_err());

        let r = review_reqs(&gh, "o", "r", 7, "request_changes", "fix it").unwrap();
        assert_eq!(r[0].0.body.as_ref().unwrap()["event"], "REQUEST_CHANGES");
        assert!(review_reqs(&gh, "o", "r", 7, "request_changes", " ").is_err());
        assert_eq!(review_reqs(&gh, "o", "r", 7, "approve", "").unwrap().len(), 1);
        let r = review_reqs(&gl, "g", "a", 7, "approve", "nice").unwrap();
        assert_eq!(r.iter().map(|q| q.0.path.as_str()).collect::<Vec<_>>(), vec!["/projects/g%2Fa/merge_requests/7/notes", "/projects/g%2Fa/merge_requests/7/approve"]);
        // The note is posted first; withdrawing an approval that does not exist must not stop it.
        let r = review_reqs(&gl, "g", "a", 7, "request_changes", "no").unwrap();
        assert_eq!((r[0].0.path.as_str(), r[0].1), ("/projects/g%2Fa/merge_requests/7/notes", false));
        assert_eq!((r[1].0.path.as_str(), r[1].1), ("/projects/g%2Fa/merge_requests/7/unapprove", true));
        assert!(review_reqs(&gl, "g", "a", 7, "request_changes", "").is_err());
        assert_eq!(review_reqs(&bb, "t", "a", 7, "request_changes", "").unwrap()[0].0.path, "/repositories/t/a/pullrequests/7/request-changes");

        let same = MergeFacts { head_branch: "feat/a b".into(), head_sha: Some("abc".into()), same_repo: true };
        let m = merge_req(&gh, "o", "r", 7, "squash", &same, true).unwrap();
        assert_eq!(m.method, Method::Put);
        assert_eq!(m.body.as_ref().unwrap(), &json!({"merge_method": "squash", "sha": "abc"}));
        assert_eq!(gh_delete_branch_req("o", "r", "feat/a b").unwrap().path, "/repos/o/r/git/refs/heads/feat/a%20b");
        assert_eq!(gh_branch_ref("o", "r", "feat/x").unwrap(), "/repos/o/r/git/ref/heads/feat/x");
        assert!(merge_req(&gh, "o", "r", 7, "x", &same, false).is_err());
        let m = merge_req(&gl, "g", "a", 7, "squash", &same, true).unwrap();
        assert_eq!(m.body.as_ref().unwrap(), &json!({"squash": true, "should_remove_source_branch": true, "sha": "abc"}));
        let fork = MergeFacts { same_repo: false, ..same.clone() };
        assert_eq!(merge_req(&gl, "g", "a", 7, "merge", &fork, true).unwrap().body.unwrap()["should_remove_source_branch"], false);
        assert_eq!(merge_req(&bb, "t", "a", 7, "merge", &fork, true).unwrap().body.unwrap()["close_source_branch"], false);
        assert!(merge_req(&gl, "g", "a", 7, "rebase", &same, false).is_err());
        assert_eq!(merge_req(&bb, "t", "a", 7, "rebase", &same, false).unwrap().body.unwrap()["merge_strategy"], "fast_forward");

        assert_eq!(state_req(&gh, "o", "r", 7, false).unwrap().body.unwrap()["state"], "closed");
        assert_eq!(state_req(&gl, "g", "a", 7, true).unwrap().body.unwrap()["state_event"], "reopen");
        assert_eq!(state_req(&bb, "t", "a", 7, false).unwrap().path, "/repositories/t/a/pullrequests/7/decline");
        assert!(state_req(&bb, "t", "a", 7, true).is_err());

        assert_eq!(strip_draft_prefix("Draft: Add x"), "Add x");
        assert_eq!(strip_draft_prefix("[Draft] Add x"), "Add x");
        assert_eq!(strip_draft_prefix("Add x"), "Add x");
        let r = bb_ready_req("t", "a", 7, "Add x").unwrap();
        assert_eq!((r.method, r.path.as_str()), (Method::Put, "/repositories/t/a/pullrequests/7"));
        assert_eq!(r.body.unwrap(), json!({"title": "Add x", "draft": false}));
    }

    #[test]
    fn notes_report_failures_and_cut_lists() {
        let mut notes = Notes::default();
        let v: Value = notes.take("Approvals", Err("GitLab: 403 Forbidden".to_string()));
        assert!(v.is_null());
        let ok: Vec<PrCheck> = notes.take("Checks", Ok(vec![]));
        assert!(ok.is_empty());
        let cut = notes.paged("Comments", Ok(Paged { items: vec![json!(1), json!(2)], truncated: true }));
        assert_eq!(cut, json!([1, 2]));
        assert_eq!(notes.paged("Reviews", Ok(Paged::default())), json!([]));
        assert_eq!(notes.0, vec![
            "Approvals could not be loaded: GitLab: 403 Forbidden".to_string(),
            "Only the first 2 comments are shown".to_string(),
        ]);
    }

    #[test]
    fn deleted_forks_are_never_this_repository() {
        let gh = ProviderType::GitHub;
        let same = json!({"head": {"ref": "develop", "sha": "1", "repo": {"full_name": "o/r"}}, "base": {"repo": {"full_name": "o/r"}}});
        assert!(same_repository(&gh, &same));
        let deleted = json!({"head": {"ref": "develop", "sha": "1", "repo": null}, "base": {"repo": {"full_name": "o/r"}}});
        assert!(!same_repository(&gh, &deleted));
        let facts = merge_facts(&gh, &deleted);
        assert_eq!((facts.head_branch.as_str(), facts.head_sha.as_deref(), facts.same_repo), ("develop", Some("1"), false));
        let fork = json!({"head": {"repo": {"full_name": "jane/r"}}, "base": {"repo": {"full_name": "o/r"}}});
        assert!(!same_repository(&gh, &fork));
        assert!(same_repository(&ProviderType::GitLab, &json!({"source_project_id": 3, "target_project_id": 3})));
        assert!(!same_repository(&ProviderType::GitLab, &json!({"source_project_id": null, "target_project_id": null})));
        assert!(!same_repository(&ProviderType::Bitbucket, &json!({"source": {"repository": null}, "destination": {"repository": {"full_name": "t/a"}}})));
    }

    #[test]
    fn branch_lookup_requests() {
        assert_eq!(by_branch_req(&ProviderType::GitHub, "o", "r", "feat/x").unwrap().path, "/repos/o/r/pulls?state=all&head=o%3Afeat%2Fx&per_page=5");
        assert_eq!(by_branch_req(&ProviderType::GitLab, "g", "a", "f").unwrap().path, "/projects/g%2Fa/merge_requests?source_branch=f&per_page=5");
        assert!(by_branch_req(&ProviderType::Bitbucket, "t", "a", "f").unwrap().path.contains("q=source.branch.name+%3D+%22f%22"));
    }
}
