//! Signing keys: the GnuPG / gpgsm secret keys and SSH public keys available for signing,
//! key generation (`gpg --quick-gen-key`, `ssh-keygen`), public key export and a signing test.
//! Passphrases are only handed to the child process (stdin for gpg, `-N` for ssh-keygen) and
//! never stored or logged; private key files are only written by gpg and ssh-keygen.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use zeroize::Zeroizing;

use super::signing::{expand_home, program_command, run_program, stderr_detail, SignFormat, Signer};

/// Listing and exporting keys is quick; generation may wait for the pinentry dialog.
const LIST_TIMEOUT: Duration = Duration::from_secs(20);
const GENERATE_TIMEOUT: Duration = Duration::from_secs(180);

fn out_text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

// ── GnuPG / gpgsm keys ──────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct GpgKey {
    pub fingerprint: String,
    /// Long key id (the last 16 hex digits of the fingerprint for OpenPGP).
    pub key_id: String,
    /// User ids (OpenPGP) or certificate subjects (X.509).
    pub uids: Vec<String>,
    pub algorithm: String,
    pub created: Option<u64>,
    pub expires: Option<u64>,
    pub can_sign: bool,
    pub expired: bool,
    pub revoked: bool,
}

fn algorithm_name(code: &str, curve: &str) -> String {
    if !curve.is_empty() {
        return curve.to_string();
    }
    match code {
        "1" | "2" | "3" => "rsa",
        "16" | "20" => "elgamal",
        "17" => "dsa",
        "18" => "ecdh",
        "19" => "ecdsa",
        "22" => "eddsa",
        other => other,
    }
    .to_string()
}

/// gpg's `--with-colons` escapes `:` and other bytes as `\xNN`.
fn unescape_colons(field: &str) -> String {
    let mut out = Vec::new();
    let bytes = field.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 3 < bytes.len() && bytes[i + 1] == b'x' {
            if let Ok(b) = u8::from_str_radix(&field[i + 2..i + 4], 16) {
                out.push(b);
                i += 4;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Secret keys from `gpg --list-secret-keys --with-colons` (`sec` records) or
/// `gpgsm --list-secret-keys --with-colons` (`crs` records).
pub fn parse_colons(text: &str) -> Vec<GpgKey> {
    let mut keys: Vec<GpgKey> = Vec::new();
    // Set while the records after a primary key (fpr, uid) belong to it, not to a subkey.
    let mut in_primary = false;
    for line in text.lines() {
        let f: Vec<&str> = line.split(':').collect();
        let field = |i: usize| f.get(i).copied().unwrap_or("");
        match field(0) {
            "sec" | "crs" => {
                let validity = field(1);
                let caps = field(11);
                keys.push(GpgKey {
                    fingerprint: String::new(),
                    key_id: field(4).to_string(),
                    uids: Vec::new(),
                    algorithm: algorithm_name(field(3), field(16)),
                    created: field(5).parse().ok().filter(|t| *t > 0),
                    expires: field(6).parse().ok().filter(|t| *t > 0),
                    // Upper case: usable for signing by the key as a whole (subkeys included).
                    can_sign: caps.contains('S') || (field(0) == "crs" && caps.contains('s')),
                    expired: validity == "e",
                    revoked: validity == "r",
                });
                in_primary = true;
            }
            "ssb" | "sub" | "pub" | "crt" => in_primary = false,
            "fpr" if in_primary => {
                if let Some(k) = keys.last_mut().filter(|k| k.fingerprint.is_empty()) {
                    k.fingerprint = field(9).to_string();
                    if k.key_id.is_empty() {
                        k.key_id = k.fingerprint.chars().rev().take(16).collect::<Vec<_>>().into_iter().rev().collect();
                    }
                }
            }
            "uid" if in_primary => {
                if let Some(k) = keys.last_mut() {
                    let uid = unescape_colons(field(9));
                    if !uid.is_empty() && field(1) != "r" {
                        k.uids.push(uid);
                    }
                }
            }
            _ => {}
        }
    }
    keys.retain(|k| !k.fingerprint.is_empty());
    keys
}

/// Secret keys of `program` (gpg or gpgsm).
pub fn list_secret_keys(program: &str) -> Result<Vec<GpgKey>, String> {
    let mut cmd = program_command(program);
    cmd.args(["--batch", "--list-secret-keys", "--with-colons", "--fixed-list-mode"]);
    let out = run_program(program, cmd, None, LIST_TIMEOUT).map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!("{} could not list the keys: {}", program, stderr_detail(&out.stderr)));
    }
    Ok(parse_colons(&out_text(&out.stdout)))
}

fn valid_fingerprint(id: &str) -> bool {
    (8..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// ASCII-armored public key of `fingerprint`.
pub fn export_gpg_public_key(program: &str, fingerprint: &str) -> Result<String, String> {
    if !valid_fingerprint(fingerprint) {
        return Err(format!("'{}' is not a key fingerprint", fingerprint));
    }
    let mut cmd = program_command(program);
    cmd.args(["--batch", "--armor", "--export", fingerprint]);
    let out = run_program(program, cmd, None, LIST_TIMEOUT).map_err(|e| e.to_string())?;
    let text = out_text(&out.stdout);
    if !out.status.success() || !text.contains("BEGIN PGP PUBLIC KEY BLOCK") {
        return Err(format!("No public key found for {}", fingerprint));
    }
    Ok(text)
}

/// How the passphrase of a new GPG key is chosen.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum PassphraseMode {
    /// Typed in Gitsu, handed to gpg on stdin (`--pinentry-mode loopback`).
    Typed,
    /// gpg-agent asks with its own dialog (pinentry).
    Pinentry,
    /// No passphrase.
    None,
}

/// `never`, `0`, a number with an optional d/w/m/y unit, or an ISO date.
pub fn valid_expiry(expiry: &str) -> bool {
    let e = expiry.trim();
    if e == "never" {
        return true;
    }
    let digits_then_unit = {
        let (num, unit) = e.split_at(e.find(|c: char| !c.is_ascii_digit()).unwrap_or(e.len()));
        !num.is_empty() && num.len() <= 4 && ["", "d", "w", "m", "y"].contains(&unit)
    };
    let date = e.len() == 10
        && e.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() });
    digits_then_unit || date
}

