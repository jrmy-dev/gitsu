//! Signing of commits and tags (OpenPGP via gpg, X.509 via gpgsm, SSH via ssh-keygen),
//! following git's `commit.gpgsign` / `tag.gpgSign` / `gpg.format` / `gpg.program` /
//! `user.signingkey` config.

use git2::{Commit, Config, Object, ObjectType, Oid, Repository, Signature, Tree};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::Duration;

use super::types::{GitError, GitResult};

fn git_err(msg: impl Into<String>) -> GitError {
    GitError::Git(msg.into())
}

/// gpg may wait for its pinentry dialog while the user types a passphrase.
const SIGN_TIMEOUT: Duration = Duration::from_secs(180);

/// External program without a flashing console window on Windows, stdin closed.
pub(crate) fn program_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    cmd.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn executable_name(name: &str) -> String {
    if cfg!(windows) && Path::new(name).extension().is_none() {
        format!("{}.exe", name)
    } else {
        name.to_string()
    }
}

fn on_path(name: &str) -> bool {
    let exe = executable_name(name);
    std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).any(|dir| dir.join(&exe).is_file()))
        .unwrap_or(false)
}

/// `usr/bin` folders of Git for Windows installations, where its own gpg and ssh-keygen live
/// (the Git CLI uses them even though they are not on PATH).
fn git_for_windows_bins() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            if dir.join("git.exe").is_file() {
                // `Git\cmd`, `Git\bin` or `Git\mingw64\bin`.
                for up in [dir.parent(), dir.parent().and_then(Path::parent)].into_iter().flatten() {
                    out.push(up.join("usr").join("bin"));
                }
            }
        }
    }
    if let Some(pf) = std::env::var_os("ProgramFiles") {
        out.push(PathBuf::from(pf).join("Git").join("usr").join("bin"));
    }
    out
}

/// The program to run: the configured one, else `default` from PATH, else (Windows) the copy
/// bundled with Git for Windows.
pub(crate) fn resolve_program(configured: Option<String>, default: &str) -> String {
    if let Some(p) = configured {
        return p;
    }
    if cfg!(windows) && !on_path(default) {
        let exe = executable_name(default);
        if let Some(found) = git_for_windows_bins().into_iter().map(|d| d.join(&exe)).find(|p| p.is_file()) {
            return found.to_string_lossy().into_owned();
        }
    }
    default.to_string()
}

/// Runs `cmd` without a terminal, killed after `timeout`.
pub(crate) fn run_program(program: &str, cmd: Command, stdin: Option<Vec<u8>>, timeout: Duration) -> GitResult<Output> {
    let limits = crate::util::RunLimits { total: Some(timeout), idle: None, output_cap: Some(1024 * 1024), cancelled: &|| false };
    crate::util::output_with_limits(cmd, &limits, stdin).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => not_found(program),
        std::io::ErrorKind::TimedOut => git_err(format!(
            "'{}' did not finish within {} seconds (was it waiting for a passphrase?)",
            program,
            timeout.as_secs()
        )),
        _ => git_err(format!("Failed to run '{}': {}", program, e)),
    })
}

fn not_found(program: &str) -> GitError {
    git_err(format!(
        "Signing program '{}' was not found. Install it, set gpg.program (or gpg.ssh.program) in your \
         git config, or disable signing.",
        program
    ))
}

/// stderr of a failed run without gpg's machine-readable status lines.
pub(crate) fn stderr_detail(stderr: &[u8]) -> String {
    String::from_utf8_lossy(stderr)
        .lines()
        .filter(|l| !l.starts_with("[GNUPG:]"))
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_string()
}

fn failure(program: &str, stderr: &[u8]) -> GitError {
    let detail = stderr_detail(stderr);
    git_err(format!(
        "Signing with '{}' failed{}",
        program,
        if detail.is_empty() { String::new() } else { format!(": {}", detail) }
    ))
}

