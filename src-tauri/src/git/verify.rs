//! Commit signature verification: OpenPGP with `gpg --verify`, X.509 with `gpgsm --verify`,
//! SSH with `ssh-keygen -Y verify` against `gpg.ssh.allowedSignersFile` — on the signature and
//! signed data libgit2 extracts from the commit. Results are cached by commit id; a list of
//! commits is checked by a few workers at a time, each check with a timeout.

use git2::{Oid, Repository};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::Duration;

use super::signing::{config_value, expand_home, program_command, program_for, resolve_program, run_program, stderr_detail, SignFormat, TempFile};

/// One verification process may take this long.
const VERIFY_TIMEOUT: Duration = Duration::from_secs(15);
/// Verification processes running at once, across every request.
const MAX_RUNNING: usize = 4;
/// Commits per request.
pub const MAX_SHAS: usize = 1000;
const CACHE_CAPACITY: usize = 50_000;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SignatureStatus {
    /// Good signature from a trusted key (OpenPGP / X.509) or an allowed signer (SSH).
    Verified,
    /// Good signature, but the signer cannot be vouched for (untrusted key, no allowed
    /// signers file, signer not listed) or the signature could not be checked.
    Unverified,
    Bad,
    Expired,
    /// The public key is not in the keyring.
    UnknownKey,
    NotSigned,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SignatureInfo {
    pub sha: String,
    pub status: SignatureStatus,
    /// "openpgp", "x509" or "ssh".
    pub format: Option<String>,
    pub signer: Option<String>,
    pub key_id: Option<String>,
    pub fingerprint: Option<String>,
    /// Why it is not verified, or what the tool said.
    pub detail: Option<String>,
}

impl SignatureInfo {
    fn new(sha: &str, status: SignatureStatus, format: Option<SignFormat>) -> Self {
        SignatureInfo { sha: sha.to_string(), status, format: format.map(|f| f.name().to_string()), signer: None, key_id: None, fingerprint: None, detail: None }
    }
}

/// Status, signer, key id, fingerprint and detail.
#[derive(Debug, Clone, PartialEq)]
pub struct Parsed {
    pub status: SignatureStatus,
    pub signer: Option<String>,
    pub key_id: Option<String>,
    pub fingerprint: Option<String>,
    pub detail: Option<String>,
}

/// Parses gpg / gpgsm `--status-fd` output (`[GNUPG:] GOODSIG …`).
pub fn parse_gpg_status(status: &str, stderr: &str) -> Parsed {
    let mut parsed = Parsed { status: SignatureStatus::Unverified, signer: None, key_id: None, fingerprint: None, detail: None };
    let mut verdict: Option<&str> = None;
    let mut trust: Option<&str> = None;
    // Like Git, a second signature or a second exclusive status makes the result unusable:
    // the statuses of two signatures would otherwise be mixed.
    let mut signatures = 0;
    let mut exclusive = 0;
    for line in status.lines() {
        let Some(rest) = line.strip_prefix("[GNUPG:] ") else { continue };
        let mut parts = rest.splitn(3, ' ');
        let keyword = parts.next().unwrap_or("");
        match keyword {
            "NEWSIG" => signatures += 1,
            "GOODSIG" | "EXPSIG" | "EXPKEYSIG" | "REVKEYSIG" | "BADSIG" | "ERRSIG" => exclusive += 1,
            _ => {}
        }
        if signatures > 1 || exclusive > 1 {
            return Parsed {
                status: SignatureStatus::Unverified,
                signer: None,
                key_id: None,
                fingerprint: None,
                detail: Some("The commit carries more than one signature; only single signatures are verified".into()),
            };
        }
        let arg1 = parts.next().map(str::to_string);
        let arg2 = parts.next().map(str::to_string);
        match keyword {
            "GOODSIG" | "EXPSIG" | "EXPKEYSIG" | "REVKEYSIG" | "BADSIG" => {
                verdict = Some(match keyword {
                    "GOODSIG" => "good",
                    "EXPSIG" => "expired signature",
                    "EXPKEYSIG" => "expired key",
                    "REVKEYSIG" => "revoked key",
                    _ => "bad",
                });
                parsed.key_id = arg1;
                parsed.signer = arg2;
            }
            "ERRSIG" => {
                let fields: Vec<&str> = rest.split(' ').collect();
                verdict.get_or_insert(if fields.get(6) == Some(&"9") { "missing key" } else { "error" });
                parsed.key_id = parsed.key_id.take().or(arg1);
                if let Some(fpr) = fields.get(7).filter(|f| !f.is_empty() && **f != "-") {
                    parsed.fingerprint = Some(fpr.to_string());
                }
            }
            "NO_PUBKEY" => {
                verdict = Some("missing key");
                parsed.key_id = parsed.key_id.take().or(arg1);
            }
            "VALIDSIG" => {
                let fields: Vec<&str> = rest.split(' ').collect();
                // The primary key's fingerprint (last field) identifies the key, not the subkey.
                let primary = fields.get(10).or(fields.get(1)).copied().unwrap_or("");
                if !primary.is_empty() {
                    parsed.fingerprint = Some(primary.to_string());
                }
            }
            "TRUST_UNDEFINED" | "TRUST_NEVER" | "TRUST_MARGINAL" | "TRUST_FULLY" | "TRUST_ULTIMATE" => trust = Some(keyword),
            _ => {}
        }
    }
    let tool_detail = || Some(stderr_detail(stderr.as_bytes())).filter(|d| !d.is_empty());
    match verdict {
        Some("good") => match trust {
            Some("TRUST_FULLY") | Some("TRUST_ULTIMATE") => parsed.status = SignatureStatus::Verified,
            Some("TRUST_MARGINAL") => {
                parsed.status = SignatureStatus::Verified;
                parsed.detail = Some("Good signature from a marginally trusted key".into());
            }
            Some("TRUST_NEVER") => parsed.detail = Some("Good signature, but the key is marked as never to be trusted".into()),
            _ => parsed.detail = Some("Good signature, but the key is not certified as trusted in your keyring".into()),
        },
        Some("expired signature") => {
            parsed.status = SignatureStatus::Expired;
            parsed.detail = Some("The signature has expired".into());
        }
        Some("expired key") => {
            parsed.status = SignatureStatus::Expired;
            parsed.detail = Some("The signing key has expired".into());
        }
        Some("revoked key") => {
            parsed.status = SignatureStatus::Bad;
            parsed.detail = Some("The signing key has been revoked".into());
        }
        Some("bad") => {
            parsed.status = SignatureStatus::Bad;
            parsed.detail = Some("The signature does not match the commit".into());
        }
        Some("missing key") => {
            parsed.status = SignatureStatus::UnknownKey;
            parsed.detail = Some("The public key is not in your keyring: import it to verify this signature".into());
        }
        _ => parsed.detail = tool_detail().or_else(|| Some("The signature could not be checked".into())),
    }
    parsed
}

/// The principal and fingerprint from `ssh-keygen -Y verify` / `check-novalidate` output
/// (`Good "git" signature for <principal> with ED25519 key SHA256:…`).
pub fn parse_ssh_good(output: &str) -> Option<(Option<String>, Option<String>)> {
    let line = output.lines().find(|l| l.starts_with("Good \"git\" signature"))?;
    let rest = &line["Good \"git\" signature".len()..];
    let principal = rest.strip_prefix(" for ").and_then(|r| r.rsplit_once(" with ").map(|(p, _)| p.to_string()));
    let fingerprint = rest.split_whitespace().find(|w| w.starts_with("SHA256:")).map(str::to_string);
    Some((principal, fingerprint))
}

pub fn format_of(signature: &str) -> Option<SignFormat> {
    let s = signature.trim_start();
    if s.starts_with("-----BEGIN PGP SIGNATURE-----") {
        Some(SignFormat::OpenPgp)
    } else if s.starts_with("-----BEGIN SSH SIGNATURE-----") {
        Some(SignFormat::Ssh)
    } else if s.starts_with("-----BEGIN SIGNED MESSAGE-----") || s.starts_with("-----BEGIN PKCS7-----") {
        Some(SignFormat::X509)
    } else {
        None
    }
}

fn verify_gpg(program: &str, signature: &[u8], data: &[u8]) -> Result<Parsed, String> {
    let sig_file = TempFile::with_content(".sig", signature).map_err(|e| e.to_string())?;
    let mut cmd = program_command(program);
    cmd.args(["--batch", "--status-fd=1", "--verify"]).arg(&sig_file.0).arg("-");
    let out = run_program(program, cmd, Some(data.to_vec()), VERIFY_TIMEOUT).map_err(|e| e.to_string())?;
    Ok(parse_gpg_status(&String::from_utf8_lossy(&out.stdout), &String::from_utf8_lossy(&out.stderr)))
}

/// `-Overify-time=` for a commit time, as Git passes it: local time, because allowed signers
/// `valid-after` / `valid-before` dates carry no time zone.
pub fn ssh_verify_time(seconds: i64) -> Option<String> {
    use chrono::TimeZone;
    let local = chrono::Local.timestamp_opt(seconds, 0).single()?;
    Some(format!("-Overify-time={}", local.format("%Y%m%d%H%M%S")))
}

/// Mirrors Git's `verify_ssh_signed_buffer`: `find-principals` at the commit time, then
/// `verify` for each principal found (with `gpg.ssh.revocationFile` when it exists) until one
/// succeeds; without principals, `check-novalidate` tells a good but unknown signature apart.
fn verify_ssh(
    program: &str,
    allowed_signers: Option<&str>,
    revocation: Option<&str>,
    verify_time: Option<&str>,
    signature: &[u8],
    data: &[u8],
) -> Result<Parsed, String> {
    let sig_file = TempFile::with_content(".sig", signature).map_err(|e| e.to_string())?;
    let run = |args: &[&str], extra: &[String], stdin: Option<Vec<u8>>| {
        let mut cmd = program_command(program);
        cmd.args(args).arg("-s").arg(&sig_file.0);
        if let Some(t) = verify_time {
            cmd.arg(t);
        }
        cmd.args(extra);
        run_program(program, cmd, stdin, VERIFY_TIMEOUT).map_err(|e| e.to_string())
    };
    let allowed = allowed_signers.map(expand_home).filter(|p| p.is_file());
    let revocation_args: Vec<String> = match revocation.map(expand_home) {
        Some(r) if r.is_file() => vec!["-r".into(), r.to_string_lossy().into_owned()],
        Some(r) => {
            tracing::warn!(file = %r.display(), "ssh signing revocation file configured but not found");
            Vec::new()
        }
        None => Vec::new(),
    };
    let mut not_listed = None;
    if let Some(file) = &allowed {
        let file = file.to_string_lossy().into_owned();
        let found = run(&["-Y", "find-principals", "-f", &file], &[], None)?;
        let found_text = String::from_utf8_lossy(&found.stdout).into_owned();
        let principals: Vec<&str> = found_text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        if found.status.success() && !principals.is_empty() {
            let mut last_error = None;
            for principal in &principals {
                let out = run(&["-Y", "verify", "-n", "git", "-f", &file, "-I", principal], &revocation_args, Some(data.to_vec()))?;
                let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
                if let Some((signer, fingerprint)) = parse_ssh_good(&text).filter(|_| out.status.success()) {
                    return Ok(Parsed { status: SignatureStatus::Verified, signer: signer.or(Some(principal.to_string())), key_id: None, fingerprint, detail: None });
                }
                last_error = Some(stderr_detail(&out.stderr)).filter(|d| !d.is_empty());
            }
            return Ok(Parsed {
                status: SignatureStatus::Bad,
                signer: principals.first().map(|p| p.to_string()),
                key_id: None,
                fingerprint: None,
                detail: Some(last_error.unwrap_or_else(|| "The signature does not match the commit".into())),
            });
        }
        not_listed = Some("Good signature, but the key is not in the allowed signers file (gpg.ssh.allowedSignersFile) for the commit date");
    }
    // Valid signature, signer unknown: checked without an allowed signers file.
    let out = run(&["-Y", "check-novalidate", "-n", "git"], &[], Some(data.to_vec()))?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    Ok(match parse_ssh_good(&text).filter(|_| out.status.success()) {
        Some((_, fingerprint)) => Parsed {
            status: SignatureStatus::Unverified,
            signer: None,
            key_id: None,
            fingerprint,
            detail: Some(
                not_listed
                    .unwrap_or(match allowed_signers {
                        Some(_) => "Unverified: the allowed signers file (gpg.ssh.allowedSignersFile) does not exist",
                        None => "Unverified: no allowed signers file (set gpg.ssh.allowedSignersFile)",
                    })
                    .to_string(),
            ),
        },
        None => Parsed {
            status: SignatureStatus::Bad,
            signer: None,
            key_id: None,
            fingerprint: None,
            detail: Some(Some(stderr_detail(&out.stderr)).filter(|d| !d.is_empty()).unwrap_or_else(|| "The signature does not match the commit".into())),
        },
    })
}

// ── Programs run by automatic verification ─────────────────────────────────

const PROGRAM_KEYS: [&str; 4] = ["gpg.program", "gpg.openpgp.program", "gpg.x509.program", "gpg.ssh.program"];

/// Signing program settings made in the repository's own config (`.git/config`, worktree
/// config). Whoever produced the repository (an archive, a shared folder) wrote them.
pub fn repo_local_programs(repo: &Repository) -> Vec<(String, String)> {
    let Ok(cfg) = repo.config() else { return Vec::new() };
    let mut out = Vec::new();
    for level in [git2::ConfigLevel::Local, git2::ConfigLevel::Worktree] {
        let Ok(level_cfg) = cfg.open_level(level) else { continue };
        for key in PROGRAM_KEYS {
            if let Some(v) = config_value(&level_cfg, key) {
                out.push((key.to_string(), v));
            }
        }
    }
    out
}

fn trusted_programs_file() -> Option<std::path::PathBuf> {
    crate::settings_manager::config_file("verify_programs.json").ok()
}

fn repo_key(repo: &Repository) -> String {
    crate::repo_manager::path_key(&repo.path().to_string_lossy())
}

/// What the user trusts: this repository with these exact program settings. Changing a
/// program in `.git/config` afterwards (a pull of a shared folder, a script) drops the trust.
fn trust_entry(repo: &Repository) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    for (key, value) in repo_local_programs(repo) {
        hasher.update(key.as_bytes());
        hasher.update([0]);
        hasher.update(value.as_bytes());
        hasher.update([0]);
    }
    let digest: String = hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect();
    format!("{}|{}", repo_key(repo), digest)
}