/// `Name <email>` for a new key, refusing what could break the user id or the command line.
pub fn user_id(name: &str, email: &str) -> Result<String, String> {
    let (name, email) = (name.trim(), email.trim());
    if name.is_empty() || name.chars().count() > 200 || name.starts_with('-') || name.contains(['<', '>']) || name.chars().any(char::is_control) {
        return Err("Enter a name (no '<', '>' or line breaks)".into());
    }
    let email_ok = email.len() <= 254
        && email.split_once('@').is_some_and(|(a, b)| !a.is_empty() && !b.is_empty())
        && !email.contains(|c: char| c.is_whitespace() || c == '<' || c == '>' || c.is_control());
    if !email_ok {
        return Err(format!("'{}' is not an e-mail address", email));
    }
    Ok(format!("{} <{}>", name, email))
}

/// Arguments of `gpg --quick-gen-key` for an ed25519 signing key.
pub fn gpg_generate_args(uid: &str, expiry: &str, mode: PassphraseMode) -> Vec<String> {
    let mut args: Vec<String> = vec!["--batch".into(), "--status-fd=1".into()];
    match mode {
        PassphraseMode::Typed => args.extend(["--pinentry-mode=loopback".into(), "--passphrase-fd=0".into()]),
        PassphraseMode::None => args.extend(["--pinentry-mode=loopback".into(), "--passphrase=".into()]),
        PassphraseMode::Pinentry => {}
    }
    args.extend(["--quick-gen-key".into(), uid.into(), "ed25519".into(), "sign".into(), expiry.trim().into()]);
    args
}

/// The new key's fingerprint from gpg's status output (`KEY_CREATED P <fpr>`).
pub fn created_fingerprint(status: &str) -> Option<String> {
    status.lines().find_map(|l| {
        let mut parts = l.strip_prefix("[GNUPG:] KEY_CREATED ")?.split_whitespace();
        let _kind = parts.next()?;
        parts.next().map(str::to_string)
    })
}

