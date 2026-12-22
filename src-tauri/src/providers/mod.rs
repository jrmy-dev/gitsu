pub mod api;
pub mod bitbucket;
pub mod branch_prs;
pub mod forks;
pub mod github;
pub mod gitlab;
pub mod hosts;
pub mod issues;
pub mod keys;
pub mod launchpad;
pub mod links;
pub mod pipelines;
pub mod pull_detail;
pub mod pulls;
pub mod repos;
pub mod templates;
pub mod types;

pub use types::*;

use keyring::Entry;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};

/// Everything but RFC 3986 unreserved characters is escaped, `/` included.
const PATH_SEGMENT: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'~');

/// Escapes one URL path segment built from repository data (owner, repo, sha), so it can
/// never add segments, a query or a fragment. Dot segments are refused: URL normalization
/// would turn `repos/../..` into another API endpoint.
pub fn path_segment(value: &str) -> Result<String, String> {
    let parts_ok = !value.is_empty() && value.split('/').all(|p| !p.is_empty() && p != "." && p != "..");
    if !parts_ok {
        return Err(format!("Invalid repository path component: '{}'", value));
    }
    Ok(utf8_percent_encode(value, PATH_SEGMENT).to_string())
}

/// Redirects are followed only within the same scheme and host: tokens travel in headers
/// (GitLab's `PRIVATE-TOKEN` is not stripped by reqwest on cross-host redirects).
fn same_host_redirects() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        let Some(first) = attempt.previous().first() else { return attempt.stop() };
        let same_origin = attempt.url().scheme() == first.scheme()
            && attempt.url().host_str() == first.host_str()
            && attempt.url().port_or_known_default() == first.port_or_known_default();
        if attempt.previous().len() > 5 {
            attempt.error("too many redirects")
        } else if same_origin {
            attempt.follow()
        } else {
            attempt.stop()
        }
    })
}

/// HTTP client with timeouts so a stalled provider API never hangs the UI forever.
pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(30))
        .redirect(same_host_redirects())
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

pub fn store_token_for(service: &str, token: &str) -> Result<(), String> {
    let entry = Entry::new(service, "pat").map_err(|e| e.to_string())?;
    entry.set_password(token).map_err(|e| e.to_string())
}

pub fn get_token_for(service: &str) -> Result<Option<String>, String> {
    let entry = Entry::new(service, "pat").map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(t) if t.is_empty() => Ok(None),
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn delete_token_for(service: &str) -> Result<(), String> {
    let entry = Entry::new(service, "pat").map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(_) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Guards against building with keyring's default mock store, which only keeps a secret
    /// inside the `Entry` that set it: a fresh `Entry` must read the same secret back.
    #[test]
    fn keyring_persists_across_entries() {
        let service = format!("gitsu-test-{}", uuid::Uuid::new_v4());
        let writer = Entry::new(&service, "pat").unwrap();
        if let Err(e) = writer.set_password("s3cret") {
            // Headless Linux CI has no Secret Service / keyutils session to talk to.
            eprintln!("skipped: no OS credential store available ({e})");
            return;
        }
        let reader = Entry::new(&service, "pat").unwrap();
        let read = reader.get_password();
        let _ = reader.delete_credential();
        assert_eq!(read.unwrap(), "s3cret");
    }

    #[test]
    fn path_segments_are_escaped() {
        assert_eq!(path_segment("jrmy-dev").unwrap(), "jrmy-dev");
        assert_eq!(path_segment("my.repo_v2~x").unwrap(), "my.repo_v2~x");
        assert_eq!(path_segment("a b?c#d%").unwrap(), "a%20b%3Fc%23d%25");
        assert_eq!(path_segment("group/sub").unwrap(), "group%2Fsub");
        for bad in ["", ".", "..", "a/..", "../x", "a//b"] {
            assert!(path_segment(bad).is_err(), "{bad}");
        }
    }

    /// Serves one request with a redirect to `location`, then reports whether a second
    /// request (the followed redirect) arrived and with which headers.
    async fn redirect_server(location_for: impl Fn(u16) -> String) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let location = location_for(port);
        let handle = tokio::spawn(async move {
            let mut requests = Vec::new();
            for i in 0..2 {
                let accept = tokio::time::timeout(std::time::Duration::from_secs(2), listener.accept()).await;
                let Ok(Ok((mut sock, _))) = accept else { break };
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                requests.push(String::from_utf8_lossy(&buf[..n]).to_lowercase());
                let resp = if i == 0 {
                    format!("HTTP/1.1 302 Found\r\nLocation: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", location)
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}".to_string()
                };
                let _ = sock.write_all(resp.as_bytes()).await;
            }
            requests
        });
        (format!("http://127.0.0.1:{}/start", port), handle)
    }

    #[tokio::test]
    async fn cross_host_redirect_is_not_followed() {
        // "localhost" vs "127.0.0.1": a different host name, so the token must not follow.
        let (url, server) = redirect_server(|port| format!("http://localhost:{}/stolen", port)).await;
        let resp = http_client().get(&url).header("PRIVATE-TOKEN", "secret").send().await.unwrap();
        assert_eq!(resp.status().as_u16(), 302);
        let requests = server.await.unwrap();
        assert_eq!(requests.len(), 1);
    }

    #[tokio::test]
    async fn same_host_redirect_is_followed() {
        let (url, server) = redirect_server(|port| format!("http://127.0.0.1:{}/moved", port)).await;
        let resp = http_client().get(&url).header("PRIVATE-TOKEN", "secret").send().await.unwrap();
        assert_eq!(resp.status().as_u16(), 200);
        let requests = server.await.unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[1].starts_with("get /moved"));
    }
}