pub(crate) fn config_value(cfg: &Config, key: &str) -> Option<String> {
    cfg.get_string(key).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

/// Signing applies when the caller asks for it or when `commit.gpgsign` is true.
pub(crate) fn sign_enabled(repo: &Repository, requested: bool) -> bool {
    requested
        || repo
            .config()
            .and_then(|c| c.get_bool("commit.gpgsign"))
            .unwrap_or(false)
}

/// `tag.gpgSign` (annotated tags are signed unless the user opted out).
pub(crate) fn tag_sign_configured(repo: &Repository) -> bool {
    repo.config().and_then(|c| c.get_bool("tag.gpgsign")).unwrap_or(false)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignFormat {
    OpenPgp,
    X509,
    Ssh,
}

impl SignFormat {
    pub fn parse(value: Option<&str>) -> SignFormat {
        match value.map(str::to_ascii_lowercase).as_deref() {
            Some("ssh") => SignFormat::Ssh,
            Some("x509") => SignFormat::X509,
            _ => SignFormat::OpenPgp,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            SignFormat::OpenPgp => "openpgp",
            SignFormat::X509 => "x509",
            SignFormat::Ssh => "ssh",
        }
    }
}

/// Program used for `format`, like git: `gpg.<format>.program`, then `gpg.program` for OpenPGP.
pub(crate) fn program_for(cfg: &Config, format: SignFormat) -> String {
    match format {
        SignFormat::Ssh => resolve_program(config_value(cfg, "gpg.ssh.program"), "ssh-keygen"),
        SignFormat::X509 => resolve_program(config_value(cfg, "gpg.x509.program"), "gpgsm"),
        SignFormat::OpenPgp => resolve_program(
            config_value(cfg, "gpg.openpgp.program").or_else(|| config_value(cfg, "gpg.program")),
            "gpg",
        ),
    }
}

/// How signatures are made with a given config.
#[derive(Debug, Clone)]
pub(crate) struct Signer {
    pub format: SignFormat,
    pub program: String,
    pub key: String,
}

impl Signer {
    /// `ident` ("Name <email>") is the key used by gpg / gpgsm when `user.signingkey` is unset.
    pub fn from_config(cfg: &Config, ident: &str) -> GitResult<Signer> {
        let format = SignFormat::parse(config_value(cfg, "gpg.format").as_deref());
        let key = match (format, config_value(cfg, "user.signingkey")) {
            (_, Some(k)) => k,
            (SignFormat::Ssh, None) => {
                return Err(git_err("SSH signing needs a key: set user.signingkey in your git config (Settings › Signing)."))
            }
            (_, None) => ident.to_string(),
        };
        Ok(Signer { format, program: program_for(cfg, format), key })
    }

    /// Armored detached signature of `payload`.
    pub fn sign(&self, payload: &str) -> GitResult<String> {
        match self.format {
            SignFormat::Ssh => sign_with_ssh(&self.program, &self.key, payload),
            _ => sign_with_gpg(&self.program, &self.key, payload),
        }
    }
}

/// gpg / gpgsm: payload on stdin, armored detached signature on stdout.
fn sign_with_gpg(program: &str, key: &str, payload: &str) -> GitResult<String> {
    let mut cmd = program_command(program);
    cmd.args(["--status-fd=2", "-bsau", key]);
    let out = run_program(program, cmd, Some(payload.as_bytes().to_vec()), SIGN_TIMEOUT)?;
    let signature = String::from_utf8_lossy(&out.stdout).into_owned();
    if !out.status.success() || signature.trim().is_empty() {
        return Err(failure(program, &out.stderr));
    }
    Ok(signature)
}

/// A temporary file removed when dropped.
pub(crate) struct TempFile(pub PathBuf);

impl TempFile {
    pub fn new(suffix: &str) -> TempFile {
        TempFile(std::env::temp_dir().join(format!("gitsu-sign-{}{}", uuid::Uuid::new_v4(), suffix)))
    }

    pub fn with_content(suffix: &str, content: &[u8]) -> GitResult<TempFile> {
        let f = TempFile::new(suffix);
        std::fs::write(&f.0, content).map_err(GitError::Io)?;
        Ok(f)
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// `user.signingkey` for SSH: a public key literal (`key::ssh-ed25519 …`, or a bare
/// `ssh-…` line), else a key file path (`~/` expanded).
pub(crate) fn ssh_key_literal(key: &str) -> Option<&str> {
    if let Some(literal) = key.strip_prefix("key::") {
        Some(literal)
    } else if key.starts_with("ssh-") || key.starts_with("ecdsa-") || key.starts_with("sk-") {
        Some(key)
    } else {
        None
    }
}

pub(crate) fn expand_home(path: &str) -> PathBuf {
    match path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        Some(rest) => dirs::home_dir().map(|h| h.join(rest)).unwrap_or_else(|| path.into()),
        None => path.into(),
    }
}

/// ssh-keygen -Y sign: works on files, like git does.
fn sign_with_ssh(program: &str, key: &str, payload: &str) -> GitResult<String> {
    let literal_file = match ssh_key_literal(key) {
        Some(literal) => Some(TempFile::with_content(".pub", literal.as_bytes())?),
        None => None,
    };
    let key_path = literal_file.as_ref().map(|f| f.0.clone()).unwrap_or_else(|| expand_home(key));
    let payload_file = TempFile::with_content("", payload.as_bytes())?;
    let sig_file = TempFile(PathBuf::from(format!("{}.sig", payload_file.0.display())));

    let mut cmd = program_command(program);
    cmd.args(["-Y", "sign", "-n", "git", "-f"]).arg(&key_path).arg(&payload_file.0);
    let out = run_program(program, cmd, None, SIGN_TIMEOUT)?;
    if !out.status.success() {
        return Err(with_ssh_support_note(failure(program, &out.stderr)));
    }
    std::fs::read_to_string(&sig_file.0).map_err(|_| with_ssh_support_note(failure(program, &out.stderr)))
}

/// Git 2.34 added `gpg.format = ssh`.
const MIN_GIT_FOR_SSH_SIGNING: (u32, u32) = (2, 34);

/// What the `ssh-keygen` that signs can do (it is the program Git and Gitsu run, not `ssh`).
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum KeygenSupport {
    /// Could not be probed (timeout, odd failure): no verdict.
    Unknown,
    Missing,
    /// `-Y` is not an option: OpenSSH older than 8.0.
    TooOld,
    Signs,
}

/// `ssh-keygen -Y` options exist from OpenSSH 8.0; older ones answer "unknown option".
pub(crate) fn keygen_support_from_output(output: &str) -> KeygenSupport {
    let lower = output.to_ascii_lowercase();
    if lower.contains("unknown option") || lower.contains("illegal option") || lower.contains("invalid option") {
        KeygenSupport::TooOld
    } else {
        KeygenSupport::Signs
    }
}

/// Why SSH commit signing cannot work with this Git and `ssh-keygen` (`None`: fine, or unknown).
pub(crate) fn ssh_signing_warning(git: Option<(u32, u32)>, keygen: &KeygenSupport, program: &str) -> Option<String> {
    let show = |v: (u32, u32)| format!("{}.{}", v.0, v.1);
    let mut problems = Vec::new();
    if let Some(v) = git.filter(|v| *v < MIN_GIT_FOR_SSH_SIGNING) {
        problems.push(format!("Git {} is too old (SSH signing needs Git {} or later)", show(v), show(MIN_GIT_FOR_SSH_SIGNING)));
    }
    match keygen {
        KeygenSupport::Missing => problems.push(format!("'{}' was not found (SSH signing needs OpenSSH 8.0 or later)", program)),
        KeygenSupport::TooOld => problems.push(format!("'{}' is too old: it has no -Y signing support (SSH signing needs OpenSSH 8.0 or later)", program)),
        KeygenSupport::Unknown | KeygenSupport::Signs => {}
    }
    if problems.is_empty() {
        None
    } else {
        Some(format!("{}. Update it, or sign with OpenPGP instead.", problems.join("; ")))
    }
}

fn probe_keygen(program: &str) -> KeygenSupport {
    let mut cmd = program_command(program);
    // No subcommand: an old ssh-keygen rejects the option itself, a recent one prints the usage of -Y.
    cmd.arg("-Y");
    match run_program(program, cmd, None, Duration::from_secs(10)) {
        Ok(out) => keygen_support_from_output(&format!("{}\n{}", String::from_utf8_lossy(&out.stderr), String::from_utf8_lossy(&out.stdout))),
        Err(e) if e.to_string().contains("was not found") => KeygenSupport::Missing,
        Err(_) => KeygenSupport::Unknown,
    }
}

/// Checks the installed Git and the `ssh-keygen` that signs against what SSH commit signing needs.
pub fn check_ssh_signing_support() -> Option<String> {
    let git = crate::util::run_git(".", &["--version"]).ok().and_then(|t| super::hooks::parse_git_version(&t));
    let program = Config::open_default().map(|cfg| program_for(&cfg, SignFormat::Ssh)).unwrap_or_else(|_| resolve_program(None, "ssh-keygen"));
    ssh_signing_warning(git, &probe_keygen(&program), &program)
}

/// A failed SSH signature explains an outdated Git or OpenSSH, the likely cause on old systems.
fn with_ssh_support_note(e: GitError) -> GitError {
    match check_ssh_signing_support() {
        Some(note) => git_err(format!("{} ({})", e, note)),
        None => e,
    }
}

fn committer_ident(sig: &Signature<'_>) -> String {
    format!("{} <{}>", sig.name().unwrap_or(""), sig.email().unwrap_or(""))
}

fn sign_payload(repo: &Repository, payload: &str, ident: &Signature<'_>) -> GitResult<String> {
    let cfg = repo.config()?;
    Signer::from_config(&cfg, &committer_ident(ident))?.sign(payload)
}

/// Creates a signed commit object without updating any reference.
pub(crate) fn create_signed_commit(
    repo: &Repository,
    author: &Signature<'_>,
    committer: &Signature<'_>,
    message: &str,
    tree: &Tree<'_>,
    parents: &[&Commit<'_>],
) -> GitResult<Oid> {
    let buf = repo.commit_create_buffer(author, committer, message, tree, parents)?;
    let content = buf
        .as_str()
        .ok_or_else(|| git_err("Cannot sign a commit whose content is not valid UTF-8"))?;
    let signature = sign_payload(repo, content, committer)?;
    Ok(repo.commit_signed(content, &signature, None)?)
}

/// `Name <email> <seconds> <+hhmm>`, as in commit and tag headers.
pub(crate) fn format_ident(sig: &Signature<'_>) -> String {
    let when = sig.when();
    let offset = when.offset_minutes().abs();
    format!(
        "{} {} {}{:02}{:02}",
        committer_ident(sig),
        when.seconds(),
        if when.offset_minutes() < 0 { '-' } else { '+' },
        offset / 60,
        offset % 60
    )
}

fn type_name(kind: Option<ObjectType>) -> GitResult<&'static str> {
    match kind {
        Some(ObjectType::Commit) => Ok("commit"),
        Some(ObjectType::Tree) => Ok("tree"),
        Some(ObjectType::Blob) => Ok("blob"),
        Some(ObjectType::Tag) => Ok("tag"),
        _ => Err(git_err("Cannot tag an object of unknown type")),
    }
}

/// The unsigned tag object (`git tag -a`): headers, blank line, cleaned message ending in a
/// newline. The signature is appended to it, as `git tag -s` does.
pub(crate) fn tag_payload(name: &str, target: &Object<'_>, tagger: &Signature<'_>, message: &str) -> GitResult<String> {
    let message = git2::message_prettify(message, None)?;
    if message.is_empty() {
        return Err(git_err("An annotated tag needs a message"));
    }
    Ok(format!(
        "object {}\ntype {}\ntag {}\ntagger {}\n\n{}",
        target.id(),
        type_name(target.kind())?,
        name,
        format_ident(tagger),
        message
    ))
}

/// Creates `refs/tags/<name>` pointing at a new signed annotated tag object (never overwrites).
pub(crate) fn create_signed_tag(repo: &Repository, name: &str, target: &Object<'_>, tagger: &Signature<'_>, message: &str) -> GitResult<Oid> {
    let refname = format!("refs/tags/{}", name);
    if !git2::Reference::is_valid_name(&refname) {
        return Err(git_err(format!("'{}' is not a valid tag name", name)));
    }
    if repo.find_reference(&refname).is_ok() {
        return Err(git_err(format!("A tag named '{}' already exists", name)));
    }
    let payload = tag_payload(name, target, tagger, message)?;
    let signature = sign_payload(repo, &payload, tagger)?;
    let object = format!("{}{}", payload, signature);
    let oid = repo.odb()?.write(ObjectType::Tag, object.as_bytes())?;
    repo.find_tag(oid).map_err(|e| git_err(format!("The signed tag object is invalid: {}", e.message())))?;
    repo.reference(&refname, oid, false, "tag: signed")?;
    Ok(oid)
}

/// Points HEAD (its branch, or HEAD itself when detached) at `oid`, recording `reflog`.
pub(crate) fn update_head(repo: &Repository, oid: Oid, reflog: &str) -> GitResult<()> {
    let head = repo.find_reference("HEAD")?;
    match head.symbolic_target() {
        Some(branch) => {
            repo.reference(branch, oid, true, reflog)?;
        }
        None => repo.set_head_detached(oid)?,
    }
    Ok(())
}

/// Commits on HEAD, signing when requested or configured (`commit.gpgsign`).
pub(crate) fn commit_on_head(
    repo: &Repository,
    author: &Signature<'_>,
    committer: &Signature<'_>,
    message: &str,
    tree: &Tree<'_>,
    parents: &[&Commit<'_>],
    sign: bool,
) -> GitResult<Oid> {
    if !sign_enabled(repo, sign) {
        return Ok(repo.commit(Some("HEAD"), author, committer, message, tree, parents)?);
    }
    let oid = create_signed_commit(repo, author, committer, message, tree, parents)?;
    let kind = match parents.len() {
        0 => " (initial)",
        1 => "",
        _ => " (merge)",
    };
    let summary = message.lines().next().unwrap_or("");
    update_head(repo, oid, &format!("commit{}: {}", kind, summary))?;
    Ok(oid)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn tool_available(program: &str) -> bool {
        program_command(program).arg("--help").output().is_ok()
    }

    /// An SSH signing setup: an unencrypted ed25519 key and an allowed signers file.
    pub(crate) struct SshSetup {
        pub _dir: tempfile::TempDir,
        pub key: PathBuf,
        pub allowed: PathBuf,
    }

    pub(crate) fn ssh_setup(email: &str) -> Option<SshSetup> {
        let program = resolve_program(None, "ssh-keygen");
        if !tool_available(&program) {
            eprintln!("skipped: ssh-keygen not available");
            return None;
        }
        let dir = tempfile::tempdir().unwrap();
        let key = dir.path().join("id_test");
        let out = program_command(&program)
            .args(["-q", "-t", "ed25519", "-N", "", "-C", email, "-f"])
            .arg(&key)
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let public = std::fs::read_to_string(key.with_extension("pub")).unwrap();
        let allowed = dir.path().join("allowed_signers");
        std::fs::write(&allowed, format!("{} {}", email, public)).unwrap();
        Some(SshSetup { _dir: dir, key, allowed })
    }

    fn repo_with_commit() -> (tempfile::TempDir, Repository) {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        {
            let mut cfg = repo.config().unwrap();
            cfg.set_str("user.name", "Tag Tester").unwrap();
            cfg.set_str("user.email", "tagger@example.com").unwrap();
            let sig = Signature::now("Tag Tester", "tagger@example.com").unwrap();
            let tree = repo.find_tree(repo.index().unwrap().write_tree().unwrap()).unwrap();
            repo.commit(Some("HEAD"), &sig, &sig, "initial", &tree, &[]).unwrap();
        }
        (dir, repo)
    }

    #[test]
    fn ident_has_time_and_offset() {
        let t = git2::Time::new(1_700_000_000, -330);
        let sig = Signature::new("A B", "a@b.c", &t).unwrap();
        assert_eq!(format_ident(&sig), "A B <a@b.c> 1700000000 -0530");
        let sig = Signature::new("A", "a@b.c", &git2::Time::new(5, 60)).unwrap();
        assert_eq!(format_ident(&sig), "A <a@b.c> 5 +0100");
    }

    #[test]
    fn tag_payload_matches_git_format() {
        let (_dir, repo) = repo_with_commit();
        let head = repo.head().unwrap().peel(ObjectType::Commit).unwrap();
        let sig = Signature::new("T", "t@example.com", &git2::Time::new(10, 0)).unwrap();
        let payload = tag_payload("v1", &head, &sig, "Release 1  \n\n\n").unwrap();
        assert_eq!(payload, format!("object {}\ntype commit\ntag v1\ntagger T <t@example.com> 10 +0000\n\nRelease 1\n", head.id()));
        assert!(tag_payload("v1", &head, &sig, "  \n").is_err());
    }

    #[test]
    fn ssh_keygen_support_is_read_from_its_answer_to_dash_y() {
        let old = "ssh-keygen: unknown option -- Y\nusage: ssh-keygen [-q] [-b bits] [-C comment]\n";
        assert_eq!(keygen_support_from_output(old), KeygenSupport::TooOld);
        assert_eq!(keygen_support_from_output("ssh-keygen: illegal option -- Y\n"), KeygenSupport::TooOld);
        let recent = "option requires an argument -- Y\nusage: ssh-keygen -Y find-principals -s signature_file -f allowed_signers_file\n       ssh-keygen -Y sign -f key_file -n namespace file ...\n";
        assert_eq!(keygen_support_from_output(recent), KeygenSupport::Signs);
    }

    #[test]
    fn the_signing_probe_runs_the_program_it_is_given() {
        assert_eq!(probe_keygen("gitsu-no-such-ssh-keygen"), KeygenSupport::Missing);
    }

    #[test]
    fn old_git_or_ssh_keygen_is_flagged_for_ssh_signing() {
        let keygen = "ssh-keygen";
        assert_eq!(ssh_signing_warning(Some((2, 43)), &KeygenSupport::Signs, keygen), None);
        assert_eq!(ssh_signing_warning(Some((2, 34)), &KeygenSupport::Signs, keygen), None, "the minimum itself is fine");
        assert_eq!(ssh_signing_warning(None, &KeygenSupport::Unknown, keygen), None, "unknown is not a warning");
        let git = ssh_signing_warning(Some((2, 30)), &KeygenSupport::Signs, keygen).unwrap();
        assert!(git.contains("Git 2.30 is too old") && git.contains("2.34") && !git.contains("ssh-keygen"), "{git}");
        let old = ssh_signing_warning(Some((2, 40)), &KeygenSupport::TooOld, keygen).unwrap();
        assert!(old.contains("'ssh-keygen' is too old") && old.contains("8.0") && !old.contains("Git "), "{old}");
        let missing = ssh_signing_warning(Some((2, 40)), &KeygenSupport::Missing, "/opt/ssh-keygen").unwrap();
        assert!(missing.contains("'/opt/ssh-keygen' was not found"), "{missing}");
        let both = ssh_signing_warning(Some((2, 20)), &KeygenSupport::TooOld, keygen).unwrap();
        assert!(both.contains("Git 2.20") && both.contains("ssh-keygen") && both.ends_with("sign with OpenPGP instead."), "{both}");
    }

    #[test]
    fn ssh_key_literals_and_paths() {
        assert_eq!(ssh_key_literal("key::ssh-ed25519 AAAA x"), Some("ssh-ed25519 AAAA x"));
        assert_eq!(ssh_key_literal("ssh-rsa AAAA"), Some("ssh-rsa AAAA"));
        assert_eq!(ssh_key_literal("~/.ssh/id_ed25519.pub"), None);
        assert!(expand_home("~/.ssh/k").ends_with(Path::new(".ssh").join("k")));
    }

    #[test]
    fn signed_tag_with_ssh_verifies_with_git() {
        let Some(ssh) = ssh_setup("tagger@example.com") else { return };
        let (dir, repo) = repo_with_commit();
        {
            let mut cfg = repo.config().unwrap();
            cfg.set_str("gpg.format", "ssh").unwrap();
            cfg.set_str("user.signingkey", &ssh.key.to_string_lossy()).unwrap();
            cfg.set_str("gpg.ssh.allowedSignersFile", &ssh.allowed.to_string_lossy()).unwrap();
        }
        let head = repo.head().unwrap().peel(ObjectType::Commit).unwrap();
        let sig = Signature::now("Tag Tester", "tagger@example.com").unwrap();
        let oid = create_signed_tag(&repo, "v1.0", &head, &sig, "Release 1.0").unwrap();
        let tag = repo.find_tag(oid).unwrap();
        assert_eq!(tag.name(), Some("v1.0"));
        assert_eq!(tag.target_id(), head.id());
        let odb = repo.odb().unwrap();
        let raw = odb.read(oid).unwrap();
        let text = String::from_utf8_lossy(raw.data()).into_owned();
        assert!(text.contains("\n\nRelease 1.0\n-----BEGIN SSH SIGNATURE-----\n"), "{}", text);
        assert!(text.trim_end().ends_with("-----END SSH SIGNATURE-----"));
        assert!(create_signed_tag(&repo, "v1.0", &head, &sig, "again").unwrap_err().to_string().contains("already exists"));

        let out = crate::util::git_output(&dir.path().to_string_lossy(), &["tag", "-v", "v1.0"]).unwrap();
        let all = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        assert!(out.status.success(), "{}", all);
        assert!(all.contains("Good \"git\" signature for tagger@example.com"), "{}", all);
    }

    #[test]
    fn signed_tag_with_missing_program_creates_nothing() {
        let (_dir, repo) = repo_with_commit();
        repo.config().unwrap().set_str("gpg.program", "gitsu-missing-gpg-program").unwrap();
        let head = repo.head().unwrap().peel(ObjectType::Commit).unwrap();
        let sig = Signature::now("T", "t@example.com").unwrap();
        let err = create_signed_tag(&repo, "v2", &head, &sig, "msg").unwrap_err().to_string();
        assert!(err.contains("not found"), "{}", err);
        assert!(repo.find_reference("refs/tags/v2").is_err());
    }
}
