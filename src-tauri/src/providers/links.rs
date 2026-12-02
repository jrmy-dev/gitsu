//! Web links to a commit, branch, tag or file on the hosting service of a remote (GitHub,
//! GitLab, Bitbucket, and self-hosted servers the user declared), derived from the remote URL.

use percent_encoding::{utf8_percent_encode, AsciiSet, CONTROLS, NON_ALPHANUMERIC};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HostKind {
    Github,
    Gitlab,
    /// bitbucket.org (Cloud). A self-hosted "bitbucket" server is Bitbucket Server / Data
    /// Center, whose URLs differ.
    Bitbucket,
    #[serde(skip)]
    BitbucketServer,
}

/// A self-hosted server: its host name (as in the remote URL) and which software it runs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HostingHost {
    pub host: String,
    pub provider: HostKind,
}

#[derive(Debug, Clone, PartialEq)]
pub struct HostedRemote {
    pub kind: HostKind,
    /// `https://host[:port]` (the port only for HTTP(S) remotes: an SSH port is not the web one).
    pub web_base: String,
    /// `owner/repo` (GitLab: `group/sub/repo`; Bitbucket Server: `PROJECT/repo`, `~user/repo`).
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LinkTarget {
    Repo,
    Commit { sha: String },
    /// `name`: the branch name on the remote.
    Branch { name: String },
    Tag { name: String },
    /// `rev`: commit SHA or branch name; lines are 1-based.
    File { rev: String, path: String, start: Option<u32>, end: Option<u32> },
}

fn known_kind(host: &str) -> Option<HostKind> {
    match host {
        "github.com" | "ssh.github.com" => Some(HostKind::Github),
        "gitlab.com" | "altssh.gitlab.com" => Some(HostKind::Gitlab),
        "bitbucket.org" | "ssh.bitbucket.org" | "altssh.bitbucket.org" => Some(HostKind::Bitbucket),
        _ => None,
    }
}

fn web_host(host: &str) -> &str {
    match host {
        "ssh.github.com" => "github.com",
        "altssh.gitlab.com" => "gitlab.com",
        "ssh.bitbucket.org" | "altssh.bitbucket.org" => "bitbucket.org",
        h => h,
    }
}

/// Splits a remote URL into (scheme, host, port, path). Scheme is None for the scp-like form.
fn split_url(url: &str) -> Option<(Option<String>, String, Option<u16>, String)> {
    let url = url.trim();
    if let Some((scheme, rest)) = url.split_once("://") {
        let scheme = scheme.to_ascii_lowercase();
        let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
        let host_port = authority.rsplit_once('@').map(|(_, h)| h).unwrap_or(authority);
        let (host, port) = match host_port.rsplit_once(':') {
            Some((h, p)) if !h.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) && !p.is_empty() => (h, p.parse().ok()),
            _ => (host_port, None),
        };
        return Some((Some(scheme), host.to_string(), port, path.to_string()));
    }
    // scp-like: [user@]host:path (not a Windows drive letter, not a local path).
    let (left, path) = url.split_once(':')?;
    if left.contains('/') || left.len() == 1 || path.starts_with("//") {
        return None;
    }
    let host = left.rsplit_once('@').map(|(_, h)| h).unwrap_or(left);
    Some((None, host.to_string(), None, path.to_string()))
}

/// The servers links know about: the connected self-hosted servers (Settings › Accounts, with
/// a token) and the links-only list, connected ones first.
pub fn link_hosts(connected: &[crate::providers::hosts::HostConfig], links_only: Vec<HostingHost>) -> Vec<HostingHost> {
    use crate::providers::ProviderType;
    let mut out: Vec<HostingHost> = connected
        .iter()
        .filter_map(|h| {
            let provider = match h.provider {
                ProviderType::GitHub => HostKind::Github,
                ProviderType::GitLab => HostKind::Gitlab,
                ProviderType::Bitbucket => return None,
            };
            // Remote URLs are matched by host name: SSH remotes use another port.
            let host = h.host.split(':').next().unwrap_or(&h.host).to_string();
            Some(HostingHost { host, provider })
        })
        .collect();
    out.extend(links_only);
    out
}

