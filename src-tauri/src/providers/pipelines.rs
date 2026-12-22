//! CI runs of a hosted repository: GitHub Actions workflow runs and GitLab pipelines, their
//! jobs and logs, cancel / re-run / retry, and starting a new run on a branch.

use super::api::{query, Api, Method, Req};
use super::types::epoch;
use super::{github, gitlab, ProviderType};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// One workflow run (GitHub) or pipeline (GitLab). `status` is normalized: `queued`,
/// `running`, `manual`, `success`, `failure`, `cancelled` or `skipped`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PipelineRun {
    pub id: u64,
    /// Run number (GitHub) or project-level `iid` (GitLab).
    pub number: u64,
    /// Workflow name (GitHub); empty for GitLab pipelines.
    pub name: String,
    /// Commit subject or run title when the service gives one.
    pub title: String,
    pub branch: Option<String>,
    pub sha: String,
    pub status: String,
    /// What started it: `push`, `pull_request`, `workflow_dispatch`, `merge_request_event`…
    pub event: String,
    pub actor: String,
    pub url: String,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PipelineStep {
    pub name: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PipelineJob {
    pub id: u64,
    pub name: String,
    /// GitLab stage; GitHub jobs have none.
    pub stage: Option<String>,
    pub status: String,
    pub started_at: u64,
    pub finished_at: u64,
    pub url: String,
    pub allow_failure: bool,
    pub steps: Vec<PipelineStep>,
}

/// A GitHub workflow that a run can be started from (`workflow_dispatch`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Workflow {
    pub id: u64,
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct PipelineFilter {
    #[serde(default)]
    pub branch: Option<String>,
    /// Normalized status to keep (see `PipelineRun::status`); empty keeps every run.
    #[serde(default)]
    pub status: Option<String>,
}

/// Longest log kept, from its end: the end is where a failure is explained.
const LOG_MAX: usize = 256 * 1024;

fn text(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}

/// Bitbucket Pipelines are not covered.
fn unsupported(_provider: &ProviderType) -> Result<Req, String> {
    Err("Pipelines are available for GitHub and GitLab repositories".into())
}

pub fn github_status(status: &str, conclusion: &str) -> String {
    match status {
        "completed" => match conclusion {
            "success" => "success",
            "failure" | "timed_out" | "startup_failure" => "failure",
            "cancelled" => "cancelled",
            "action_required" => "manual",
            _ => "skipped",
        },
        "in_progress" => "running",
        "waiting" | "action_required" => "manual",
        _ => "queued",
    }
    .to_string()
}

pub fn gitlab_status(status: &str) -> String {
    match status {
        "running" => "running",
        "success" => "success",
        "failed" => "failure",
        "canceled" | "cancelled" => "cancelled",
        "skipped" => "skipped",
        "manual" => "manual",
        _ => "queued",
    }
    .to_string()
}

/// The service's own status words for a normalized one (list filters).
fn status_query(provider: &ProviderType, status: &str) -> Option<&'static str> {
    Some(match (provider, status) {
        (ProviderType::GitHub, "queued") => "queued",
        (ProviderType::GitHub, "running") => "in_progress",
        (ProviderType::GitHub, "success") => "success",
        (ProviderType::GitHub, "failure") => "failure",
        (ProviderType::GitHub, "cancelled") => "cancelled",
        (ProviderType::GitHub, "manual") => "action_required",
        (ProviderType::GitHub, "skipped") => "skipped",
        (ProviderType::GitLab, "queued") => "pending",
        (ProviderType::GitLab, "running") => "running",
        (ProviderType::GitLab, "success") => "success",
        (ProviderType::GitLab, "failure") => "failed",
        (ProviderType::GitLab, "cancelled") => "canceled",
        (ProviderType::GitLab, "manual") => "manual",
        (ProviderType::GitLab, "skipped") => "skipped",
        _ => return None,
    })
}