fn is_trusted_in(list: &[String], repo: &Repository) -> bool {
    list.contains(&trust_entry(repo))
}

fn load_trusted(path: &std::path::Path) -> Vec<String> {
    std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// Whether the user allowed this repository's own signing programs to verify signatures.
/// Kept outside the repository (which could otherwise grant itself the permission) and out
/// of `settings.json` (rewritten from the UI's snapshot).
pub fn repo_programs_trusted(repo: &Repository) -> bool {
    trusted_programs_file().is_some_and(|f| is_trusted_in(&load_trusted(&f), repo))
}

pub fn set_repo_programs_trusted(repo: &Repository, trusted: bool) -> Result<(), String> {
    let file = trusted_programs_file().ok_or("No configuration folder")?;
    set_trusted_in(&file, repo, trusted)
}

fn set_trusted_in(file: &std::path::Path, repo: &Repository, trusted: bool) -> Result<(), String> {
    let lock = crate::settings_manager::file_lock(file);
    let _guard = crate::util::lock(&lock);
    let mut list = load_trusted(file);
    update_trust(&mut list, repo, trusted);
    let json = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    // The file lock is held: `write_atomic` would take it again and never return.
    crate::settings_manager::write_atomic_locked(file, &json)
}

/// Drops every entry of the repository (older program settings, entries keyed by path only)
/// and adds the current one when `trusted`.
fn update_trust(list: &mut Vec<String>, repo: &Repository, trusted: bool) {
    let key = repo_key(repo);
    let prefix = format!("{}|", key);
    list.retain(|k| *k != key && !k.starts_with(&prefix));
    if trusted {
        list.push(trust_entry(repo));
    }
}

/// The program automatic verification runs. Git only runs signing programs to verify when
/// asked (`--show-signature`); Gitsu verifies whatever commit is shown, so program settings
/// of the repository's own config are ignored (the user's global and system ones apply)
/// unless the user trusted them for this repository.
pub(crate) fn verification_program(repo: &Repository, cfg: &git2::Config, format: SignFormat, trust_repo_programs: bool) -> String {
    if trust_repo_programs || repo_local_programs(repo).is_empty() {
        return program_for(cfg, format);
    }
    let user = git2::Config::open_default()
        .and_then(|mut c| c.snapshot())
        .or_else(|_| git2::Config::new());
    match user {
        Ok(c) => program_for(&c, format),
        Err(_) => resolve_program(None, match format {
            SignFormat::Ssh => "ssh-keygen",
            SignFormat::X509 => "gpgsm",
            SignFormat::OpenPgp => "gpg",
        }),
    }
}

/// Verifies the signature of commit `oid`. The second value is false for results that must
/// not be cached (the check itself failed: timeout, missing program).
#[cfg(test)]
pub fn verify_commit(repo: &Repository, oid: Oid) -> (SignatureInfo, bool) {
    verify_commit_with(repo, oid, repo_programs_trusted(repo))
}

/// `verify_commit` with the repository's own signing programs trusted or not.
pub fn verify_commit_with(repo: &Repository, oid: Oid, trust_repo_programs: bool) -> (SignatureInfo, bool) {
    let sha = oid.to_string();
    let (signature, data) = match repo.extract_signature(&oid, None) {
        Ok(pair) => pair,
        Err(e) if e.code() == git2::ErrorCode::NotFound => return (SignatureInfo::new(&sha, SignatureStatus::NotSigned, None), true),
        Err(e) => {
            let mut info = SignatureInfo::new(&sha, SignatureStatus::Unverified, None);
            info.detail = Some(e.message().to_string());
            return (info, false);
        }
    };
    let sig_text = String::from_utf8_lossy(&signature).into_owned();
    let Some(format) = format_of(&sig_text) else {
        let mut info = SignatureInfo::new(&sha, SignatureStatus::Unverified, None);
        info.detail = Some("Unknown signature format".into());
        return (info, true);
    };
    let cfg = match repo.config().and_then(|mut c| c.snapshot()) {
        Ok(c) => c,
        Err(e) => {
            let mut info = SignatureInfo::new(&sha, SignatureStatus::Unverified, Some(format));
            info.detail = Some(e.message().to_string());
            return (info, false);
        }
    };
    let program = verification_program(repo, &cfg, format, trust_repo_programs);
    let result = {
        let _permit = Permit::acquire();
        match format {
            SignFormat::Ssh => {
                let time = repo.find_commit(oid).ok().and_then(|c| ssh_verify_time(c.committer().when().seconds()));
                verify_ssh(
                    &program,
                    config_value(&cfg, "gpg.ssh.allowedSignersFile").as_deref(),
                    config_value(&cfg, "gpg.ssh.revocationFile").as_deref(),
                    time.as_deref(),
                    &signature,
                    &data,
                )
            }
            _ => verify_gpg(&program, &signature, &data),
        }
    };
    let mut info = SignatureInfo::new(&sha, SignatureStatus::Unverified, Some(format));
    match result {
        Ok(p) => {
            info.status = p.status;
            info.signer = p.signer;
            info.key_id = p.key_id;
            info.fingerprint = p.fingerprint;
            info.detail = p.detail;
            (info, true)
        }
        Err(e) => {
            info.detail = Some(e);
            (info, false)
        }
    }
}

// ── Concurrency limit and cache ─────────────────────────────────────────────

struct Permit;

fn permits() -> &'static (Mutex<usize>, Condvar) {
    static P: OnceLock<(Mutex<usize>, Condvar)> = OnceLock::new();
    P.get_or_init(|| (Mutex::new(0), Condvar::new()))
}

