//! One connected account (public service or self-hosted instance) and the REST calls made with
//! its token. Endpoints are described as `Req` values so they can be unit-tested without network.

use super::hosts;
use super::ProviderType;
use serde_json::Value;
use std::str::FromStr;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Account {
    pub provider: ProviderType,
    /// `None` for github.com / gitlab.com / bitbucket.org.
    pub host: Option<String>,
}

impl Account {
    /// The account named by the UI. A host must be one the user configured, so the webview can
    /// never point a stored token at another server.
    pub fn resolve(provider: &str, host: Option<&str>) -> Result<Self, String> {
        let provider = ProviderType::from_str(provider)?;
        let host = match host.map(str::trim).filter(|h| !h.is_empty()) {
            None => None,
            Some(h) => {
                let h = hosts::check_host(h)?;
                if provider == ProviderType::Bitbucket || !hosts::is_configured(&provider, &h) {
                    return Err(format!("{} is not a connected server", h));
                }
                Some(h)
            }
        };
        Ok(Account { provider, host })
    }

    pub fn public(provider: ProviderType) -> Self {
        Account { provider, host: None }
    }

    pub fn api_base(&self) -> String {
        hosts::api_base(&self.provider, self.host.as_deref())
    }

    pub fn keyring_service(&self) -> String {
        hosts::keyring_service(&self.provider, self.host.as_deref())
    }

    pub fn label(&self) -> String {
        let name = provider_label(&self.provider);
        match &self.host {
            Some(h) => format!("{} ({})", name, h),
            None => name.to_string(),
        }
    }

    pub fn token(&self) -> Result<Option<String>, String> {
        super::get_token_for(&self.keyring_service())
    }

    pub fn api(&self) -> Result<Api, String> {
        let token = self.token()?.ok_or_else(|| format!("{} is not connected (Settings › Accounts)", self.label()))?;
        Ok(Api::new(self.clone(), token))
    }
}

pub fn provider_label(p: &ProviderType) -> &'static str {
    match p {
        ProviderType::GitHub => "GitHub",
        ProviderType::GitLab => "GitLab",
        ProviderType::Bitbucket => "Bitbucket",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Put,
    Patch,
    Delete,
}

/// One REST call relative to the account's API root.
#[derive(Debug, Clone, PartialEq)]
pub struct Req {
    pub method: Method,
    /// Starts with `/`; segments built from data go through `path_segment`.
    pub path: String,
    pub body: Option<Value>,
}

impl Req {
    pub fn get(path: impl Into<String>) -> Self {
        Req { method: Method::Get, path: path.into(), body: None }
    }
    pub fn with(method: Method, path: impl Into<String>, body: Value) -> Self {
        Req { method, path: path.into(), body: Some(body) }
    }
    pub fn bare(method: Method, path: impl Into<String>) -> Self {
        Req { method, path: path.into(), body: None }
    }
}