pub fn parse_github_run(v: &Value) -> PipelineRun {
    let title = v["display_title"].as_str().or(v["head_commit"]["message"].as_str()).unwrap_or("");
    PipelineRun {
        id: v["id"].as_u64().unwrap_or(0),
        number: v["run_number"].as_u64().unwrap_or(0),
        name: text(&v["name"]),
        title: title.lines().next().unwrap_or("").to_string(),
        branch: v["head_branch"].as_str().map(str::to_string),
        sha: text(&v["head_sha"]),
        status: github_status(v["status"].as_str().unwrap_or(""), v["conclusion"].as_str().unwrap_or("")),
        event: text(&v["event"]),
        actor: v["triggering_actor"]["login"].as_str().or(v["actor"]["login"].as_str()).unwrap_or("").to_string(),
        url: text(&v["html_url"]),
        created_at: epoch(&v["created_at"]),
        updated_at: epoch(&v["updated_at"]),
    }
}

pub fn parse_gitlab_run(v: &Value) -> PipelineRun {
    PipelineRun {
        id: v["id"].as_u64().unwrap_or(0),
        number: v["iid"].as_u64().unwrap_or(0),
        name: String::new(),
        // Only the single-pipeline answer has these; lists leave them out.
        title: v["name"].as_str().unwrap_or("").to_string(),
        branch: v["ref"].as_str().map(str::to_string),
        sha: text(&v["sha"]),
        status: gitlab_status(v["status"].as_str().unwrap_or("")),
        event: text(&v["source"]),
        actor: text(&v["user"]["username"]),
        url: text(&v["web_url"]),
        created_at: epoch(&v["created_at"]),
        updated_at: epoch(&v["updated_at"]),
    }
}

pub fn parse_run(provider: &ProviderType, v: &Value) -> PipelineRun {
    match provider {
        ProviderType::GitLab => parse_gitlab_run(v),
        _ => parse_github_run(v),
    }
}

pub fn parse_github_job(v: &Value) -> PipelineJob {
    PipelineJob {
        id: v["id"].as_u64().unwrap_or(0),
        name: text(&v["name"]),
        stage: None,
        status: github_status(v["status"].as_str().unwrap_or(""), v["conclusion"].as_str().unwrap_or("")),
        started_at: epoch(&v["started_at"]),
        finished_at: epoch(&v["completed_at"]),
        url: text(&v["html_url"]),
        allow_failure: false,
        steps: v["steps"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|s| PipelineStep {
                name: text(&s["name"]),
                status: github_status(s["status"].as_str().unwrap_or(""), s["conclusion"].as_str().unwrap_or("")),
            })
            .collect(),
    }
}

pub fn parse_gitlab_job(v: &Value) -> PipelineJob {
    PipelineJob {
        id: v["id"].as_u64().unwrap_or(0),
        name: text(&v["name"]),
        stage: v["stage"].as_str().map(str::to_string),
        status: gitlab_status(v["status"].as_str().unwrap_or("")),
        started_at: epoch(&v["started_at"]),
        finished_at: epoch(&v["finished_at"]),
        url: text(&v["web_url"]),
        allow_failure: v["allow_failure"].as_bool().unwrap_or(false),
        steps: Vec::new(),
    }
}

pub fn list_req(provider: &ProviderType, owner: &str, repo: &str, f: &PipelineFilter) -> Result<Req, String> {
    let branch = f.branch.as_deref().map(str::trim).filter(|b| !b.is_empty());
    let status = f.status.as_deref().and_then(|s| status_query(provider, s));
    match provider {
        ProviderType::GitHub => {
            let mut pairs: Vec<(&str, &str)> = vec![("per_page", "30")];
            if let Some(b) = branch {
                pairs.push(("branch", b));
            }
            if let Some(s) = status {
                pairs.push(("status", s));
            }
            Ok(Req::get(format!("{}/actions/runs?{}", github::repo_path(owner, repo)?, query(&pairs))))
        }
        ProviderType::GitLab => {
            let mut pairs: Vec<(&str, &str)> = vec![("per_page", "30"), ("order_by", "id"), ("sort", "desc")];
            if let Some(b) = branch {
                pairs.push(("ref", b));
            }
            if let Some(s) = status {
                pairs.push(("status", s));
            }
            Ok(Req::get(format!("{}/pipelines?{}", gitlab::project_path(owner, repo)?, query(&pairs))))
        }
        p => unsupported(p),
    }
}