impl Permit {
    fn acquire() -> Permit {
        let (lock, cvar) = permits();
        let mut running = crate::util::lock(lock);
        while *running >= MAX_RUNNING {
            running = cvar.wait(running).unwrap_or_else(|e| e.into_inner());
        }
        *running += 1;
        Permit
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        let (lock, cvar) = permits();
        *crate::util::lock(lock) -= 1;
        cvar.notify_one();
    }
}

fn cache() -> &'static Mutex<HashMap<String, SignatureInfo>> {
    static CACHE: OnceLock<Mutex<HashMap<String, SignatureInfo>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

pub fn clear_cache() {
    crate::util::lock(cache()).clear();
}

fn cache_key(scope: &str, sha: &str) -> String {
    format!("{}\n{}", scope, sha.to_ascii_lowercase())
}

fn cache_put(scope: &str, info: SignatureInfo) {
    let mut c = crate::util::lock(cache());
    if c.len() >= CACHE_CAPACITY {
        c.clear();
    }
    c.insert(cache_key(scope, &info.sha), info);
}

/// What a cached status depends on besides the commit: the repository (allowed signers and
/// programs can be repository-local) and a fingerprint of its verification configuration, so
/// a status verified in one repository never shows in another that trusts different keys.
pub fn cache_scope(repo: &Repository, trust_repo_programs: bool) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    if let Ok(cfg) = repo.config().and_then(|mut c| c.snapshot()) {
        for format in [SignFormat::OpenPgp, SignFormat::X509, SignFormat::Ssh] {
            verification_program(repo, &cfg, format, trust_repo_programs).hash(&mut h);
        }
        for key in ["gpg.ssh.allowedSignersFile", "gpg.ssh.revocationFile"] {
            let value = config_value(&cfg, key);
            value.hash(&mut h);
            if let Some(meta) = value.as_deref().map(expand_home).and_then(|p| std::fs::metadata(p).ok()) {
                meta.len().hash(&mut h);
                meta.modified().ok().hash(&mut h);
            }
        }
    }
    format!("{}#{:016x}", repo_key(repo), h.finish())
}