/// `key=value&…` with every value form-encoded.
pub fn query(pairs: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

#[derive(Clone)]
pub struct Api {
    pub account: Account,
    base: String,
    token: String,
    client: reqwest::Client,
}

/// The items of several pages of a list.
#[derive(Debug, Clone, Default)]
pub struct Paged {
    pub items: Vec<Value>,
    pub truncated: bool,
}

/// `path` asking for page `page` (GitHub and GitLab number their pages).
pub fn page_path(path: &str, page: u32) -> String {
    if page <= 1 {
        return path.to_string();
    }
    format!("{}{}page={}", path, if path.contains('?') { "&" } else { "?" }, page)
}

/// Response body plus the pagination headers some lists need.
pub struct Response {
    pub body: Value,
    pub link: Option<String>,
    pub next_page: Option<String>,
    /// GitLab's `x-total` (absent past 10 000 items).
    pub total: Option<String>,
}

impl Api {
    pub fn new(account: Account, token: String) -> Self {
        let base = account.api_base();
        Api { account, base, token, client: super::http_client() }
    }

    /// An API served elsewhere (tests: a local server).
    #[cfg(test)]
    pub fn with_base(account: Account, base: &str) -> Self {
        Api { account, base: base.to_string(), token: "t".into(), client: super::http_client() }
    }

    fn builder(&self, method: Method, url: &str) -> reqwest::RequestBuilder {
        let req = match method {
            Method::Get => self.client.get(url),
            Method::Post => self.client.post(url),
            Method::Put => self.client.put(url),
            Method::Patch => self.client.patch(url),
            Method::Delete => self.client.delete(url),
        };
        authorize(&self.account.provider, req, &self.token)
    }

    async fn raw(&self, req: &Req) -> Result<reqwest::Response, String> {
        let url = format!("{}{}", self.base, req.path);
        let mut builder = self.builder(req.method, &url);
        if let Some(body) = &req.body {
            builder = builder.json(body);
        }
        let resp = builder.send().await.map_err(|e| format!("{}: {}", self.account.label(), e))?;
        if resp.status().is_success() {
            return Ok(resp);
        }
        let status = resp.status();
        let reset = rate_limit_reset(status.as_u16(), resp.headers());
        let data: Value = resp.json().await.unwrap_or_default();
        Err(format!(
            "{}: {}{}",
            self.account.label(),
            error_message(&data).unwrap_or_else(|| status.to_string()),
            reset
        ))
    }

    pub async fn send_full(&self, req: &Req) -> Result<Response, String> {
        let resp = self.raw(req).await?;
        let header = |name: &str| resp.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
        let (link, next_page, total) = (header("link"), header("x-next-page"), header("x-total"));
        let text = resp.text().await.map_err(|e| e.to_string())?;
        let body = if text.trim().is_empty() { Value::Null } else { serde_json::from_str(&text).map_err(|e| e.to_string())? };
        Ok(Response { body, link, next_page, total })
    }

    pub async fn send(&self, req: &Req) -> Result<Value, String> {
        Ok(self.send_full(req).await?.body)
    }

    /// Every page of a list (GET `req`, which sets the page size), at most `max_pages`.
    /// `truncated`: more pages were left.
    pub async fn send_paged(&self, req: &Req, max_pages: u32) -> Result<Paged, String> {
        let provider = self.account.provider.clone();
        let mut items = Vec::new();
        let mut path = req.path.clone();
        for page in 1..=max_pages.max(1) {
            if provider != ProviderType::Bitbucket {
                path = page_path(&req.path, page);
            }
            let resp = self.send_full(&Req::get(path.clone())).await?;
            match provider {
                ProviderType::Bitbucket => items.extend(resp.body["values"].as_array().cloned().unwrap_or_default()),
                _ => items.extend(resp.body.as_array().cloned().unwrap_or_default()),
            }
            if !has_next(&provider, resp.link.as_deref(), resp.next_page.as_deref(), &resp.body) {
                return Ok(Paged { items, truncated: false });
            }
            if provider == ProviderType::Bitbucket {
                // `next` is absolute: followed only on this API (the token goes with it).
                match resp.body["next"].as_str().and_then(|n| n.strip_prefix(&self.base)) {
                    Some(rest) if rest.starts_with('/') => path = rest.to_string(),
                    _ => return Ok(Paged { items, truncated: true }),
                }
            }
        }
        Ok(Paged { items, truncated: true })
    }

    pub async fn send_text(&self, req: &Req) -> Result<String, String> {
        self.raw(req).await?.text().await.map_err(|e| e.to_string())
    }

    /// GET `req` whose answer may be a redirect to another host (GitHub serves job logs from its
    /// storage through a short-lived signed URL): the target is fetched without the token.
    pub async fn send_text_via_redirect(&self, req: &Req) -> Result<String, String> {
        let url = format!("{}{}", self.base, req.path);
        let resp = self.builder(Method::Get, &url).send().await.map_err(|e| format!("{}: {}", self.account.label(), e))?;
        if resp.status().is_redirection() {
            let location = resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .filter(|l| l.starts_with("https://") || cfg!(test))
                .ok_or_else(|| format!("{}: the log download did not say where to go", self.account.label()))?
                .to_string();
            let target = self.client.get(&location).send().await.map_err(|e| format!("{}: {}", self.account.label(), e))?;
            if !target.status().is_success() {
                return Err(format!("{}: {}", self.account.label(), target.status()));
            }
            return target.text().await.map_err(|e| e.to_string());
        }
        if !resp.status().is_success() {
            let status = resp.status();
            let reset = rate_limit_reset(status.as_u16(), resp.headers());
            let data: Value = resp.json().await.unwrap_or_default();
            return Err(format!("{}: {}{}", self.account.label(), error_message(&data).unwrap_or_else(|| status.to_string()), reset));
        }
        resp.text().await.map_err(|e| e.to_string())
    }

    /// GitHub GraphQL call (same host and token as the REST API).
    pub async fn graphql(&self, query: &str, variables: Value) -> Result<Value, String> {
        let url = hosts::graphql_url(self.account.host.as_deref());
        let resp = self
            .builder(Method::Post, &url)
            .json(&serde_json::json!({ "query": query, "variables": variables }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = resp.status();
        let reset = rate_limit_reset(status.as_u16(), resp.headers());
        let data: Value = resp.json().await.unwrap_or_default();
        if let Some(err) = data["errors"].as_array().and_then(|e| e.first()) {
            return Err(format!("GitHub: {}{}", err["message"].as_str().unwrap_or("GraphQL error"), reset));
        }
        if !status.is_success() {
            return Err(format!("GitHub: {}{}", error_message(&data).unwrap_or_else(|| status.to_string()), reset));
        }
        Ok(data["data"].clone())
    }
}

pub fn authorize(provider: &ProviderType, req: reqwest::RequestBuilder, token: &str) -> reqwest::RequestBuilder {
    match provider {
        ProviderType::GitHub => req
            .header("Authorization", format!("Bearer {}", token))
            .header("User-Agent", "gitsu/0.1")
            .header("Accept", "application/vnd.github+json"),
        ProviderType::GitLab => req.header("PRIVATE-TOKEN", token),
        ProviderType::Bitbucket => match super::split_bitbucket_secret(token) {
            (Some(email), api_token) => req.basic_auth(email, Some(api_token)),
            (None, bearer) => req.header("Authorization", format!("Bearer {}", bearer)),
        },
    }
}

/// " (resets in N minutes)" for a rate-limited response, empty otherwise: the UI shows it
/// under its "Rate limit reached" notice (src/utils/hosting.ts `friendlyError` looks for it).
fn rate_limit_reset(status: u16, headers: &reqwest::header::HeaderMap) -> String {
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let wait = rate_limit_wait(status, header("x-ratelimit-remaining"), header("x-ratelimit-reset"), header("retry-after"), now);
    wait.map(reset_suffix).unwrap_or_default()
}

/// Seconds until a rate limit lifts: `retry-after` (seconds) or `x-ratelimit-reset` (epoch
/// seconds, GitHub and GitLab). A 403 counts only when the quota is spent (GitHub answers an
/// exhausted quota with 403) or the service says when to retry; other 403s are permissions.
pub(crate) fn rate_limit_wait(status: u16, remaining: Option<&str>, reset: Option<&str>, retry_after: Option<&str>, now: u64) -> Option<u64> {
    let retry = retry_after.and_then(|v| v.trim().parse::<u64>().ok());
    let limited = status == 429 || (status == 403 && (remaining.map(str::trim) == Some("0") || retry.is_some()));
    if !limited {
        return None;
    }
    retry.or_else(|| reset.and_then(|v| v.trim().parse::<u64>().ok()).map(|at| at.saturating_sub(now)))
}

pub(crate) fn reset_suffix(seconds: u64) -> String {
    let minutes = seconds.div_ceil(60).max(1);
    format!(" (resets in {} minute{})", minutes, if minutes == 1 { "" } else { "s" })
}

/// The service's explanation: `message` / `errors` (GitHub), `message` or `error` (GitLab),
/// `error.message` (Bitbucket).
pub fn error_message(data: &Value) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    match &data["message"] {
        Value::String(s) => parts.push(s.clone()),
        // GitLab: {"message": {"name": ["has already been taken"]}}
        Value::Object(map) => {
            for (field, errs) in map {
                let list: Vec<&str> = errs.as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
                parts.push(format!("{} {}", field, list.join(", ")));
            }
        }
        Value::Array(list) => parts.extend(list.iter().filter_map(Value::as_str).map(str::to_string)),
        _ => {}
    }
    if let Some(errors) = data["errors"].as_array() {
        parts.extend(errors.iter().filter_map(|e| e["message"].as_str().or(e.as_str()).map(str::to_string)));
    }
    if let Some(s) = data["error"].as_str() {
        parts.push(s.to_string());
    }
    if let Some(s) = data["error"]["message"].as_str() {
        parts.push(s.to_string());
    }
    (!parts.is_empty()).then(|| parts.join(": "))
}

/// Whether another page follows: GitHub's `Link: <…>; rel="next"`, GitLab's `x-next-page`,
/// Bitbucket's `next` field.
pub fn has_next(provider: &ProviderType, link: Option<&str>, next_page: Option<&str>, body: &Value) -> bool {
    match provider {
        ProviderType::GitHub => link.is_some_and(|l| l.split(',').any(|part| part.contains("rel=\"next\""))),
        ProviderType::GitLab => next_page.is_some_and(|n| !n.trim().is_empty()),
        ProviderType::Bitbucket => body["next"].as_str().is_some_and(|n| !n.is_empty()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_limit_reset_time() {
        let now = 1_000_000;
        assert_eq!(rate_limit_wait(403, Some("0"), Some("1000720"), None, now), Some(720));
        assert_eq!(rate_limit_wait(429, None, None, Some("90"), now), Some(90));
        assert_eq!(rate_limit_wait(403, Some("12"), Some("1000720"), None, now), None, "a permission 403");
        assert_eq!(rate_limit_wait(429, None, None, None, now), None);
        assert_eq!(rate_limit_wait(404, Some("0"), Some("1000720"), None, now), None);
        assert_eq!(reset_suffix(720), " (resets in 12 minutes)");
        assert_eq!(reset_suffix(61), " (resets in 2 minutes)");
        assert_eq!(reset_suffix(0), " (resets in 1 minute)");
    }

    #[test]
    fn error_messages() {
        let gh = serde_json::json!({"message": "Validation Failed", "errors": [{"message": "No commits between main and x"}]});
        assert_eq!(error_message(&gh).unwrap(), "Validation Failed: No commits between main and x");
        let gl = serde_json::json!({"message": {"name": ["has already been taken"]}});
        assert_eq!(error_message(&gl).unwrap(), "name has already been taken");
        assert_eq!(error_message(&serde_json::json!({"message": ["Branch cannot be merged"]})).unwrap(), "Branch cannot be merged");
        assert_eq!(error_message(&serde_json::json!({"error": "insufficient_scope"})).unwrap(), "insufficient_scope");
        let bb = serde_json::json!({"type": "error", "error": {"message": "You can't merge"}});
        assert_eq!(error_message(&bb).unwrap(), "You can't merge");
        assert!(error_message(&serde_json::json!({})).is_none());
    }

    /// Serves `pages` in order (each: extra headers, body) and returns the request lines.
    async fn page_server(pages: Vec<(String, String)>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let handle = tokio::spawn(async move {
            let mut lines = Vec::new();
            for (headers, body) in pages {
                let accept = tokio::time::timeout(std::time::Duration::from_secs(2), listener.accept()).await;
                let Ok(Ok((mut sock, _))) = accept else { break };
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                lines.push(String::from_utf8_lossy(&buf[..n]).lines().next().unwrap_or("").to_string());
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n{}Content-Length: {}\r\nConnection: close\r\n\r\n{}", headers, body.len(), body);
                let _ = sock.write_all(resp.as_bytes()).await;
            }
            lines
        });
        (base, handle)
    }

    #[tokio::test]
    async fn paged_lists_follow_next_pages_up_to_the_cap() {
        let next = "Link: <https://api.github.com/x?page=2>; rel=\"next\"\r\n".to_string();
        let (base, server) = page_server(vec![(next.clone(), "[1,2]".into()), (String::new(), "[3]".into())]).await;
        let api = Api::with_base(Account::public(ProviderType::GitHub), &base);
        let paged = api.send_paged(&Req::get("/c?per_page=2"), 5).await.unwrap();
        assert_eq!(paged.items, vec![serde_json::json!(1), serde_json::json!(2), serde_json::json!(3)]);
        assert!(!paged.truncated);
        assert_eq!(server.await.unwrap(), vec!["GET /c?per_page=2 HTTP/1.1".to_string(), "GET /c?per_page=2&page=2 HTTP/1.1".to_string()]);

        let (base, server) = page_server(vec![(next, "[1,2]".into())]).await;
        let api = Api::with_base(Account::public(ProviderType::GitHub), &base);
        let paged = api.send_paged(&Req::get("/c?per_page=2"), 1).await.unwrap();
        assert!(paged.truncated);
        assert_eq!(server.await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn bitbucket_next_links_stay_on_the_api() {
        let page1 = "{\"values\": [1], \"next\": \"https://evil.io/2.0/x?page=2\"}".to_string();
        let (base, server) = page_server(vec![(String::new(), page1)]).await;
        let api = Api::with_base(Account::public(ProviderType::Bitbucket), &base);
        let paged = api.send_paged(&Req::get("/x?pagelen=1"), 5).await.unwrap();
        assert_eq!(paged.items, vec![serde_json::json!(1)]);
        assert!(paged.truncated, "a next link to another host is not followed");
        assert_eq!(server.await.unwrap().len(), 1);
    }

    #[test]
    fn page_paths() {
        assert_eq!(page_path("/repos/o/r/issues/1/comments?per_page=100", 1), "/repos/o/r/issues/1/comments?per_page=100");
        assert_eq!(page_path("/repos/o/r/issues/1/comments?per_page=100", 3), "/repos/o/r/issues/1/comments?per_page=100&page=3");
        assert_eq!(page_path("/x", 2), "/x?page=2");
    }

    #[test]
    fn query_strings_are_encoded() {
        assert_eq!(query(&[("q", "is:pr author:@me"), ("per_page", "50")]), "q=is%3Apr+author%3A%40me&per_page=50");
    }

    #[test]
    fn public_accounts_resolve_without_host() {
        let a = Account::resolve("github", None).unwrap();
        assert_eq!(a, Account::public(ProviderType::GitHub));
        assert_eq!(Account::resolve("gitlab", Some("  ")).unwrap().host, None);
        assert!(Account::resolve("bitbucket", Some("bb.corp")).is_err());
        assert!(Account::resolve("github", Some("https://evil.io/x")).is_err());
        assert_eq!(a.label(), "GitHub");
    }
}
