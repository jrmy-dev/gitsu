//! `gitsu://` links: `gitsu://open?path=<folder>` opens a repository, `gitsu://clone?url=<url>`
//! offers a clone. A link only names what to do: it never carries a command, and a clone is
//! confirmed by the user (URL and destination) in the app.

use url::Url;

pub const SCHEME: &str = "gitsu";
const MAX_VALUE_LEN: usize = 4096;

#[derive(Debug, Clone, PartialEq)]
pub enum DeepLink {
    Open { path: String },
    Clone { url: String },
}

/// True for an argument that is a `gitsu://` link (any letter case).
pub fn is_link(arg: &str) -> bool {
    arg.trim().get(..SCHEME.len() + 3).is_some_and(|p| p.eq_ignore_ascii_case("gitsu://"))
}

fn value(url: &Url, key: &str) -> Result<String, String> {
    let v = url
        .query_pairs()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .ok_or_else(|| format!("The link has no '{}' parameter", key))?;
    if v.len() > MAX_VALUE_LEN || v.chars().any(|c| c.is_control()) {
        return Err(format!("The '{}' parameter of the link is not valid", key));
    }
    Ok(v)
}

/// A remote URL that may be cloned from a link: https, http, ssh, git, or `user@host:path`.
/// Local paths, `ext::` and `fd::` transports, and options are refused.
pub fn clone_url_error(url: &str) -> Option<String> {
    if url.starts_with('-') || url.contains("::") {
        return Some("This clone URL is not allowed".into());
    }
    if let Ok(parsed) = Url::parse(url) {
        let ok_scheme = matches!(parsed.scheme(), "https" | "http" | "ssh" | "git");
        // A host starting with '-' would be read by ssh as an option (`-oProxyCommand=...`).
        return if ok_scheme && parsed.host_str().is_some_and(|h| !h.is_empty() && !h.starts_with('-')) { None } else { Some("Only https, http, ssh and git clone URLs are allowed".into()) };
    }
    let scp_like = url.split_once(':').is_some_and(|(host, path)| host.contains('@') && !host.rsplit('@').next().unwrap_or("-").starts_with('-') && !host.contains('/') && !host.contains(char::is_whitespace) && !path.is_empty() && !path.starts_with("//"));
    if scp_like {
        None
    } else {
        Some("Only https, http, ssh and git clone URLs are allowed".into())
    }
}

/// Why a folder from an `open` link cannot be offered: network shares and device paths (UNC, verbatim and
/// device paths, `//host`) would make the system contact a remote server, and the folder must exist here.
pub fn local_folder_error(path: &str) -> Option<String> {
    if path.starts_with("\\\\") || path.starts_with("//") {
        return Some("Network and device paths cannot be opened from a link".into());
    }
    if !std::path::Path::new(path).is_dir() {
        return Some(format!("Folder does not exist: {}", path));
    }
    None
}

pub fn parse(raw: &str) -> Result<DeepLink, String> {
    let raw = raw.trim();
    if !is_link(raw) {
        return Err("Not a gitsu:// link".into());
    }
    let url = Url::parse(raw).map_err(|_| "The gitsu:// link is malformed".to_string())?;
    match url.host_str().unwrap_or("").to_ascii_lowercase().as_str() {
        "open" => {
            let path = value(&url, "path")?;
            if !std::path::Path::new(&path).is_absolute() {
                return Err("The link must name an absolute folder path".into());
            }
            if path.starts_with("\\\\") || path.starts_with("//") {
                return Err("Network and device paths cannot be opened from a link".into());
            }
            Ok(DeepLink::Open { path })
        }
        "clone" => {
            let target = value(&url, "url")?;
            match clone_url_error(&target) {
                Some(e) => Err(e),
                None => Ok(DeepLink::Clone { url: target }),
            }
        }
        other => Err(format!("Unknown gitsu:// action '{}'", other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_links_need_an_absolute_path() {
        let abs = if cfg!(windows) { "C:\\repos\\app" } else { "/repos/app" };
        let enc: String = url::form_urlencoded::byte_serialize(abs.as_bytes()).collect();
        assert_eq!(parse(&format!("gitsu://open?path={}", enc)), Ok(DeepLink::Open { path: abs.into() }));
        assert_eq!(parse(&format!("GITSU://OPEN?path={}", enc)), Ok(DeepLink::Open { path: abs.into() }));
        for bad in ["gitsu://open", "gitsu://open?path=", "gitsu://open?path=relative%2Fdir", "gitsu://open?path=%2Frepo%0Aevil", "gitsu://delete?path=%2Fa", "https://open?path=%2Fa", "gitsu://"] {
            assert!(parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn open_links_refuse_network_and_device_paths() {
        for bad in [r"\\host\share\repo", r"\\?\C:\repo", r"\\.\pipe\x", "//host/share/repo"] {
            let enc: String = url::form_urlencoded::byte_serialize(bad.as_bytes()).collect();
            assert!(parse(&format!("gitsu://open?path={}", enc)).is_err(), "{bad}");
            assert!(local_folder_error(bad).is_some(), "{bad}");
        }
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(local_folder_error(&dir.path().to_string_lossy()), None);
        assert!(local_folder_error(&dir.path().join("missing").to_string_lossy()).unwrap().contains("does not exist"));
    }

    #[test]
    fn clone_urls_with_option_like_hosts_are_refused() {
        for bad in ["ssh://-oProxyCommand=calc/r.git", "ssh://git@-oProxyCommand=calc/r", "git@-oProxyCommand=calc:o/r.git", "https://-host/r"] {
            assert!(clone_url_error(bad).is_some(), "{bad}");
        }
        assert!(clone_url_error("git@github.com:o/r.git").is_none());
    }

    #[test]
    fn clone_links_accept_remote_urls_only() {
        let enc = |u: &str| -> String { url::form_urlencoded::byte_serialize(u.as_bytes()).collect() };
        for ok in ["https://github.com/o/r.git", "ssh://git@host/r.git", "git@github.com:o/r.git", "git://host/r"] {
            assert_eq!(parse(&format!("gitsu://clone?url={}", enc(ok))), Ok(DeepLink::Clone { url: ok.into() }), "{ok}");
        }
        for bad in [
            "ext::sh -c touch% /tmp/pwned", "fd::17", "--upload-pack=touch /tmp/x", "-u", "file:///C:/r.git", "C:\\repos\\r", "/srv/r.git", "javascript:alert(1)",
            "https://", "https://h/r\ngit", "ftp://h/r",
        ] {
            assert!(parse(&format!("gitsu://clone?url={}", enc(bad))).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn links_are_recognized_in_arguments() {
        assert!(is_link("gitsu://open?path=x"));
        assert!(is_link("  GitSu://clone?url=x"));
        assert!(!is_link("gitsu:/open"));
        assert!(!is_link("C:\\gitsu://x"));
        assert!(!is_link(""));
    }
}