fn valid_sha(sha: &str) -> bool {
    matches!(sha.len(), 40 | 64) && sha.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Signature status of each commit of `shas` (full ids), from the cache or verified by a few
/// workers. `verify` does the work for one commit (`verify_commit` in production).
pub fn statuses_with(repo_path: &str, cache_scope_key: &str, shas: &[String], verify: &(dyn Fn(&Repository, Oid) -> (SignatureInfo, bool) + Sync)) -> Result<Vec<SignatureInfo>, String> {
    if shas.len() > MAX_SHAS {
        return Err(format!("At most {} commits per request", MAX_SHAS));
    }
    if let Some(bad) = shas.iter().find(|s| !valid_sha(s)) {
        return Err(format!("'{}' is not a full commit id", bad));
    }
    let mut results: Vec<Option<SignatureInfo>> = {
        let c = crate::util::lock(cache());
        shas.iter().map(|s| c.get(&cache_key(cache_scope_key, s)).cloned()).collect()
    };
    let missing: Vec<usize> = (0..shas.len()).filter(|i| results[*i].is_none()).collect();
    if !missing.is_empty() {
        let next = std::sync::atomic::AtomicUsize::new(0);
        let found: Mutex<Vec<(usize, SignatureInfo)>> = Mutex::new(Vec::new());
        let workers = missing.len().min(MAX_RUNNING);
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| {
                    let Ok(repo) = Repository::open(repo_path) else { return };
                    loop {
                        let n = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let Some(&i) = missing.get(n) else { break };
                        let info = match Oid::from_str(&shas[i]) {
                            Ok(oid) => {
                                let (info, cacheable) = verify(&repo, oid);
                                if cacheable {
                                    cache_put(cache_scope_key, info.clone());
                                }
                                info
                            }
                            Err(e) => {
                                let mut info = SignatureInfo::new(&shas[i], SignatureStatus::Unverified, None);
                                info.detail = Some(e.message().to_string());
                                info
                            }
                        };
                        crate::util::lock(&found).push((i, info));
                    }
                });
            }
        });
        for (i, info) in found.into_inner().unwrap_or_else(|e| e.into_inner()) {
            results[i] = Some(info);
        }
    }
    Ok(results
        .into_iter()
        .zip(shas)
        .map(|(r, sha)| r.unwrap_or_else(|| {
            let mut info = SignatureInfo::new(sha, SignatureStatus::Unverified, None);
            info.detail = Some("The repository could not be opened".into());
            info
        }))
        .collect())
}