/// Generates an ed25519 OpenPGP signing key and returns its fingerprint.
pub fn generate_gpg_key(program: &str, name: &str, email: &str, expiry: &str, mode: PassphraseMode, passphrase: Option<Zeroizing<String>>) -> Result<String, String> {
    let uid = user_id(name, email)?;
    if !valid_expiry(expiry) {
        return Err("Expiry must be 'never', a duration such as 2y, 6m or 90d, or a date (YYYY-MM-DD)".into());
    }
    let stdin = match mode {
        PassphraseMode::Typed => {
            let p = passphrase.filter(|p| !p.is_empty()).ok_or("Enter a passphrase, or choose another option")?;
            if p.contains(['\n', '\r']) {
                return Err("The passphrase cannot contain line breaks".into());
            }
            let mut line = Zeroizing::new(p.to_string());
            line.push('\n');
            Some(line.as_bytes().to_vec())
        }
        _ => None,
    };
    let mut cmd = program_command(program);
    cmd.args(gpg_generate_args(&uid, expiry, mode));
    let out = run_program(program, cmd, stdin, GENERATE_TIMEOUT).map_err(|e| e.to_string())?;
    let status = out_text(&out.stdout);
    match created_fingerprint(&status) {
        Some(fpr) if out.status.success() => Ok(fpr),
        _ => Err(format!("Key generation failed: {}", stderr_detail(&out.stderr))),
    }
}

// ── SSH keys ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SshPublicKey {
    pub key_type: String,
    pub comment: String,
    /// `SHA256:…`, as `ssh-keygen -l` prints it.
    pub fingerprint: String,
    /// The whole public key line.
    pub public_key: String,
    /// The `.pub` file (None for agent identities).
    pub path: Option<String>,
    /// Whether the matching private key file exists next to it.
    pub has_private_key: bool,
}

/// Parses an OpenSSH public key line (`type base64 [comment]`).
pub fn parse_public_key(line: &str) -> Option<SshPublicKey> {
    let mut parts = line.trim().splitn(3, char::is_whitespace);
    let key_type = parts.next()?;
    let blob = parts.next()?;
    if !(key_type.starts_with("ssh-") || key_type.starts_with("ecdsa-") || key_type.starts_with("sk-")) {
        return None;
    }
    let raw = STANDARD.decode(blob).ok()?;
    Some(SshPublicKey {
        key_type: key_type.to_string(),
        comment: parts.next().unwrap_or("").trim().to_string(),
        fingerprint: super::known_hosts::fingerprint(&raw),
        public_key: line.trim().to_string(),
        path: None,
        has_private_key: false,
    })
}

pub fn ssh_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".ssh"))
}

/// Public keys in `dir` (`*.pub` files that hold an OpenSSH public key).
pub fn list_public_key_files(dir: &Path) -> Vec<SshPublicKey> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut keys: Vec<SshPublicKey> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "pub") && p.is_file())
        .filter_map(|p| {
            let text = std::fs::read_to_string(&p).ok()?;
            let mut key = parse_public_key(text.lines().next()?)?;
            key.has_private_key = p.with_extension("").is_file();
            key.path = Some(p.to_string_lossy().into_owned());
            Some(key)
        })
        .collect();
    keys.sort_by(|a, b| a.path.cmp(&b.path));
    keys
}

/// Identities of the running SSH agent (`ssh-add -L`); an empty list when it has none.
pub fn list_agent_keys() -> Result<Vec<SshPublicKey>, String> {
    let program = super::signing::resolve_program(None, "ssh-add");
    let mut cmd = program_command(&program);
    cmd.arg("-L");
    let out = run_program(&program, cmd, None, LIST_TIMEOUT).map_err(|e| e.to_string())?;
    let text = out_text(&out.stdout);
    match out.status.code() {
        Some(0) => Ok(text.lines().filter_map(parse_public_key).collect()),
        // 1: the agent has no identities.
        Some(1) => Ok(Vec::new()),
        _ => Err(format!("No SSH agent is running ({})", stderr_detail(&out.stderr))),
    }
}

/// Reads a public key file (`.pub` only: private keys are never read).
pub fn read_public_key_file(path: &str) -> Result<String, String> {
    let p = expand_home(path);
    if p.extension().map_or(true, |x| x != "pub") {
        return Err("Only public key files (.pub) can be read".into());
    }
    let text = std::fs::read_to_string(&p).map_err(|e| format!("Cannot read {}: {}", p.display(), e))?;
    let line = text.lines().next().unwrap_or("").trim().to_string();
    parse_public_key(&line).ok_or_else(|| format!("{} is not an OpenSSH public key", p.display()))?;
    Ok(line)
}