pub fn parse_list(provider: &ProviderType, body: &Value) -> Vec<PipelineRun> {
    let items = match provider {
        ProviderType::GitHub => body["workflow_runs"].as_array(),
        _ => body.as_array(),
    };
    items.into_iter().flatten().map(|v| parse_run(provider, v)).collect()
}

pub fn run_req(provider: &ProviderType, owner: &str, repo: &str, id: u64) -> Result<Req, String> {
    match provider {
        ProviderType::GitHub => Ok(Req::get(format!("{}/actions/runs/{}", github::repo_path(owner, repo)?, id))),
        ProviderType::GitLab => Ok(Req::get(format!("{}/pipelines/{}", gitlab::project_path(owner, repo)?, id))),
        p => unsupported(p),
    }
}

pub fn jobs_req(provider: &ProviderType, owner: &str, repo: &str, id: u64) -> Result<Req, String> {
    match provider {
        // GitHub lists the latest attempt of each job by default.
        ProviderType::GitHub => Ok(Req::get(format!("{}/actions/runs/{}/jobs?per_page=100", github::repo_path(owner, repo)?, id))),
        ProviderType::GitLab => Ok(Req::get(format!("{}/pipelines/{}/jobs?per_page=100", gitlab::project_path(owner, repo)?, id))),
        p => unsupported(p),
    }
}

pub fn parse_jobs(provider: &ProviderType, body: &Value) -> Vec<PipelineJob> {
    match provider {
        ProviderType::GitHub => body["jobs"].as_array().into_iter().flatten().map(parse_github_job).collect(),
        _ => {
            // GitLab lists jobs newest first; show them in stage order as the pipeline runs them.
            let mut jobs: Vec<PipelineJob> = body.as_array().into_iter().flatten().map(parse_gitlab_job).collect();
            jobs.reverse();
            jobs
        }
    }
}

pub fn log_req(provider: &ProviderType, owner: &str, repo: &str, job: u64) -> Result<Req, String> {
    match provider {
        ProviderType::GitHub => Ok(Req::get(format!("{}/actions/jobs/{}/logs", github::repo_path(owner, repo)?, job))),
        ProviderType::GitLab => Ok(Req::get(format!("{}/jobs/{}/trace", gitlab::project_path(owner, repo)?, job))),
        p => unsupported(p),
    }
}

/// `action`: `cancel`, `rerun` (the whole run) or `rerun_failed` (GitLab retries failed jobs).
pub fn run_action_req(provider: &ProviderType, owner: &str, repo: &str, id: u64, action: &str) -> Result<Req, String> {
    let path = match (provider, action) {
        (ProviderType::GitHub, "cancel") => format!("{}/actions/runs/{}/cancel", github::repo_path(owner, repo)?, id),
        (ProviderType::GitHub, "rerun") => format!("{}/actions/runs/{}/rerun", github::repo_path(owner, repo)?, id),
        (ProviderType::GitHub, "rerun_failed") => format!("{}/actions/runs/{}/rerun-failed-jobs", github::repo_path(owner, repo)?, id),
        (ProviderType::GitLab, "cancel") => format!("{}/pipelines/{}/cancel", gitlab::project_path(owner, repo)?, id),
        (ProviderType::GitLab, "rerun" | "rerun_failed") => format!("{}/pipelines/{}/retry", gitlab::project_path(owner, repo)?, id),
        (ProviderType::Bitbucket, _) => return unsupported(provider),
        _ => return Err(format!("Unknown pipeline action '{}'", action)),
    };
    Ok(Req::bare(Method::Post, path))
}