/// The hosting service a remote URL points at, if it is one Gitsu knows (or the user declared).
pub fn parse_remote(url: &str, custom: &[HostingHost]) -> Option<HostedRemote> {
    let (scheme, host, port, path) = split_url(url)?;
    let host = host.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
    if host.is_empty() || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b)) {
        return None;
    }
    let kind = known_kind(&host).or_else(|| {
        custom.iter().find(|c| c.host.trim().eq_ignore_ascii_case(&host)).map(|c| match c.provider {
            HostKind::Bitbucket => HostKind::BitbucketServer,
            k => k,
        })
    })?;
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path).trim_matches('/');
    let mut segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    // Bitbucket Server: `[/<context>]/scm/<PROJECT>/<repo>.git` over HTTP(S), `<PROJECT>/<repo>.git`
    // over SSH. The context path belongs to the web address.
    let mut context = String::new();
    if kind == HostKind::BitbucketServer && matches!(scheme.as_deref(), Some("http") | Some("https")) {
        let scm = segments.iter().position(|s| *s == "scm")?;
        context = segments[..scm].iter().map(|s| format!("/{}", s)).collect();
        segments.drain(..=scm);
    }
    let valid = match kind {
        HostKind::Gitlab => segments.len() >= 2,
        _ => segments.len() == 2,
    };
    if !valid || segments.iter().any(|s| *s == "." || *s == "..") {
        return None;
    }
    let (web_scheme, web_port) = match scheme.as_deref() {
        Some("http") => ("http", port),
        Some("https") => ("https", port),
        _ => ("https", None),
    };
    let default_port = if web_scheme == "http" { 80 } else { 443 };
    let port = web_port.filter(|p| *p != default_port).map(|p| format!(":{}", p)).unwrap_or_default();
    Some(HostedRemote { kind, web_base: format!("{}://{}{}{}", web_scheme, web_host(&host), port, context), path: segments.join("/") })
}

/// Characters escaped in a URL path (`/` is kept: branch names and file paths contain it).
const PATH: &AsciiSet = &CONTROLS.add(b' ').add(b'"').add(b'#').add(b'%').add(b'?').add(b'<').add(b'>').add(b'`').add(b'{').add(b'}').add(b'\\').add(b'^').add(b'|').add(b'[').add(b']');

fn enc(value: &str) -> String {
    utf8_percent_encode(value.trim_start_matches('/'), PATH).to_string()
}

/// A query parameter value: everything but unreserved characters escaped (`/` too).
const QUERY: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'.').remove(b'_').remove(b'~');

fn enc_query(value: &str) -> String {
    utf8_percent_encode(value, QUERY).to_string()
}

/// Bitbucket Server / Data Center: `/projects/<KEY>/repos/<repo>` or, for a personal
/// repository (`~user`), `/users/<user>/repos/<repo>`.
fn bitbucket_server_link(remote: &HostedRemote, target: &LinkTarget) -> String {
    let (project, repo) = remote.path.split_once('/').unwrap_or(("", &remote.path));
    let base = match project.strip_prefix('~') {
        Some(user) => format!("{}/users/{}/repos/{}", remote.web_base, enc(user), enc(repo)),
        None => format!("{}/projects/{}/repos/{}", remote.web_base, enc(project), enc(repo)),
    };
    match target {
        LinkTarget::Repo => format!("{}/browse", base),
        LinkTarget::Commit { sha } => format!("{}/commits/{}", base, enc(sha)),
        LinkTarget::Branch { name } => format!("{}/browse?at={}", base, enc_query(&format!("refs/heads/{}", name))),
        LinkTarget::Tag { name } => format!("{}/browse?at={}", base, enc_query(&format!("refs/tags/{}", name))),
        LinkTarget::File { rev, path, start, end } => {
            let lines = match (start.filter(|s| *s > 0), *end) {
                (Some(s), Some(e)) if e > s => format!("#{}-{}", s, e),
                (Some(s), _) => format!("#{}", s),
                _ => String::new(),
            };
            format!("{}/browse/{}?at={}{}", base, enc(path), enc_query(rev), lines)
        }
    }
}