/// `~/.ssh/id_ed25519`, or the first `id_ed25519_gitsu[_N]` not taken.
pub fn suggested_ssh_key_path(dir: &Path) -> PathBuf {
    let taken = |p: &Path| p.exists() || p.with_extension("pub").exists();
    let first = dir.join("id_ed25519");
    if !taken(&first) {
        return first;
    }
    (1..1000)
        .map(|n| dir.join(if n == 1 { "id_ed25519_gitsu".to_string() } else { format!("id_ed25519_gitsu_{}", n) }))
        .find(|p| !taken(p))
        .unwrap_or_else(|| dir.join(format!("id_ed25519_{}", uuid::Uuid::new_v4())))
}

#[derive(Debug, Clone, Serialize)]
pub struct GeneratedSshKey {
    pub private_path: String,
    pub public_path: String,
    pub public_key: String,
}

/// Where a new key may be written: absolute (after `~` expansion), neither the key nor its
/// `.pub` existing — an existing key is never overwritten.
pub fn new_key_path(path: &str) -> Result<PathBuf, String> {
    let p = expand_home(path.trim());
    if path.trim().is_empty() || !p.is_absolute() {
        return Err("Enter an absolute path for the new key, such as ~/.ssh/id_ed25519".into());
    }
    if p.file_name().is_none() || p.extension().is_some_and(|x| x == "pub") {
        return Err("Enter the path of the private key (the public key gets .pub)".into());
    }
    let public = PathBuf::from(format!("{}.pub", p.display()));
    for existing in [&p, &public] {
        if existing.exists() {
            return Err(format!("{} already exists: choose another file name (existing keys are never overwritten)", existing.display()));
        }
    }
    Ok(p)
}

/// An ed25519 key like `ssh-keygen -t ed25519 -C <comment>`, generated in process: ssh-keygen
/// only takes a new passphrase from a terminal or its command line (`-N`), where any process
/// of the machine can read it. The private key is written in OpenSSH format (bcrypt-pbkdf +
/// AES-256-CTR when a passphrase is given, as ssh-keygen does), never over an existing file.
pub fn generate_ssh_key(path: &str, comment: &str, passphrase: Option<Zeroizing<String>>) -> Result<GeneratedSshKey, String> {
    use ssh_key::rand_core::OsRng;
    let private = new_key_path(path)?;
    if comment.chars().any(char::is_control) || comment.len() > 200 {
        return Err("The comment cannot contain line breaks".into());
    }
    let mut key = ssh_key::PrivateKey::random(&mut OsRng, ssh_key::Algorithm::Ed25519).map_err(|e| format!("Cannot generate the key: {}", e))?;
    key.set_comment(comment.trim());
    let public_key = key.public_key().to_openssh().map_err(|e| e.to_string())?;
    let passphrase = passphrase.filter(|p| !p.is_empty());
    let stored = match &passphrase {
        Some(p) => key.encrypt(&mut OsRng, p.as_bytes()).map_err(|e| format!("Cannot encrypt the key: {}", e))?,
        None => key,
    };
    let pem = stored.to_openssh(ssh_key::LineEnding::LF).map_err(|e| e.to_string())?;

    if let Some(dir) = private.parent().filter(|d| !d.exists()) {
        std::fs::create_dir_all(dir).map_err(|e| format!("Cannot create {}: {}", dir.display(), e))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        }
    }
    let public_path = format!("{}.pub", private.display());
    write_new_file(&private, pem.as_bytes(), true)?;
    if let Err(e) = write_new_file(Path::new(&public_path), format!("{}\n", public_key).as_bytes(), false) {
        let _ = std::fs::remove_file(&private);
        return Err(e);
    }
    Ok(GeneratedSshKey { private_path: private.to_string_lossy().into_owned(), public_key, public_path })
}