pub fn retry_job_req(provider: &ProviderType, owner: &str, repo: &str, job: u64) -> Result<Req, String> {
    match provider {
        ProviderType::GitHub => Ok(Req::bare(Method::Post, format!("{}/actions/jobs/{}/rerun", github::repo_path(owner, repo)?, job))),
        ProviderType::GitLab => Ok(Req::bare(Method::Post, format!("{}/jobs/{}/retry", gitlab::project_path(owner, repo)?, job))),
        p => unsupported(p),
    }
}

/// A new run on `git_ref`: a GitHub workflow (`workflow_dispatch`, needs `workflow`) or a GitLab
/// pipeline.
pub fn trigger_req(provider: &ProviderType, owner: &str, repo: &str, git_ref: &str, workflow: Option<u64>) -> Result<Req, String> {
    let git_ref = git_ref.trim();
    if git_ref.is_empty() || git_ref.starts_with('-') {
        return Err("Pick a branch or tag to run on".into());
    }
    match provider {
        ProviderType::GitHub => {
            let id = workflow.ok_or("Pick a workflow to run")?;
            Ok(Req::with(Method::Post, format!("{}/actions/workflows/{}/dispatches", github::repo_path(owner, repo)?, id), json!({ "ref": git_ref })))
        }
        ProviderType::GitLab => Ok(Req::with(Method::Post, format!("{}/pipeline", gitlab::project_path(owner, repo)?), json!({ "ref": git_ref }))),
        p => unsupported(p),
    }
}

pub fn workflows_req(owner: &str, repo: &str) -> Result<Req, String> {
    Ok(Req::get(format!("{}/actions/workflows?per_page=100", github::repo_path(owner, repo)?)))
}

pub fn parse_workflows(body: &Value) -> Vec<Workflow> {
    body["workflows"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|w| w["state"].as_str() == Some("active"))
        .map(|w| Workflow { id: w["id"].as_u64().unwrap_or(0), name: text(&w["name"]), path: text(&w["path"]) })
        .collect()
}

/// Removes ANSI escape sequences (colours, cursor moves) and GitHub's per-line timestamps,
/// and keeps the end of a long log.
pub fn clean_log(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(LOG_MAX) + 64);
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            // CSI: ESC [ params… final byte in @..~ ; other escapes: ESC + one char.
            if chars.peek() == Some(&'[') {
                chars.next();
                for n in chars.by_ref() {
                    if ('@'..='~').contains(&n) {
                        break;
                    }
                }
            } else {
                chars.next();
            }
            continue;
        }
        if c != '\r' {
            out.push(c);
        }
    }
    let out: String = out.lines().map(strip_timestamp).collect::<Vec<_>>().join("\n");
    if out.len() <= LOG_MAX {
        return out;
    }
    let mut start = out.len() - LOG_MAX;
    while !out.is_char_boundary(start) {
        start += 1;
    }
    let start = out[start..].find('\n').map(|i| start + i + 1).unwrap_or(start);
    format!("… (beginning of the log cut, {} KB shown)\n{}", LOG_MAX / 1024, &out[start..])
}

/// `2026-12-22T10:00:00.1234567Z message` → `message` (GitHub prefixes every line).
fn strip_timestamp(line: &str) -> &str {
    let b = line.as_bytes();
    let looks_like = b.len() > 20 && b[4] == b'-' && b[7] == b'-' && b[10] == b'T' && b[..4].iter().all(u8::is_ascii_digit);
    if !looks_like {
        return line;
    }
    match line.find(' ') {
        Some(i) if line[..i].ends_with('Z') => &line[i + 1..],
        _ => line,
    }
}

pub async fn list(api: &Api, owner: &str, repo: &str, f: &PipelineFilter) -> Result<Vec<PipelineRun>, String> {
    let p = api.account.provider.clone();
    Ok(parse_list(&p, &api.send(&list_req(&p, owner, repo, f)?).await?))
}