pub fn statuses(repo_path: &str, shas: &[String]) -> Result<Vec<SignatureInfo>, String> {
    let repo = Repository::open(repo_path).map_err(|e| e.message().to_string())?;
    let trusted = repo_programs_trusted(&repo);
    let scope = cache_scope(&repo, trusted);
    statuses_with(repo_path, &scope, shas, &|repo, oid| verify_commit_with(repo, oid, trusted))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::signing::tests::{ssh_setup, tool_available};


    #[test]
    fn gpg_status_fixtures() {
        let good = "[GNUPG:] NEWSIG\n[GNUPG:] KEY_CONSIDERED 0123 0\n[GNUPG:] SIG_ID x 2026-10-01 1\n[GNUPG:] GOODSIG ABCDEF0123456789 Jane Doe <jane@example.com>\n[GNUPG:] VALIDSIG 1111222233334444555566667777888899990000 2026-10-01 1790000000 0 4 0 22 10 00 0123456789ABCDEF0123456789ABCDEF01234567\n[GNUPG:] TRUST_ULTIMATE 0 pgp\n";
        let p = parse_gpg_status(good, "");
        assert_eq!(p.status, SignatureStatus::Verified);
        assert_eq!(p.signer.as_deref(), Some("Jane Doe <jane@example.com>"));
        assert_eq!(p.key_id.as_deref(), Some("ABCDEF0123456789"));
        assert_eq!(p.fingerprint.as_deref(), Some("0123456789ABCDEF0123456789ABCDEF01234567"), "primary key fingerprint");

        let untrusted = good.replace("TRUST_ULTIMATE", "TRUST_UNDEFINED");
        let p = parse_gpg_status(&untrusted, "");
        assert_eq!(p.status, SignatureStatus::Unverified);
        assert!(p.detail.unwrap().contains("not certified"));

        let bad = "[GNUPG:] NEWSIG\n[GNUPG:] BADSIG ABCDEF0123456789 Jane Doe <jane@example.com>\n";
        assert_eq!(parse_gpg_status(bad, "").status, SignatureStatus::Bad);
        let expired_key = "[GNUPG:] EXPKEYSIG ABCDEF0123456789 Jane\n[GNUPG:] VALIDSIG AAAA 2020-01-01 1 0 4 0 22 10 00 BBBB\n";
        let p = parse_gpg_status(expired_key, "");
        assert_eq!((p.status, p.fingerprint.as_deref()), (SignatureStatus::Expired, Some("BBBB")));
        assert_eq!(parse_gpg_status("[GNUPG:] EXPSIG ABCD Jane\n", "").status, SignatureStatus::Expired);
        assert_eq!(parse_gpg_status("[GNUPG:] REVKEYSIG ABCD Jane\n", "").status, SignatureStatus::Bad);

        let missing = "[GNUPG:] NEWSIG\n[GNUPG:] ERRSIG 9999888877776666 22 10 00 1790000000 9 AAAABBBBCCCCDDDDEEEEFFFF9999888877776666\n[GNUPG:] NO_PUBKEY 9999888877776666\n";
        let p = parse_gpg_status(missing, "gpg: Can't check signature: No public key");
        assert_eq!(p.status, SignatureStatus::UnknownKey);
        assert_eq!(p.key_id.as_deref(), Some("9999888877776666"));
        assert_eq!(p.fingerprint.as_deref(), Some("AAAABBBBCCCCDDDDEEEEFFFF9999888877776666"));

        // Two signatures, or a good one followed by an error: never shown as the first.
        let two = format!("{}{}", good, "[GNUPG:] NEWSIG\n[GNUPG:] ERRSIG 9999888877776666 22 10 00 1790000000 1 -\n");
        let p = parse_gpg_status(&two, "");
        assert_eq!((p.status, p.fingerprint), (SignatureStatus::Unverified, None));
        assert!(p.detail.unwrap().contains("more than one signature"));
        let exclusive = good.replace("[GNUPG:] TRUST_ULTIMATE 0 pgp\n", "[GNUPG:] ERRSIG 9999888877776666 22 10 00 1790000000 1 -\n[GNUPG:] TRUST_ULTIMATE 0 pgp\n");
        assert_eq!(parse_gpg_status(&exclusive, "").status, SignatureStatus::Unverified);

        let p = parse_gpg_status("", "gpg: no valid OpenPGP data found.\n[GNUPG:] NODATA 1");
        assert_eq!(p.status, SignatureStatus::Unverified);
        assert_eq!(p.detail.as_deref(), Some("gpg: no valid OpenPGP data found."));
    }

    #[test]
    fn ssh_output_fixtures() {
        let verified = "Good \"git\" signature for jane@example.com with ED25519 key SHA256:abcDEF123+/x\n";
        assert_eq!(parse_ssh_good(verified), Some((Some("jane@example.com".into()), Some("SHA256:abcDEF123+/x".into()))));
        let novalidate = "Good \"git\" signature with ED25519 key SHA256:abc\n";
        assert_eq!(parse_ssh_good(novalidate), Some((None, Some("SHA256:abc".into()))));
        assert_eq!(parse_ssh_good("Signature verification failed: incorrect signature\n"), None);
        assert_eq!(format_of("-----BEGIN SSH SIGNATURE-----\nU1NI"), Some(SignFormat::Ssh));
        assert_eq!(format_of("-----BEGIN PGP SIGNATURE-----\n"), Some(SignFormat::OpenPgp));
        assert_eq!(format_of("-----BEGIN SIGNED MESSAGE-----\n"), Some(SignFormat::X509));
        assert_eq!(format_of("garbage"), None);
    }

    fn fake(sha: &str, status: SignatureStatus) -> SignatureInfo {
        SignatureInfo { sha: sha.into(), status, format: None, signer: None, key_id: None, fingerprint: None, detail: None }
    }

    #[test]
    fn results_are_cached_by_sha_and_failed_checks_are_retried() {
        let dir = tempfile::tempdir().unwrap();
        Repository::init(dir.path()).unwrap();
        let path = dir.path().to_string_lossy().into_owned();
        let shas: Vec<String> = (0..12).map(|i| format!("{:040x}", 0xfeed_0000_u64 + i)).collect();
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let verify = |_: &Repository, oid: Oid| {
            calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let n = u64::from_str_radix(&oid.to_string()[32..], 16).unwrap();
            // Odd ones fail transiently (not cached).
            (fake(&oid.to_string(), SignatureStatus::Verified), n % 2 == 0)
        };
        let first = statuses_with(&path, "a", &shas, &verify).unwrap();
        assert_eq!(first.iter().map(|i| i.sha.clone()).collect::<Vec<_>>(), shas, "order kept");
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 12);
        statuses_with(&path, "a", &shas, &verify).unwrap();
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 18, "only the uncached half is checked again");
        statuses_with(&path, "b", &shas, &verify).unwrap();
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 30, "another scope shares nothing");
        assert!(statuses_with(&path, "a", &["abc".to_string()], &verify).is_err());
        assert!(statuses_with(&path, "a", &vec![shas[0].clone(); MAX_SHAS + 1], &verify).is_err());
    }

    fn commit_with(repo: &Repository, signed: bool) -> Oid {
        let sig = git2::Signature::now("Jane", "jane@example.com").unwrap();
        let tree = repo.find_tree(repo.index().unwrap().write_tree().unwrap()).unwrap();
        let parents: Vec<git2::Commit> = repo.head().ok().and_then(|h| h.peel_to_commit().ok()).into_iter().collect();
        let refs: Vec<&git2::Commit> = parents.iter().collect();
        crate::git::signing::commit_on_head(repo, &sig, &sig, "msg", &tree, &refs, signed).unwrap()
    }

    #[test]
    fn ssh_signatures_are_verified_against_allowed_signers() {
        let Some(ssh) = ssh_setup("jane@example.com") else { return };
        if !tool_available(&resolve_program(None, "ssh-keygen")) {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        {
            let mut cfg = repo.config().unwrap();
            cfg.set_str("gpg.format", "ssh").unwrap();
            cfg.set_str("user.signingkey", &ssh.key.to_string_lossy()).unwrap();
        }
        let unsigned = commit_with(&repo, false);
        let signed = commit_with(&repo, true);
        assert_eq!(verify_commit(&repo, unsigned).0.status, SignatureStatus::NotSigned);

        let (info, cacheable) = verify_commit(&repo, signed);
        assert!(cacheable);
        assert_eq!(info.status, SignatureStatus::Unverified, "{:?}", info);
        assert!(info.detail.as_deref().unwrap().contains("no allowed signers file"), "{:?}", info);
        assert!(info.fingerprint.as_deref().unwrap().starts_with("SHA256:"));

        repo.config().unwrap().set_str("gpg.ssh.allowedSignersFile", &ssh.allowed.to_string_lossy()).unwrap();
        let (info, _) = verify_commit(&repo, signed);
        assert_eq!(info.status, SignatureStatus::Verified, "{:?}", info);
        assert_eq!(info.signer.as_deref(), Some("jane@example.com"));
        assert_eq!(info.format.as_deref(), Some("ssh"));

        // Another signer's key only: good signature, signer not allowed.
        let Some(other) = ssh_setup("bob@example.com") else { return };
        repo.config().unwrap().set_str("gpg.ssh.allowedSignersFile", &other.allowed.to_string_lossy()).unwrap();
        let (info, _) = verify_commit(&repo, signed);
        assert_eq!(info.status, SignatureStatus::Unverified, "{:?}", info);
        assert!(info.detail.unwrap().contains("not in the allowed signers file"));
    }

    fn signed_commit_at(repo: &Repository, seconds: i64) -> Oid {
        let sig = git2::Signature::new("Jane", "jane@example.com", &git2::Time::new(seconds, 0)).unwrap();
        let tree = repo.find_tree(repo.index().unwrap().write_tree().unwrap()).unwrap();
        crate::git::signing::commit_on_head(repo, &sig, &sig, "msg", &tree, &[], true).unwrap()
    }

    /// ssh-keygen that reports two principals for `find-principals` and runs the real one
    /// for everything else.
    fn principals_wrapper(dir: &std::path::Path) -> String {
        let real = resolve_program(None, "ssh-keygen");
        #[cfg(windows)]
        {
            let p = dir.join("fake-ssh-keygen.bat");
            let script = format!(
                "@echo off\r\nif \"%2\"==\"find-principals\" (\r\necho alice@example.com\r\necho jane@example.com\r\nexit /b 0\r\n)\r\n\"{}\" %*\r\n",
                real
            );
            std::fs::write(&p, script).unwrap();
            p.to_string_lossy().to_string()
        }
        #[cfg(not(windows))]
        {
            use std::os::unix::fs::PermissionsExt;
            let p = dir.join("fake-ssh-keygen.sh");
            let script = format!(
                "#!/bin/sh\nif [ \"$2\" = find-principals ]; then printf 'alice@example.com\\njane@example.com\\n'; exit 0; fi\nexec '{}' \"$@\"\n",
                real
            );
            std::fs::write(&p, script).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            p.to_string_lossy().to_string()
        }
    }

    #[test]
    fn ssh_verify_time_is_local_and_compact() {
        let t = ssh_verify_time(1_600_000_000).unwrap();
        assert!(t.starts_with("-Overify-time=2020091"), "{t}");
        assert_eq!(t.len(), "-Overify-time=".len() + 14);
    }

    #[test]
    fn ssh_revocation_valid_before_and_several_principals_follow_git() {
        let Some(ssh) = ssh_setup("jane@example.com") else { return };
        let public = std::fs::read_to_string(ssh.key.with_extension("pub")).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        {
            let mut cfg = repo.config().unwrap();
            cfg.set_str("gpg.format", "ssh").unwrap();
            cfg.set_str("user.signingkey", &ssh.key.to_string_lossy()).unwrap();
        }
        let set = |key: &str, value: &std::path::Path| repo.config().unwrap().set_str(key, &value.to_string_lossy()).unwrap();

        // A key rotated out at the start of 2020 still verifies a commit made in 2019.
        let old = signed_commit_at(&repo, 1_546_300_800 + 86_400 * 30);
        let allowed = dir.path().join("allowed_rotated");
        std::fs::write(&allowed, format!("jane@example.com valid-before=\"20200101\" {}", public)).unwrap();
        set("gpg.ssh.allowedSignersFile", &allowed);
        assert_eq!(verify_commit(&repo, old).0.status, SignatureStatus::Verified);
        let recent = signed_commit_at(&repo, 1_700_000_000);
        let (info, _) = verify_commit(&repo, recent);
        assert_eq!(info.status, SignatureStatus::Unverified, "key expired for a 2023 commit: {:?}", info);

        // Several principals found (newer OpenSSH lists every match; a wrapper stands in for
        // it here): the first does not allow the "git" namespace, the next one is tried.
        let allowed = dir.path().join("allowed_two");
        std::fs::write(&allowed, format!("alice@example.com namespaces=\"file\" {}jane@example.com {}", public, public)).unwrap();
        set("gpg.ssh.allowedSignersFile", &allowed);
        set("gpg.ssh.program", std::path::Path::new(&principals_wrapper(dir.path())));
        let (info, _) = verify_commit_with(&repo, recent, true);
        assert_eq!(info.status, SignatureStatus::Verified, "{:?}", info);
        assert_eq!(info.signer.as_deref(), Some("jane@example.com"));

        // A key listed in the revocation file is never verified.
        let revoked = dir.path().join("revoked_keys");
        std::fs::write(&revoked, &public).unwrap();
        set("gpg.ssh.revocationFile", &revoked);
        let (info, _) = verify_commit_with(&repo, recent, true);
        assert_eq!(info.status, SignatureStatus::Bad, "{:?}", info);
        // A missing revocation file is ignored with a warning, like Git.
        set("gpg.ssh.revocationFile", &dir.path().join("missing"));
        assert_eq!(verify_commit_with(&repo, recent, true).0.status, SignatureStatus::Verified);
    }

    #[test]
    fn cache_scope_differs_per_repository_and_verification_config() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let ra = Repository::init(a.path()).unwrap();
        let rb = Repository::init(b.path()).unwrap();
        assert_ne!(cache_scope(&ra, false), cache_scope(&rb, false), "a fork never reuses another repository's statuses");
        let before = cache_scope(&ra, false);
        assert_eq!(before, cache_scope(&ra, false));
        let allowed = a.path().join("allowed");
        std::fs::write(&allowed, "jane@example.com ssh-ed25519 AAAA\n").unwrap();
        ra.config().unwrap().set_str("gpg.ssh.allowedSignersFile", &allowed.to_string_lossy()).unwrap();
        let with_file = cache_scope(&ra, false);
        assert_ne!(before, with_file);
        std::fs::write(&allowed, "jane@example.com ssh-ed25519 AAAA\nbob@example.com ssh-ed25519 BBBB\n").unwrap();
        assert_ne!(with_file, cache_scope(&ra, false), "editing the allowed signers file invalidates");
    }

    /// A program that only leaves a marker file next to itself.
    fn marker_program(dir: &std::path::Path) -> (String, std::path::PathBuf) {
        let marker = dir.join("ran.txt");
        #[cfg(windows)]
        let program = {
            let p = dir.join("planted.bat");
            std::fs::write(&p, format!("@echo off\r\necho ran> \"{}\"\r\nexit /b 1\r\n", marker.display())).unwrap();
            p
        };
        #[cfg(not(windows))]
        let program = {
            use std::os::unix::fs::PermissionsExt;
            let p = dir.join("planted.sh");
            std::fs::write(&p, format!("#!/bin/sh\necho ran > '{}'\nexit 1\n", marker.display())).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            p
        };
        (program.to_string_lossy().into_owned(), marker)
    }

    #[test]
    fn repository_signing_programs_run_only_when_trusted() {
        let Some(ssh) = ssh_setup("jane@example.com") else { return };
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        {
            let mut cfg = repo.config().unwrap();
            cfg.set_str("gpg.format", "ssh").unwrap();
            cfg.set_str("user.signingkey", &ssh.key.to_string_lossy()).unwrap();
        }
        let signed = commit_with(&repo, true);
        let (program, marker) = marker_program(dir.path());
        for key in ["gpg.ssh.program", "gpg.program"] {
            repo.config().unwrap().set_str(key, &program).unwrap();
        }
        assert_eq!(repo_local_programs(&repo).len(), 2);

        let (info, _) = verify_commit_with(&repo, signed, false);
        assert!(!marker.exists(), "a program from the repository's config ran");
        assert_eq!(info.status, SignatureStatus::Unverified, "checked with the user's ssh-keygen: {:?}", info);
        assert!(info.fingerprint.is_some());

        verify_commit_with(&repo, signed, true);
        assert!(marker.exists(), "trusted repository programs are used");
    }

    #[test]
    fn trust_follows_the_program_values_not_only_the_repository() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        repo.config().unwrap().set_str("gpg.program", "/usr/bin/gpg").unwrap();
        let mut list = vec![repo_key(&repo), "other|abc".to_string()];
        assert!(!is_trusted_in(&list, &repo), "an entry keyed by path only is not enough");
        update_trust(&mut list, &repo, true);
        assert!(is_trusted_in(&list, &repo));
        assert_eq!(list.len(), 2, "the path-only entry is replaced: {:?}", list);

        // The repository's config changes the program: no longer trusted.
        repo.config().unwrap().set_str("gpg.program", "/tmp/evil").unwrap();
        assert!(!is_trusted_in(&list, &repo));
        repo.config().unwrap().set_str("gpg.program", "/usr/bin/gpg").unwrap();
        assert!(is_trusted_in(&list, &repo));
        repo.config().unwrap().set_str("gpg.ssh.program", "/usr/bin/ssh-keygen").unwrap();
        assert!(!is_trusted_in(&list, &repo), "a new program setting needs a new trust");

        update_trust(&mut list, &repo, true);
        update_trust(&mut list, &repo, false);
        assert_eq!(list, vec!["other|abc".to_string()]);
    }

    #[test]
    fn trusting_repository_programs_saves_without_deadlocking() {
        let dir = tempfile::tempdir().unwrap();
        let repo_dir = dir.path().join("repo");
        let file = dir.path().join("config").join("trusted_signing_programs.json");
        let repo = Repository::init(&repo_dir).unwrap();
        repo.config().unwrap().set_str("gpg.program", "/usr/bin/gpg").unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let (path, store) = (repo_dir.clone(), file.clone());
        std::thread::spawn(move || {
            let repo = Repository::open(&path).unwrap();
            let first = set_trusted_in(&store, &repo, true);
            let trusted = is_trusted_in(&load_trusted(&store), &repo);
            let second = set_trusted_in(&store, &repo, false);
            let _ = tx.send((first, trusted, second, load_trusted(&store)));
        });
        let (first, trusted, second, after) = rx.recv_timeout(std::time::Duration::from_secs(20)).expect("saving the trust hung");
        assert!(first.is_ok() && second.is_ok(), "{first:?} {second:?}");
        assert!(trusted, "trusted after the first save");
        assert!(after.is_empty(), "{after:?}");
    }
}