/// Writes `contents` to a temporary file next to `path`, then renames it: a failed write
/// leaves nothing behind that would block the next attempt. `secret`: readable by the owner
/// only (mode 0600; on Windows a protected DACL granting the current user alone, applied
/// before anything is written), as OpenSSH requires for a private key.
fn write_new_file(path: &Path, contents: &[u8], secret: bool) -> Result<(), String> {
    use std::io::Write;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let temp = path.with_file_name(format!(".{}.{}.tmp", name, uuid::Uuid::new_v4().simple()));
    let fail = |e: String| {
        let _ = std::fs::remove_file(&temp);
        format!("Cannot write {}: {}", path.display(), e)
    };
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(if secret { 0o600 } else { 0o644 });
    }
    let mut file = opts.open(&temp).map_err(|e| format!("Cannot write {}: {}", path.display(), e))?;
    #[cfg(windows)]
    if secret {
        owner_only::restrict_to_current_user(&temp).map_err(fail)?;
    }
    let _ = secret;
    file.write_all(contents).and_then(|_| file.sync_all()).map_err(|e| fail(e.to_string()))?;
    drop(file);
    // A hard link never replaces an existing file (a rename would): a key created meanwhile
    // stays intact. File systems without hard links fall back to a checked rename.
    match std::fs::hard_link(&temp, path) {
        Ok(()) => {
            let _ = std::fs::remove_file(&temp);
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists || path.exists() => Err(fail("the file already exists".into())),
        Err(_) => std::fs::rename(&temp, path).map_err(|e| fail(e.to_string())),
    }
}

#[cfg(windows)]
pub(crate) mod owner_only {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, HANDLE};
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, SetFileSecurityW, TokenUser, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION,
        PSECURITY_DESCRIPTOR, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    fn last_error(what: &str) -> String {
        format!("{} failed: {}", what, std::io::Error::last_os_error())
    }

    fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
        s.encode_wide().chain(Some(0)).collect()
    }

    /// `S-1-5-21-…` of the user running Gitsu.
    pub(crate) fn current_user_sid() -> Result<String, String> {
        // SAFETY: plain Win32 calls on buffers sized by the API; the token handle and the
        // string allocated by ConvertSidToStringSidW are released before returning.
        unsafe {
            let mut token: HANDLE = null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return Err(last_error("OpenProcessToken"));
            }
            let mut len = 0u32;
            GetTokenInformation(token, TokenUser, null_mut(), 0, &mut len);
            // u64 storage keeps TOKEN_USER (pointers) aligned.
            let mut buf = vec![0u64; (len as usize).div_ceil(8).max(1)];
            let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), len, &mut len);
            CloseHandle(token);
            if ok == 0 {
                return Err(last_error("GetTokenInformation"));
            }
            let user = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut text: *mut u16 = null_mut();
            if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 {
                return Err(last_error("ConvertSidToStringSidW"));
            }
            let n = (0..).take_while(|&i| *text.add(i) != 0).count();
            let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, n));
            LocalFree(text.cast());
            Ok(sid)
        }
    }

    /// Replaces the file's DACL with a protected one (no inherited entries) granting full
    /// control to the current user only.
    pub(crate) fn restrict_to_current_user(path: &Path) -> Result<(), String> {
        let sddl = format!("D:P(A;;FA;;;{})", current_user_sid()?);
        // SAFETY: the descriptor comes from the API and is freed with LocalFree; the strings
        // are NUL-terminated and outlive the calls.
        unsafe {
            let mut sd: PSECURITY_DESCRIPTOR = null_mut();
            let sddl_w = wide(std::ffi::OsStr::new(&sddl));
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl_w.as_ptr(), SDDL_REVISION_1, &mut sd, null_mut()) == 0 {
                return Err(last_error("ConvertStringSecurityDescriptorToSecurityDescriptorW"));
            }
            let path_w = wide(path.as_os_str());
            let ok = SetFileSecurityW(path_w.as_ptr(), DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, sd);
            LocalFree(sd.cast());
            if ok == 0 {
                return Err(last_error("SetFileSecurityW"));
            }
        }
        Ok(())
    }

    /// The file's DACL in SDDL form (tests).
    #[cfg(test)]
    pub(crate) fn dacl_sddl(path: &Path) -> String {
        use windows_sys::Win32::Security::Authorization::ConvertSecurityDescriptorToStringSecurityDescriptorW;
        use windows_sys::Win32::Security::GetFileSecurityW;
        unsafe {
            let path_w = wide(path.as_os_str());
            let mut len = 0u32;
            GetFileSecurityW(path_w.as_ptr(), DACL_SECURITY_INFORMATION, null_mut(), 0, &mut len);
            let mut buf = vec![0u64; (len as usize).div_ceil(8).max(1)];
            assert!(GetFileSecurityW(path_w.as_ptr(), DACL_SECURITY_INFORMATION, buf.as_mut_ptr().cast(), len, &mut len) != 0);
            let mut text: *mut u16 = null_mut();
            assert!(ConvertSecurityDescriptorToStringSecurityDescriptorW(buf.as_mut_ptr().cast(), SDDL_REVISION_1, DACL_SECURITY_INFORMATION, &mut text, null_mut()) != 0);
            let n = (0..).take_while(|&i| *text.add(i) != 0).count();
            let s = String::from_utf16_lossy(std::slice::from_raw_parts(text, n));
            LocalFree(text.cast());
            s
        }
    }
}