pub async fn run(api: &Api, owner: &str, repo: &str, id: u64) -> Result<PipelineRun, String> {
    let p = api.account.provider.clone();
    let body = api.send(&run_req(&p, owner, repo, id)?).await?;
    let mut run = parse_run(&p, &body);
    if p == ProviderType::GitLab && run.title.is_empty() {
        // The pipeline answer has no commit subject: ask the commit (best effort).
        if let (Ok(path), Ok(sha)) = (gitlab::project_path(owner, repo), super::path_segment(&run.sha)) {
            if let Ok(c) = api.send(&Req::get(format!("{}/repository/commits/{}", path, sha))).await {
                run.title = text(&c["title"]);
            }
        }
    }
    Ok(run)
}

pub async fn jobs(api: &Api, owner: &str, repo: &str, id: u64) -> Result<Vec<PipelineJob>, String> {
    let p = api.account.provider.clone();
    Ok(parse_jobs(&p, &api.send(&jobs_req(&p, owner, repo, id)?).await?))
}

pub async fn log(api: &Api, owner: &str, repo: &str, job: u64) -> Result<String, String> {
    let p = api.account.provider.clone();
    let req = log_req(&p, owner, repo, job)?;
    let raw = match p {
        ProviderType::GitHub => api.send_text_via_redirect(&req).await?,
        _ => api.send_text(&req).await?,
    };
    Ok(clean_log(&raw))
}