fn lines(kind: HostKind, start: Option<u32>, end: Option<u32>) -> String {
    let Some(start) = start.filter(|s| *s > 0) else { return String::new() };
    let end = end.filter(|e| *e > start);
    match (kind, end) {
        (HostKind::Github, Some(e)) => format!("#L{}-L{}", start, e),
        (HostKind::Gitlab, Some(e)) => format!("#L{}-{}", start, e),
        (HostKind::Bitbucket, Some(e)) => format!("#lines-{}:{}", start, e),
        (HostKind::Bitbucket, None) => format!("#lines-{}", start),
        (_, None) => format!("#L{}", start),
        (HostKind::BitbucketServer, Some(e)) => format!("#{}-{}", start, e),
    }
}

pub fn link(remote: &HostedRemote, target: &LinkTarget) -> String {
    if remote.kind == HostKind::BitbucketServer {
        return bitbucket_server_link(remote, target);
    }
    let base = format!("{}/{}", remote.web_base, remote.path);
    let k = remote.kind;
    match (target, k) {
        (LinkTarget::Repo, _) => base,
        (LinkTarget::Commit { sha }, HostKind::Github) => format!("{}/commit/{}", base, enc(sha)),
        (LinkTarget::Commit { sha }, HostKind::Gitlab) => format!("{}/-/commit/{}", base, enc(sha)),
        (LinkTarget::Commit { sha }, HostKind::Bitbucket) => format!("{}/commits/{}", base, enc(sha)),
        (LinkTarget::Branch { name }, HostKind::Github) => format!("{}/tree/{}", base, enc(name)),
        (LinkTarget::Branch { name }, HostKind::Gitlab) => format!("{}/-/tree/{}", base, enc(name)),
        (LinkTarget::Branch { name }, HostKind::Bitbucket) => format!("{}/branch/{}", base, enc(name)),
        (LinkTarget::Tag { name }, HostKind::Github) => format!("{}/releases/tag/{}", base, enc(name)),
        (LinkTarget::Tag { name }, HostKind::Gitlab) => format!("{}/-/tags/{}", base, enc(name)),
        (LinkTarget::Tag { name }, HostKind::Bitbucket) => format!("{}/src/{}", base, enc(name)),
        (LinkTarget::File { rev, path, start, end }, HostKind::Github) => format!("{}/blob/{}/{}{}", base, enc(rev), enc(path), lines(k, *start, *end)),
        (LinkTarget::File { rev, path, start, end }, HostKind::Gitlab) => format!("{}/-/blob/{}/{}{}", base, enc(rev), enc(path), lines(k, *start, *end)),
        (LinkTarget::File { rev, path, start, end }, HostKind::Bitbucket) => format!("{}/src/{}/{}{}", base, enc(rev), enc(path), lines(k, *start, *end)),
        (_, HostKind::BitbucketServer) => bitbucket_server_link(remote, target),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base(url: &str) -> Option<String> {
        parse_remote(url, &[]).map(|r| format!("{}/{}", r.web_base, r.path))
    }

    #[test]
    fn remote_urls_of_the_three_services() {
        let table = [
            ("https://github.com/jrmy-dev/gitsu.git", Some("https://github.com/jrmy-dev/gitsu")),
            ("https://user:token@github.com/jrmy-dev/gitsu", Some("https://github.com/jrmy-dev/gitsu")),
            ("git@github.com:jrmy-dev/gitsu.git", Some("https://github.com/jrmy-dev/gitsu")),
            ("ssh://git@github.com/jrmy-dev/gitsu.git", Some("https://github.com/jrmy-dev/gitsu")),
            ("ssh://git@ssh.github.com:443/jrmy-dev/gitsu.git", Some("https://github.com/jrmy-dev/gitsu")),
            ("https://www.github.com/a/b/", Some("https://github.com/a/b")),
            ("https://gitlab.com/group/sub/app.git", Some("https://gitlab.com/group/sub/app")),
            ("git@gitlab.com:group/sub/app.git", Some("https://gitlab.com/group/sub/app")),
            ("https://me@bitbucket.org/team/api.git", Some("https://bitbucket.org/team/api")),
            ("git@bitbucket.org:team/api.git", Some("https://bitbucket.org/team/api")),
            ("git@ssh.bitbucket.org:team/api.git", Some("https://bitbucket.org/team/api")),
            ("https://github.com/a/b/c", None),
            ("https://evilgithub.com/a/b", None),
            ("https://git.example.com/a/b", None),
            ("C:/repos/origin.git", None),
            ("../origin.git", None),
            ("/srv/git/repo.git", None),
            ("https://github.com/a/..", None),
        ];
        for (url, expected) in table {
            assert_eq!(base(url).as_deref(), expected, "{url}");
        }
    }

    #[test]
    fn self_hosted_servers_and_ports() {
        let custom = [
            HostingHost { host: "git.example.com".into(), provider: HostKind::Gitlab },
            HostingHost { host: "GHE.corp.example".into(), provider: HostKind::Github },
        ];
        let p = |u: &str| parse_remote(u, &custom).map(|r| (r.kind, format!("{}/{}", r.web_base, r.path)));
        assert_eq!(p("https://git.example.com:8443/team/app.git"), Some((HostKind::Gitlab, "https://git.example.com:8443/team/app".into())));
        assert_eq!(p("ssh://git@git.example.com:2222/team/app.git"), Some((HostKind::Gitlab, "https://git.example.com/team/app".into())), "SSH port dropped");
        assert_eq!(p("git@ghe.corp.example:org/tool.git"), Some((HostKind::Github, "https://ghe.corp.example/org/tool".into())));
        assert_eq!(p("http://git.example.com/team/app"), Some((HostKind::Gitlab, "http://git.example.com/team/app".into())));
        assert_eq!(p("https://git.example.com:443/team/app"), Some((HostKind::Gitlab, "https://git.example.com/team/app".into())));
        assert_eq!(p("https://other.example.com/team/app"), None);
    }

    #[test]
    fn bitbucket_server_urls_and_links() {
        let custom = [HostingHost { host: "bitbucket.corp.example".into(), provider: HostKind::Bitbucket }];
        let p = |u: &str| parse_remote(u, &custom).map(|r| (r.kind, r.web_base.clone(), r.path.clone()));
        let server = |base: &str, path: &str| Some((HostKind::BitbucketServer, base.to_string(), path.to_string()));
        assert_eq!(p("https://me@bitbucket.corp.example/scm/PROJ/api.git"), server("https://bitbucket.corp.example", "PROJ/api"));
        assert_eq!(p("https://bitbucket.corp.example:8443/bitbucket/scm/PROJ/api.git"), server("https://bitbucket.corp.example:8443/bitbucket", "PROJ/api"));
        assert_eq!(p("ssh://git@bitbucket.corp.example:7999/proj/api.git"), server("https://bitbucket.corp.example", "proj/api"));
        assert_eq!(p("https://bitbucket.corp.example/scm/~jane/tools.git"), server("https://bitbucket.corp.example", "~jane/tools"));
        assert_eq!(p("https://bitbucket.corp.example/PROJ/api.git"), None, "an HTTP clone URL has /scm/");
        // bitbucket.org stays Bitbucket Cloud.
        assert_eq!(parse_remote("git@bitbucket.org:t/r.git", &custom).unwrap().kind, HostKind::Bitbucket);

        let r = parse_remote("https://bitbucket.corp.example/scm/PROJ/api.git", &custom).unwrap();
        assert_eq!(link(&r, &LinkTarget::Repo), "https://bitbucket.corp.example/projects/PROJ/repos/api/browse");
        assert_eq!(link(&r, &LinkTarget::Commit { sha: "abc".into() }), "https://bitbucket.corp.example/projects/PROJ/repos/api/commits/abc");
        assert_eq!(link(&r, &LinkTarget::Branch { name: "feat/x".into() }), "https://bitbucket.corp.example/projects/PROJ/repos/api/browse?at=refs%2Fheads%2Ffeat%2Fx");
        assert_eq!(link(&r, &LinkTarget::Tag { name: "v1.0".into() }), "https://bitbucket.corp.example/projects/PROJ/repos/api/browse?at=refs%2Ftags%2Fv1.0");
        let file = LinkTarget::File { rev: "main".into(), path: "src/a b.rs".into(), start: Some(3), end: Some(7) };
        assert_eq!(link(&r, &file), "https://bitbucket.corp.example/projects/PROJ/repos/api/browse/src/a%20b.rs?at=main#3-7");
        let personal = parse_remote("https://bitbucket.corp.example/scm/~jane/tools.git", &custom).unwrap();
        assert_eq!(link(&personal, &LinkTarget::Repo), "https://bitbucket.corp.example/users/jane/repos/tools/browse");
    }

    #[test]
    fn links_per_service() {
        let gh = parse_remote("git@github.com:o/r.git", &[]).unwrap();
        let gl = parse_remote("https://gitlab.com/g/s/r.git", &[]).unwrap();
        let bb = parse_remote("git@bitbucket.org:t/r.git", &[]).unwrap();
        let sha = LinkTarget::Commit { sha: "abc123".into() };
        assert_eq!(link(&gh, &sha), "https://github.com/o/r/commit/abc123");
        assert_eq!(link(&gl, &sha), "https://gitlab.com/g/s/r/-/commit/abc123");
        assert_eq!(link(&bb, &sha), "https://bitbucket.org/t/r/commits/abc123");
        let branch = LinkTarget::Branch { name: "feat/x y#1".into() };
        assert_eq!(link(&gh, &branch), "https://github.com/o/r/tree/feat/x%20y%231");
        assert_eq!(link(&gl, &branch), "https://gitlab.com/g/s/r/-/tree/feat/x%20y%231");
        assert_eq!(link(&bb, &branch), "https://bitbucket.org/t/r/branch/feat/x%20y%231");
        let tag = LinkTarget::Tag { name: "v1.0".into() };
        assert_eq!(link(&gh, &tag), "https://github.com/o/r/releases/tag/v1.0");
        assert_eq!(link(&gl, &tag), "https://gitlab.com/g/s/r/-/tags/v1.0");
        assert_eq!(link(&bb, &tag), "https://bitbucket.org/t/r/src/v1.0");
        let file = |start, end| LinkTarget::File { rev: "main".into(), path: "src/a b.rs".into(), start, end };
        assert_eq!(link(&gh, &file(Some(3), Some(7))), "https://github.com/o/r/blob/main/src/a%20b.rs#L3-L7");
        assert_eq!(link(&gh, &file(Some(3), None)), "https://github.com/o/r/blob/main/src/a%20b.rs#L3");
        assert_eq!(link(&gl, &file(Some(3), Some(7))), "https://gitlab.com/g/s/r/-/blob/main/src/a%20b.rs#L3-7");
        assert_eq!(link(&bb, &file(Some(3), Some(7))), "https://bitbucket.org/t/r/src/main/src/a%20b.rs#lines-3:7");
        assert_eq!(link(&bb, &file(None, None)), "https://bitbucket.org/t/r/src/main/src/a%20b.rs");
        assert_eq!(link(&gh, &LinkTarget::Repo), "https://github.com/o/r");
        let t: LinkTarget = serde_json::from_value(serde_json::json!({ "kind": "file", "rev": "abc", "path": "x", "start": 2, "end": null })).unwrap();
        assert_eq!(t, LinkTarget::File { rev: "abc".into(), path: "x".into(), start: Some(2), end: None });
    }

    #[test]
    fn connected_servers_get_links_too() {
        use crate::providers::{hosts::HostConfig, ProviderType};
        let connected = [
            HostConfig { provider: ProviderType::GitHub, host: "ghe.corp.example:8443".into() },
            HostConfig { provider: ProviderType::GitLab, host: "git.corp.example".into() },
        ];
        let extra = vec![HostingHost { host: "bb.corp.example".into(), provider: HostKind::Bitbucket }];
        let hosts = link_hosts(&connected, extra);
        assert_eq!(hosts.iter().map(|h| (h.host.as_str(), h.provider)).collect::<Vec<_>>(), vec![
            ("ghe.corp.example", HostKind::Github),
            ("git.corp.example", HostKind::Gitlab),
            ("bb.corp.example", HostKind::Bitbucket),
        ]);
        let r = parse_remote("git@ghe.corp.example:team/app.git", &hosts).unwrap();
        assert_eq!((r.kind, r.path.as_str()), (HostKind::Github, "team/app"));
        assert_eq!(parse_remote("https://git.corp.example/group/sub/app.git", &hosts).unwrap().kind, HostKind::Gitlab);
    }
}