// ── Signing test ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct SigningTest {
    pub ok: bool,
    pub format: String,
    pub program: String,
    pub key: String,
    pub message: String,
}

/// Signs a short text with the signing configuration of `cfg`.
pub fn test_signing(cfg: &git2::Config, ident: &str) -> SigningTest {
    let format = SignFormat::parse(super::signing::config_value(cfg, "gpg.format").as_deref());
    let signer = match Signer::from_config(cfg, ident) {
        Ok(s) => s,
        Err(e) => {
            return SigningTest { ok: false, format: format.name().into(), program: String::new(), key: String::new(), message: e.to_string() }
        }
    };
    let result = signer.sign("Gitsu signing test\n");
    SigningTest {
        ok: result.is_ok(),
        format: signer.format.name().into(),
        program: signer.program.clone(),
        key: signer.key.clone(),
        message: match result {
            Ok(_) => format!("Signed a test message with {} using {}.", signer.key, signer.program),
            Err(e) => e.to_string(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const COLONS: &str = "sec:u:255:22:ABCDEF0123456789:1700000000:1763072000::u:::scESC:::+::ed25519:::0:
fpr:::::::::0123456789ABCDEF0123456789ABCDEF01234567:
grp:::::::::AAAA:
uid:u::::1700000000::HASH::Jane Doe <jane@example.com>::::::::::0:
uid:r::::1700000000::HASH::Old Name <old@example.com>::::::::::0:
uid:u::::1700000000::HASH::Jane\\x3a Work <jane@work.example>::::::::::0:
ssb:u:255:18:1111222233334444:1700000000::::::e:::+:::cv25519::
fpr:::::::::FFFF1111222233334444FFFF1111222233334444:
sec:e:3072:1:9999888877776666:1500000000:1600000000::u:::scESC:::+::::::23::0:
fpr:::::::::AAAABBBBCCCCDDDDEEEEFFFF9999888877776666:
uid:e::::1500000000::HASH::Expired <x@example.com>::::::::::0:
sec:u:255:22:5555666677778888:1700000000:::u:::cC:::+::ed25519:::0:
fpr:::::::::12121212121212121212121212125555666677778888:
";

    #[test]
    fn colon_listing_is_parsed() {
        let keys = parse_colons(COLONS);
        assert_eq!(keys.len(), 3);
        let k = &keys[0];
        assert_eq!(k.fingerprint, "0123456789ABCDEF0123456789ABCDEF01234567", "the subkey fingerprint is not taken");
        assert_eq!(k.key_id, "ABCDEF0123456789");
        assert_eq!(k.uids, ["Jane Doe <jane@example.com>", "Jane: Work <jane@work.example>"]);
        assert_eq!(k.algorithm, "ed25519");
        assert_eq!((k.created, k.expires), (Some(1_700_000_000), Some(1_763_072_000)));
        assert!(k.can_sign && !k.expired && !k.revoked);
        assert!(keys[1].expired && keys[1].algorithm == "rsa" && keys[1].uids == ["Expired <x@example.com>"]);
        assert!(!keys[2].can_sign, "certification-only key");
        assert!(parse_colons("garbage\n\n").is_empty());
    }

    #[test]
    fn gpgsm_certificates_are_parsed() {
        let text = "crs:u:2048:1:0011223344556677:1700000000:1800000000:01:::CN=Issuer:sc:::::::\nfpr:::::::::00112233445566778899AABBCCDDEEFF00112233:\nuid:::::::::CN=Jane Doe,O=Example::\n";
        let keys = parse_colons(text);
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0].uids, ["CN=Jane Doe,O=Example"]);
        assert!(keys[0].can_sign);
    }

    #[test]
    fn generation_arguments_and_validation() {
        assert!(["never", "0", "2y", "6m", "90d", "52w", "2027-01-31"].iter().all(|e| valid_expiry(e)));
        assert!(["", "y", "2x", "--batch", "2027-1-31", "12345y"].iter().all(|e| !valid_expiry(e)));
        assert_eq!(user_id(" Jane ", "jane@example.com").unwrap(), "Jane <jane@example.com>");
        for (n, e) in [("", "a@b.c"), ("-x", "a@b.c"), ("A <b>", "a@b.c"), ("A\nB", "a@b.c"), ("A", "nope"), ("A", "a b@c.d")] {
            assert!(user_id(n, e).is_err(), "{n:?} {e:?}");
        }
        let args = gpg_generate_args("J <j@x.io>", "2y", PassphraseMode::Typed);
        assert_eq!(args, ["--batch", "--status-fd=1", "--pinentry-mode=loopback", "--passphrase-fd=0", "--quick-gen-key", "J <j@x.io>", "ed25519", "sign", "2y"]);
        assert!(!gpg_generate_args("J <j@x.io>", "2y", PassphraseMode::Pinentry).iter().any(|a| a.contains("pinentry")));
        assert!(gpg_generate_args("J <j@x.io>", "2y", PassphraseMode::None).contains(&"--passphrase=".to_string()));
        assert_eq!(created_fingerprint("[GNUPG:] PROGRESS x\n[GNUPG:] KEY_CREATED P ABCDEF0123\n").as_deref(), Some("ABCDEF0123"));
        assert!(created_fingerprint("nothing").is_none());
    }

    #[test]
    fn public_keys_are_parsed_and_listed() {
        let dir = tempfile::tempdir().unwrap();
        let blob = STANDARD.encode(b"\0\0\0\x0bssh-ed25519\0\0\0\x20AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
        std::fs::write(dir.path().join("id_a.pub"), format!("ssh-ed25519 {} me@laptop\n", blob)).unwrap();
        std::fs::write(dir.path().join("id_a"), "PRIVATE").unwrap();
        std::fs::write(dir.path().join("other.pub"), "not a key").unwrap();
        std::fs::write(dir.path().join("config"), "Host x").unwrap();
        let keys = list_public_key_files(dir.path());
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0].comment, "me@laptop");
        assert!(keys[0].has_private_key && keys[0].fingerprint.starts_with("SHA256:"));
        assert_eq!(keys[0].public_key, format!("ssh-ed25519 {} me@laptop", blob));
        assert!(parse_public_key("ssh-rsa !!!").is_none());
        assert!(read_public_key_file(&dir.path().join("id_a").to_string_lossy()).is_err(), "private keys are never read");
        assert!(read_public_key_file(&dir.path().join("id_a.pub").to_string_lossy()).unwrap().starts_with("ssh-ed25519 "));
    }

    #[test]
    fn suggested_paths_skip_existing_keys() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(suggested_ssh_key_path(dir.path()), dir.path().join("id_ed25519"));
        std::fs::write(dir.path().join("id_ed25519.pub"), "x").unwrap();
        assert_eq!(suggested_ssh_key_path(dir.path()), dir.path().join("id_ed25519_gitsu"));
        std::fs::write(dir.path().join("id_ed25519_gitsu"), "x").unwrap();
        assert_eq!(suggested_ssh_key_path(dir.path()), dir.path().join("id_ed25519_gitsu_2"));
    }

    #[test]
    fn ssh_key_generation_encrypts_in_process_and_never_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("keys").join("id_new");
        let path_str = path.to_string_lossy().into_owned();
        let key = generate_ssh_key(&path_str, "me@example.com", Some(Zeroizing::new("correct horse".into()))).unwrap();
        assert!(key.public_key.starts_with("ssh-ed25519 ") && key.public_key.ends_with("me@example.com"));
        let pem = std::fs::read_to_string(&path).unwrap();
        let stored = ssh_key::PrivateKey::from_openssh(&pem).unwrap();
        assert!(stored.is_encrypted(), "the passphrase protects the private key");
        assert!(stored.decrypt("wrong").is_err());
        let decrypted = stored.decrypt("correct horse").unwrap();
        assert_eq!(decrypted.public_key().to_openssh().unwrap(), key.public_key);
        assert_eq!(std::fs::read_to_string(&key.public_path).unwrap().trim(), key.public_key);

        // OpenSSH reads it back with the passphrase (test-only command line).
        let program = super::super::signing::resolve_program(None, "ssh-keygen");
        if super::super::signing::tests::tool_available(&program) {
            let out = program_command(&program).args(["-y", "-P", "correct horse", "-f"]).arg(&path).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            assert!(key.public_key.starts_with(String::from_utf8_lossy(&out.stdout).trim().trim_end_matches("me@example.com").trim()));
        }

        let private_before = std::fs::read(&path).unwrap();
        let err = generate_ssh_key(&path_str, "x", None).unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert_eq!(std::fs::read(&path).unwrap(), private_before);
        // Only the .pub left behind: still refused.
        std::fs::remove_file(&path).unwrap();
        assert!(generate_ssh_key(&path_str, "x", None).unwrap_err().contains("already exists"));
        assert!(new_key_path("relative/key").is_err());
        assert!(new_key_path(&format!("{}.pub", dir.path().join("k").display())).is_err());

        let plain = dir.path().join("id_plain");
        generate_ssh_key(&plain.to_string_lossy(), "x", None).unwrap();
        assert!(!ssh_key::PrivateKey::from_openssh(std::fs::read_to_string(&plain).unwrap()).unwrap().is_encrypted());
        let leftovers: Vec<_> = std::fs::read_dir(dir.path()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).collect();
        assert!(leftovers.is_empty(), "temporary files are renamed or removed");
    }

    #[test]
    fn private_key_is_readable_by_its_owner_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("id_owner");
        let key = generate_ssh_key(&path.to_string_lossy(), "x", None).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
            let _ = &key;
        }
        #[cfg(windows)]
        {
            let sid = owner_only::current_user_sid().unwrap();
            let dacl = owner_only::dacl_sddl(&path);
            // SDDL writes the built-in Administrator account (RID 500, as on CI runners) as "LA".
            let alias_ok = sid.ends_with("-500") && dacl == "D:P(A;;FA;;;LA)";
            assert!(dacl == format!("D:P(A;;FA;;;{})", sid) || alias_ok, "protected, one entry for the owner: {dacl}");
            assert!(!owner_only::dacl_sddl(std::path::Path::new(&key.public_path)).starts_with("D:P"), "the public key keeps inherited access");
        }
    }

    #[test]
    fn failed_key_write_leaves_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("taken");
        // A folder in the way: the rename fails, the temporary file is removed.
        std::fs::create_dir(&target).unwrap();
        assert!(write_new_file(&target, b"secret", true).is_err());
        let names: Vec<String> = std::fs::read_dir(dir.path()).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, vec!["taken".to_string()]);
        let ok = dir.path().join("free");
        write_new_file(&ok, b"secret", true).unwrap();
        assert_eq!(std::fs::read(&ok).unwrap(), b"secret");
        // An existing file is never replaced.
        assert!(write_new_file(&ok, b"other", true).unwrap_err().contains("already exists"));
        assert_eq!(std::fs::read(&ok).unwrap(), b"secret");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn signing_test_reports_configuration_problems() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        std::fs::write(&path, "[gpg]\n\tformat = ssh\n").unwrap();
        let cfg = git2::Config::open(&path).unwrap();
        let result = test_signing(&cfg, "A <a@b.c>");
        assert!(!result.ok && result.format == "ssh" && result.message.contains("user.signingkey"), "{:?}", result);
        std::fs::write(&path, "[gpg]\n\tprogram = gitsu-missing-gpg-program\n").unwrap();
        let cfg = git2::Config::open(&path).unwrap();
        let result = test_signing(&cfg, "A <a@b.c>");
        assert!(!result.ok && result.message.contains("not found"), "{:?}", result);
        assert_eq!(result.key, "A <a@b.c>");
    }
}