pub async fn workflows(api: &Api, owner: &str, repo: &str) -> Result<Vec<Workflow>, String> {
    if api.account.provider != ProviderType::GitHub {
        return Ok(Vec::new());
    }
    Ok(parse_workflows(&api.send(&workflows_req(owner, repo)?).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses_are_normalized() {
        assert_eq!(github_status("completed", "success"), "success");
        assert_eq!(github_status("completed", "timed_out"), "failure");
        assert_eq!(github_status("completed", "cancelled"), "cancelled");
        assert_eq!(github_status("completed", "neutral"), "skipped");
        assert_eq!(github_status("in_progress", ""), "running");
        assert_eq!(github_status("queued", ""), "queued");
        assert_eq!(github_status("waiting", ""), "manual");
        assert_eq!(gitlab_status("failed"), "failure");
        assert_eq!(gitlab_status("canceled"), "cancelled");
        assert_eq!(gitlab_status("waiting_for_resource"), "queued");
        assert_eq!(gitlab_status("manual"), "manual");
    }

    #[test]
    fn list_requests_carry_the_filters() {
        let f = PipelineFilter { branch: Some("main".into()), status: Some("failure".into()) };
        let gh = list_req(&ProviderType::GitHub, "o", "r", &f).unwrap();
        assert_eq!(gh.path, "/repos/o/r/actions/runs?per_page=30&branch=main&status=failure");
        let gl = list_req(&ProviderType::GitLab, "group/sub", "app", &f).unwrap();
        assert_eq!(gl.path, "/projects/group%2Fsub%2Fapp/pipelines?per_page=30&order_by=id&sort=desc&ref=main&status=failed");
        let none = list_req(&ProviderType::GitHub, "o", "r", &PipelineFilter::default()).unwrap();
        assert_eq!(none.path, "/repos/o/r/actions/runs?per_page=30");
        assert!(list_req(&ProviderType::Bitbucket, "o", "r", &f).is_err());
    }

    #[test]
    fn github_runs_and_jobs_parse() {
        let body = json!({"workflow_runs": [{
            "id": 7, "run_number": 42, "name": "CI", "display_title": "fix: thing\n\nbody", "head_branch": "main",
            "head_sha": "abc", "status": "completed", "conclusion": "failure", "event": "push",
            "actor": {"login": "ann"}, "html_url": "https://github.com/o/r/actions/runs/7",
            "created_at": "2026-12-22T10:00:00Z", "updated_at": "2026-12-22T10:05:00Z"
        }]});
        let runs = parse_list(&ProviderType::GitHub, &body);
        assert_eq!(runs.len(), 1);
        assert_eq!((runs[0].number, runs[0].title.as_str(), runs[0].status.as_str(), runs[0].actor.as_str()), (42, "fix: thing", "failure", "ann"));
        assert_eq!(runs[0].updated_at - runs[0].created_at, 300);

        let jobs = parse_jobs(&ProviderType::GitHub, &json!({"jobs": [{
            "id": 1, "name": "test", "status": "completed", "conclusion": "success",
            "steps": [{"name": "Checkout", "status": "completed", "conclusion": "success"}, {"name": "Test", "status": "in_progress", "conclusion": null}]
        }]}));
        assert_eq!(jobs[0].steps.iter().map(|s| s.status.as_str()).collect::<Vec<_>>(), vec!["success", "running"]);
    }

    #[test]
    fn gitlab_pipelines_and_jobs_parse() {
        let runs = parse_list(&ProviderType::GitLab, &json!([{"id": 9, "iid": 3, "ref": "dev", "sha": "def", "status": "running", "source": "push", "web_url": "u"}]));
        assert_eq!((runs[0].id, runs[0].number, runs[0].branch.as_deref(), runs[0].status.as_str()), (9, 3, Some("dev"), "running"));
        let jobs = parse_jobs(&ProviderType::GitLab, &json!([
            {"id": 2, "name": "deploy", "stage": "deploy", "status": "created"},
            {"id": 1, "name": "build", "stage": "build", "status": "success", "allow_failure": true}
        ]));
        assert_eq!(jobs.iter().map(|j| j.name.as_str()).collect::<Vec<_>>(), vec!["build", "deploy"], "stage order");
        assert!(jobs[0].allow_failure);
    }

    #[test]
    fn actions_map_to_endpoints() {
        let gh = ProviderType::GitHub;
        let gl = ProviderType::GitLab;
        assert_eq!(run_action_req(&gh, "o", "r", 7, "rerun_failed").unwrap().path, "/repos/o/r/actions/runs/7/rerun-failed-jobs");
        assert_eq!(run_action_req(&gl, "o", "r", 9, "cancel").unwrap().path, "/projects/o%2Fr/pipelines/9/cancel");
        assert_eq!(run_action_req(&gl, "o", "r", 9, "rerun").unwrap().path, "/projects/o%2Fr/pipelines/9/retry");
        assert!(run_action_req(&gh, "o", "r", 7, "delete").is_err());
        assert_eq!(retry_job_req(&gl, "o", "r", 5).unwrap().path, "/projects/o%2Fr/jobs/5/retry");
        assert_eq!(log_req(&gh, "o", "r", 5).unwrap().path, "/repos/o/r/actions/jobs/5/logs");

        let t = trigger_req(&gh, "o", "r", "main", Some(11)).unwrap();
        assert_eq!((t.path.as_str(), t.body.clone()), ("/repos/o/r/actions/workflows/11/dispatches", Some(json!({"ref": "main"}))));
        assert!(trigger_req(&gh, "o", "r", "main", None).is_err());
        assert!(trigger_req(&gl, "o", "r", "--upload-pack", None).is_err());
        assert_eq!(trigger_req(&gl, "o", "r", "v1.0", None).unwrap().path, "/projects/o%2Fr/pipeline");
    }

    #[test]
    fn only_active_workflows_are_offered() {
        let w = parse_workflows(&json!({"workflows": [
            {"id": 1, "name": "CI", "path": ".github/workflows/ci.yml", "state": "active"},
            {"id": 2, "name": "Old", "path": ".github/workflows/old.yml", "state": "disabled_manually"}
        ]}));
        assert_eq!(w, vec![Workflow { id: 1, name: "CI".into(), path: ".github/workflows/ci.yml".into() }]);
    }

    #[test]
    fn logs_lose_colours_timestamps_and_their_beginning_when_long() {
        let raw = "2026-12-22T10:00:00.1234567Z \u{1b}[32mok\u{1b}[0m\r\n\u{1b}[0Ksection_start:1:build\nplain line";
        assert_eq!(clean_log(raw), "ok\nsection_start:1:build\nplain line");
        let long = format!("{}\nlast line", "x".repeat(LOG_MAX + 10));
        let cleaned = clean_log(&long);
        assert!(cleaned.starts_with("… (beginning of the log cut"));
        assert!(cleaned.ends_with("last line"));
        assert!(cleaned.len() < LOG_MAX + 100);
    }
}
