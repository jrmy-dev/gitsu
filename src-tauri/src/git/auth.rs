//! Credentials and server identity for libgit2 network operations.
//!
//! An `AuthSession` lives for one fetch / push / clone. Its credential callback walks the
//! automatic sources (configured SSH key, SSH agent, default key files, Git credential helper,
//! stored provider token) one per invocation, then — only when a prompter is installed for a
//! user-initiated operation — asks the user. Host keys are checked against `known_hosts` and
//! TLS certificates against the user's pins. Some answers can only be acted on once the
//! attempt failed (an unknown host key or certificate, a wrong key passphrase): `run` then
//! retries the whole operation, bounded.

use git2::cert::Cert;
use git2::{CertificateCheckStatus, Config, Cred, CredentialType, ErrorClass, ErrorCode, RemoteCallbacks, Repository};
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use zeroize::Zeroizing;

use super::held_passphrase::HeldPassphrase;
use super::prompt::{PromptAnswer, PromptKind, Prompter};
use super::{cert_pins, known_hosts};

/// Private keys tried after the configured key and the SSH agent, in order.
const SSH_KEY_FILES: [&str; 3] = ["id_ed25519", "id_ecdsa", "id_rsa"];
/// Hard stop: libgit2 calls the credential callback again after every rejection.
const MAX_ATTEMPTS: u32 = 10;
const MAX_HTTP_PROMPTS: u32 = 3;
const MAX_PASSPHRASE_TRIES: u32 = 3;
/// Whole-operation retries (trusted host key / certificate, new passphrase).
const MAX_RETRIES: u32 = 5;
pub const AUTH_CANCELLED: &str = "Authentication cancelled";

/// Automatic credential sources (Settings › SSH).
#[derive(Clone, Debug)]
pub struct AuthOptions {
    pub use_agent: bool,
    /// Tried before the agent and the default key files.
    pub private_key: Option<PathBuf>,
    pub use_helper: bool,
    /// NTLM / Kerberos with the signed-in account (`Cred::default`).
    pub use_integrated_auth: bool,
}

impl AuthOptions {
    pub fn from_settings() -> Self {
        let s = crate::settings_manager::SettingsManager::load().unwrap_or_default();
        AuthOptions {
            use_agent: s.use_ssh_agent,
            private_key: s.ssh_private_key.as_deref().map(str::trim).filter(|p| !p.is_empty()).map(expand_home),
            use_helper: s.use_credential_helper,
            use_integrated_auth: s.use_integrated_auth,
        }
    }
}

fn expand_home(path: &str) -> PathBuf {
    match path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        Some(rest) => dirs::home_dir().map(|h| h.join(rest)).unwrap_or_else(|| PathBuf::from(path)),
        None => PathBuf::from(path),
    }
}

struct KeyFile {
    private: PathBuf,
    public: Option<PathBuf>,
}

fn key_file(private: &Path) -> Option<KeyFile> {
    if !private.is_file() {
        return None;
    }
    let mut public = private.as_os_str().to_owned();
    public.push(".pub");
    let public = PathBuf::from(public);
    Some(KeyFile { private: private.to_path_buf(), public: public.is_file().then_some(public) })
}

enum SshSource {
    Key(KeyFile),
    Agent,
}

/// True when the private key needs a passphrase (OpenSSH, PKCS#8 and legacy PEM formats).
fn key_is_encrypted(path: &Path) -> bool {
    use base64::Engine;
    let Ok(text) = std::fs::read_to_string(path) else { return false };
    if text.contains("ENCRYPTED") {
        return true;
    }
    let (begin, end) = ("-----BEGIN OPENSSH PRIVATE KEY-----", "-----END OPENSSH PRIVATE KEY-----");
    let Some(body) = text.split_once(begin).and_then(|(_, rest)| rest.split_once(end)).map(|(b, _)| b) else {
        return false;
    };
    let compact: String = body.chars().filter(|c| !c.is_whitespace()).collect();
    let Ok(blob) = base64::engine::general_purpose::STANDARD.decode(compact) else { return false };
    let Some(rest) = blob.strip_prefix(b"openssh-key-v1\0") else { return false };
    let Some(len) = rest.get(..4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize) else { return false };
    rest.get(4..4 + len).is_some_and(|cipher| cipher != b"none")
}

// ── Session passphrase cache (memory only, wiped when refused or at exit) ────

fn passphrases() -> &'static Mutex<HashMap<PathBuf, HeldPassphrase>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, HeldPassphrase>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cached_passphrase(key: &Path) -> Option<Zeroizing<String>> {
    crate::util::lock(passphrases()).get(key).map(HeldPassphrase::copy)
}

/// Wipes every cached passphrase. Statics are never dropped, so exiting does not do it.
pub fn forget_passphrases() {
    crate::util::lock(passphrases()).clear();
}

// ── Session ──────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq)]
enum HttpSource {
    Helper,
    Token,
    Prompt { remember: bool },
}

/// The HTTP credential offered last, kept until the server accepts or refuses it.
struct HttpCred {
    url: String,
    username: String,
    secret: Zeroizing<String>,
    source: HttpSource,
}

/// Server identity that libgit2 refused and the user may choose to trust.
enum Trust {
    HostKey { host: String, port: u16, key_type: String, key: Vec<u8>, other_types: Vec<String> },
    Certificate { host: String, fingerprint: String, subject: Option<String>, issuer: Option<String> },
}

impl Trust {
    fn untrusted_message(&self) -> String {
        match self {
            Trust::HostKey { host, port, key_type, key, .. } => format!(
                "The SSH host key of {} is not in known_hosts ({} {}). Run the operation yourself (not auto-fetch) to review and trust it.",
                known_hosts::host_name(host, *port),
                key_type,
                known_hosts::fingerprint(key)
            ),
            Trust::Certificate { host, fingerprint, .. } => format!(
                "The TLS certificate of {} is not trusted (SHA-256 {}). Run the operation yourself (not auto-fetch) to review and trust it.",
                host, fingerprint
            ),
        }
    }
}

/// Per-attempt progress through the automatic sources.
#[derive(Default)]
struct Attempt {
    calls: u32,
    username_sent: bool,
    ssh_step: usize,
    http_step: usize,
    default_tried: bool,
}

#[derive(Default)]
struct State {
    attempt: Attempt,
    http_cred: Option<HttpCred>,
    http_prompts: u32,
    http_rejected: bool,
    last_username: Option<String>,
    /// Encrypted key offered last with a passphrase.
    passphrase_key: Option<PathBuf>,
    passphrase_failures: u32,
    passphrase_rejected: Option<PathBuf>,
    trust: Option<Trust>,
    /// Message replacing libgit2's generic one when a host key was refused here.
    trust_failure: Option<String>,
    retries: u32,
    cancelled: bool,
}

/// (url, username) -> stored provider token with its username.
type TokenLookup = fn(&str, Option<&str>) -> Option<(String, String)>;

pub struct AuthSession {
    /// Remote URL as configured (its port is needed for host keys).
    url: String,
    /// Where `git credential approve/reject` runs, so repository config applies.
    cwd: Option<PathBuf>,
    config: Option<Config>,
    options: AuthOptions,
    prompter: Option<Arc<dyn Prompter>>,
    cancel_key: Option<String>,
    /// Every known_hosts file to check; trusted keys are added to the first.
    known_hosts: Vec<PathBuf>,
    pins: Option<PathBuf>,
    default_keys: Vec<PathBuf>,
    token: TokenLookup,
    state: RefCell<State>,
}

fn cancelled_error() -> git2::Error {
    git2::Error::from_str(AUTH_CANCELLED)
}

fn is_http(url: &str) -> bool {
    let lower = url.trim_start().to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://")
}

fn ssh_port(url: &str) -> u16 {
    if !url.contains("://") {
        return 22;
    }
    url::Url::parse(url).ok().and_then(|u| u.port()).unwrap_or(22)
}

fn url_host(url: &str) -> String {
    url::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_else(|| crate::util::redact_url_credentials(url))
}

fn url_username(url: &str) -> Option<String> {
    url::Url::parse(url).ok().map(|u| u.username().to_string()).filter(|u| !u.is_empty())
}

/// The connection was refused because of the server's certificate / host key. Only libgit2's
/// certificate error code counts: a TLS failure for another reason (client certificate
/// required, protocol error) must not be presented as an untrusted certificate.
fn is_trust_error(e: &git2::Error) -> bool {
    e.code() == ErrorCode::Certificate
}

fn https_port(url: &str) -> u16 {
    url::Url::parse(url).ok().and_then(|u| u.port_or_known_default()).unwrap_or(443)
}

/// libssh2 could not load the private key: wrong passphrase (or unreadable key).
fn is_key_file_error(e: &git2::Error) -> bool {
    let msg = e.message().to_ascii_lowercase();
    e.class() == ErrorClass::Ssh && (msg.contains("passphrase") || msg.contains("private key"))
}

/// Input for `git credential approve/reject`; `None` when a field could inject attributes.
fn credential_input(url: &str, username: &str, secret: &str) -> Option<Zeroizing<String>> {
    let mut parsed = url::Url::parse(url).ok()?;
    let _ = parsed.set_username("");
    let _ = parsed.set_password(None);
    let fields = [parsed.as_str(), username, secret];
    if fields.iter().any(|f| f.contains(['\n', '\0'])) {
        return None;
    }
    Some(Zeroizing::new(format!("url={}\nusername={}\npassword={}\n\n", parsed, username, secret)))
}

impl AuthSession {
    /// Session for a network operation on `url`, prompting only when the current thread has a
    /// prompter (`prompt::with_prompter`).
    pub fn new(url: &str, repo: Option<&Repository>) -> Self {
        AuthSession {
            url: url.to_string(),
            cwd: repo.map(|r| r.workdir().unwrap_or(r.path()).to_path_buf()),
            config: repo.and_then(|r| r.config().ok()).or_else(|| Config::open_default().ok()),
            options: AuthOptions::from_settings(),
            prompter: super::prompt::current(),
            cancel_key: repo.map(super::network::cancel_key),
            known_hosts: known_hosts::default_paths(),
            pins: cert_pins::default_path(),
            default_keys: dirs::home_dir()
                .map(|h| SSH_KEY_FILES.iter().map(|n| h.join(".ssh").join(n)).collect())
                .unwrap_or_default(),
            token: provider_token,
            state: RefCell::default(),
        }
    }

    /// Ties the session to a cancellation key (a clone has no repository yet): a waiting prompt
    /// ends when the operation is cancelled.
    pub fn with_cancel_key(mut self, key: String) -> Self {
        self.cancel_key = Some(key);
        self
    }

    /// Credential and certificate callbacks bound to this session.
    pub fn callbacks(&self) -> RemoteCallbacks<'_> {
        let mut cb = RemoteCallbacks::new();
        cb.credentials(move |url, username, allowed| self.credentials(url, username, allowed));
        cb.certificate_check(move |cert, host| self.check_certificate(cert, host));
        cb
    }

    /// Runs `op` (one attempt of the network operation, using `callbacks()`), retrying after the
    /// user trusted a host key or certificate or typed another passphrase.
    pub fn run<T>(&self, mut op: impl FnMut() -> Result<T, git2::Error>) -> Result<T, git2::Error> {
        loop {
            self.begin_attempt();
            match op() {
                Ok(value) => {
                    self.succeeded();
                    return Ok(value);
                }
                Err(e) => {
                    if !self.should_retry(&e) {
                        return Err(self.final_error(e));
                    }
                }
            }
        }
    }

    fn operation_cancelled(&self) -> bool {
        self.cancel_key.as_deref().is_some_and(super::network::is_cancelled)
    }

    fn ask(&self, kind: PromptKind) -> Option<PromptAnswer> {
        self.prompter.as_ref()?.ask(kind, &|| self.operation_cancelled())
    }

    fn cancel(&self) -> git2::Error {
        self.state.borrow_mut().cancelled = true;
        cancelled_error()
    }

    fn begin_attempt(&self) {
        let mut st = self.state.borrow_mut();
        st.attempt = Attempt::default();
        st.http_cred = None;
        st.passphrase_key = None;
        st.trust = None;
    }

    fn succeeded(&self) {
        let cred = self.state.borrow_mut().http_cred.take();
        if let Some(cred) = cred {
            if cred.source == (HttpSource::Prompt { remember: true }) {
                self.helper_command("approve", &cred);
            }
        }
    }

    fn should_retry(&self, e: &git2::Error) -> bool {
        let mut st = self.state.borrow_mut();
        if st.cancelled || st.retries >= MAX_RETRIES {
            return false;
        }
        if st.trust.is_some() && is_trust_error(e) {
            if self.prompter.is_none() {
                return false;
            }
            let Some(trust) = st.trust.take() else { return false };
            st.retries += 1;
            drop(st);
            return self.trust(trust);
        }
        if let Some(key) = st.passphrase_key.take() {
            if is_key_file_error(e) {
                crate::util::lock(passphrases()).remove(&key);
                st.passphrase_failures += 1;
                if self.prompter.is_some() && st.passphrase_failures < MAX_PASSPHRASE_TRIES {
                    st.retries += 1;
                    st.passphrase_rejected = Some(key);
                    return true;
                }
            }
        }
        false
    }

    fn final_error(&self, e: git2::Error) -> git2::Error {
        let st = self.state.borrow();
        if st.cancelled {
            return cancelled_error();
        }
        if let Some(msg) = &st.trust_failure {
            return git2::Error::new(ErrorCode::Certificate, ErrorClass::Ssh, msg);
        }
        match &st.trust {
            Some(trust) if is_trust_error(&e) => git2::Error::new(ErrorCode::Certificate, e.class(), trust.untrusted_message()),
            _ => e,
        }
    }

    /// Asks whether to trust a refused host key / certificate and records the decision.
    fn trust(&self, trust: Trust) -> bool {
        let (kind, persist): (PromptKind, Box<dyn Fn() -> Result<(), String>>) = match trust {
            Trust::HostKey { host, port, key_type, key, other_types } => {
                let line = known_hosts::format_line(&host, port, &key_type, &key);
                let path = self.known_hosts.first().cloned();
                (
                    PromptKind::UnknownHostKey { host: host.clone(), port, key_type, fingerprint: known_hosts::fingerprint(&key), other_key_types: other_types },
                    Box::new(move || {
                        let path = path.as_deref().ok_or("No home directory for ~/.ssh/known_hosts")?;
                        known_hosts::append(path, &line).map_err(|e| format!("Could not add {} to {}: {}", host, path.display(), e))
                    }),
                )
            }
            Trust::Certificate { host, fingerprint, subject, issuer } => {
                let path = self.pins.clone();
                let (h, fp) = (cert_pins::pin_host(&host, https_port(&self.url)), fingerprint.clone());
                (
                    PromptKind::Certificate { host, fingerprint, subject, issuer },
                    Box::new(move || cert_pins::add(path.as_deref().ok_or("No config directory")?, &h, &fp)),
                )
            }
        };
        if self.ask(kind).is_none() {
            self.cancel();
            return false;
        }
        match persist() {
            Ok(()) => true,
            Err(msg) => {
                self.state.borrow_mut().trust_failure = Some(msg);
                false
            }
        }
    }

    // ── Credentials ──────────────────────────────────────────────────────────

    fn credentials(&self, url: &str, username: Option<&str>, allowed: CredentialType) -> Result<Cred, git2::Error> {
        {
            let mut st = self.state.borrow_mut();
            if st.cancelled {
                return Err(cancelled_error());
            }
            st.attempt.calls += 1;
            if st.attempt.calls > MAX_ATTEMPTS {
                return Err(auth_failed(url));
            }
            st.passphrase_key = None;
            // Asked again: the server refused the credential offered last.
            if let Some(refused) = st.http_cred.take() {
                st.http_rejected = true;
                if refused.source == HttpSource::Helper {
                    self.helper_command("reject", &refused);
                }
            }
            // SSH URLs without "user@": libgit2 first asks for the username alone.
            if allowed.contains(CredentialType::USERNAME) && !st.attempt.username_sent {
                st.attempt.username_sent = true;
                return Cred::username(username.unwrap_or("git"));
            }
        }

        if allowed.contains(CredentialType::SSH_KEY) {
            if let Some(cred) = self.next_ssh(username.unwrap_or("git"))? {
                return Ok(cred);
            }
        }
        if allowed.contains(CredentialType::USER_PASS_PLAINTEXT) {
            if let Some(cred) = self.next_userpass(url, username)? {
                return Ok(cred);
            }
        }
        {
            let mut st = self.state.borrow_mut();
            // Integrated authentication sends the signed-in account's credentials to whichever
            // server asks for them: only when the user turned it on.
            if allowed.contains(CredentialType::DEFAULT) && self.options.use_integrated_auth && !st.attempt.default_tried {
                st.attempt.default_tried = true;
                return Cred::default();
            }
        }
        if is_http(url) && allowed.contains(CredentialType::USER_PASS_PLAINTEXT) {
            if let Some(cred) = self.prompt_userpass(url, username)? {
                return Ok(cred);
            }
        }
        Err(auth_failed(url))
    }

    fn ssh_sources(&self) -> Vec<SshSource> {
        let configured = self.options.private_key.as_deref();
        let mut sources: Vec<SshSource> = configured.and_then(key_file).map(SshSource::Key).into_iter().collect();
        if self.options.use_agent {
            sources.push(SshSource::Agent);
        }
        sources.extend(
            self.default_keys.iter().filter(|p| Some(p.as_path()) != configured).filter_map(|p| key_file(p)).map(SshSource::Key),
        );
        sources
    }

    fn next_ssh(&self, user: &str) -> Result<Option<Cred>, git2::Error> {
        let sources = self.ssh_sources();
        loop {
            let step = {
                let mut st = self.state.borrow_mut();
                st.attempt.ssh_step += 1;
                st.attempt.ssh_step - 1
            };
            match sources.get(step) {
                None => return Ok(None),
                Some(SshSource::Agent) => {
                    if let Ok(cred) = Cred::ssh_key_from_agent(user) {
                        return Ok(Some(cred));
                    }
                }
                Some(SshSource::Key(key)) => {
                    if let Some(cred) = self.key_cred(user, key)? {
                        return Ok(Some(cred));
                    }
                }
            }
        }
    }

    fn key_cred(&self, user: &str, key: &KeyFile) -> Result<Option<Cred>, git2::Error> {
        if !key_is_encrypted(&key.private) {
            return Ok(Cred::ssh_key(user, key.public.as_deref(), &key.private, None).ok());
        }
        let passphrase = match cached_passphrase(&key.private) {
            Some(p) => p,
            // Without a prompter the key cannot be unlocked: try the next source.
            None if self.prompter.is_none() => return Ok(None),
            None => {
                let rejected = {
                    let mut st = self.state.borrow_mut();
                    let rejected = st.passphrase_rejected.as_deref() == Some(key.private.as_path());
                    if rejected {
                        st.passphrase_rejected = None;
                    }
                    rejected
                };
                let kind = PromptKind::Passphrase { key_path: key.private.display().to_string(), rejected };
                let Some(answer) = self.ask(kind) else { return Err(self.cancel()) };
                crate::util::lock(passphrases()).insert(key.private.clone(), HeldPassphrase::new(answer.secret.clone()));
                answer.secret.clone()
            }
        };
        self.state.borrow_mut().passphrase_key = Some(key.private.clone());
        Ok(Cred::ssh_key(user, key.public.as_deref(), &key.private, Some(&passphrase)).ok())
    }

    fn helper_fill(&self, url: &str, username: Option<&str>) -> Option<(String, Zeroizing<String>)> {
        let config = self.config.as_ref()?;
        let (user, secret) = git2::CredentialHelper::new(url).config(config).username(username).execute()?;
        Some((user, Zeroizing::new(secret)))
    }

    fn next_userpass(&self, url: &str, username: Option<&str>) -> Result<Option<Cred>, git2::Error> {
        loop {
            let step = {
                let mut st = self.state.borrow_mut();
                st.attempt.http_step += 1;
                st.attempt.http_step - 1
            };
            let found = match step {
                0 if self.options.use_helper => self.helper_fill(url, username).map(|(u, s)| (u, s, HttpSource::Helper)),
                0 => None,
                1 => (self.token)(url, username).map(|(u, s)| (u, Zeroizing::new(s), HttpSource::Token)),
                _ => return Ok(None),
            };
            if let Some((user, secret, source)) = found {
                let cred = Cred::userpass_plaintext(&user, &secret)?;
                self.state.borrow_mut().http_cred = Some(HttpCred { url: url.to_string(), username: user, secret, source });
                return Ok(Some(cred));
            }
        }
    }

    /// A credential helper is configured, so "Remember" can store the credential.
    fn can_remember(&self) -> bool {
        self.options.use_helper
            && self.config.as_ref().is_some_and(|cfg| {
                cfg.entries(Some("credential.*helper"))
                    .map(|mut entries| {
                        let mut found = false;
                        while let Some(Ok(entry)) = entries.next() {
                            found |= entry.value().is_some_and(|v| !v.trim().is_empty());
                        }
                        found
                    })
                    .unwrap_or(false)
            })
    }

    fn prompt_userpass(&self, url: &str, username: Option<&str>) -> Result<Option<Cred>, git2::Error> {
        if self.prompter.is_none() {
            return Ok(None);
        }
        let (prefill, rejected) = {
            let mut st = self.state.borrow_mut();
            if st.http_prompts >= MAX_HTTP_PROMPTS {
                return Ok(None);
            }
            st.http_prompts += 1;
            let prefill = st.last_username.clone().or_else(|| username.map(str::to_string)).or_else(|| url_username(url));
            (prefill.unwrap_or_default(), std::mem::take(&mut st.http_rejected))
        };
        let can_remember = self.can_remember();
        let kind = PromptKind::Credentials {
            host: url_host(url),
            url: crate::util::redact_url_credentials(url),
            username: prefill.clone(),
            rejected,
            can_remember,
        };
        let Some(answer) = self.ask(kind) else { return Err(self.cancel()) };
        let user = answer.username.filter(|u| !u.trim().is_empty()).map(|u| u.trim().to_string()).unwrap_or(prefill);
        let cred = Cred::userpass_plaintext(&user, &answer.secret)?;
        let mut st = self.state.borrow_mut();
        st.last_username = Some(user.clone());
        st.http_cred = Some(HttpCred {
            url: url.to_string(),
            username: user,
            secret: answer.secret.clone(),
            source: HttpSource::Prompt { remember: answer.remember && can_remember },
        });
        Ok(Some(cred))
    }

    /// `git credential approve|reject`, so the OS credential manager is updated exactly as by
    /// the Git CLI. Failures only log: the operation's own result matters more.
    fn helper_command(&self, action: &str, cred: &HttpCred) {
        if !self.options.use_helper {
            return;
        }
        let Some(input) = credential_input(&cred.url, &cred.username, &cred.secret) else { return };
        let mut cmd = crate::util::git_command();
        if let Some(dir) = &self.cwd {
            cmd.current_dir(dir);
        }
        cmd.args(["credential", action]);
        match crate::util::command_output(cmd, Some(input.as_bytes().to_vec())) {
            Ok(out) if out.status.success() => {
                if action == "approve" {
                    super::credentials::record(&cred.url, &cred.username, self.cwd.as_deref());
                }
            }
            Ok(out) => tracing::warn!(action, status = %out.status, "git credential failed"),
            Err(e) => tracing::warn!(action, error = %e, "git credential failed"),
        }
    }

    // ── Server identity ──────────────────────────────────────────────────────

    fn check_certificate(&self, cert: &Cert<'_>, host: &str) -> Result<CertificateCheckStatus, git2::Error> {
        if let Some(hostkey) = cert.as_hostkey() {
            return match raw_host_key(hostkey.hostkey(), hostkey.hostkey_type()) {
                Some((key_type, key)) => self.check_host_key(host, key_type, key),
                None => {
                    let msg = format!("Refusing to connect: the SSH host key of {} could not be read, so it cannot be verified.", host.escape_default());
                    self.state.borrow_mut().trust_failure = Some(msg.clone());
                    Err(git2::Error::new(ErrorCode::Certificate, ErrorClass::Ssh, msg))
                }
            };
        }
        match cert.as_x509() {
            Some(x509) => self.check_x509(host, x509.data()),
            None => Ok(CertificateCheckStatus::CertificatePassthrough),
        }
    }

    /// Pinned certificates are accepted and any other certificate of a pinned host refused.
    /// A host without pins is left to the system's verification, and the certificate is
    /// remembered so a refusal can be turned into a prompt.
    fn check_x509(&self, host: &str, der: &[u8]) -> Result<CertificateCheckStatus, git2::Error> {
        let fingerprint = cert_pins::fingerprint(der);
        let port = https_port(&self.url);
        let decision = match self.pins.as_deref() {
            Some(path) => cert_pins::decision(path, host, port, &fingerprint),
            None => cert_pins::PinDecision::Unpinned,
        };
        match decision {
            cert_pins::PinDecision::Pinned => Ok(CertificateCheckStatus::CertificateOk),
            cert_pins::PinDecision::Mismatch => {
                let msg = format!(
                    "The TLS certificate of {} (SHA-256 {}) is not the one you trusted for this server. This could be a man-in-the-middle attack. If the server's certificate really changed, remove its entry from {} and try again.",
                    cert_pins::pin_host(host, port),
                    fingerprint,
                    self.pins.as_deref().map(|p| p.display().to_string()).unwrap_or_default()
                );
                self.state.borrow_mut().trust_failure = Some(msg.clone());
                Err(git2::Error::new(ErrorCode::Certificate, ErrorClass::Ssl, msg))
            }
            cert_pins::PinDecision::Unpinned => {
                let (subject, issuer) = cert_pins::subject_and_issuer(der);
                self.state.borrow_mut().trust = Some(Trust::Certificate { host: host.to_string(), fingerprint, subject, issuer });
                Ok(CertificateCheckStatus::CertificatePassthrough)
            }
        }
    }

    /// Gitsu's known_hosts check decides alone: a known key is accepted, anything else is
    /// refused here (never passed through to libgit2, whose own lookup may read another file),
    /// and an unknown key can then be trusted through a prompt.
    fn check_host_key(&self, host: &str, key_type: &str, key: &[u8]) -> Result<CertificateCheckStatus, git2::Error> {
        let port = ssh_port(&self.url);
        let refuse = |msg: String| {
            self.state.borrow_mut().trust_failure = Some(msg.clone());
            Err(git2::Error::new(ErrorCode::Certificate, ErrorClass::Ssh, msg))
        };
        if !known_hosts::valid_host(host) {
            return refuse(format!("Refusing to connect: '{}' is not a valid SSH host name.", host.escape_default()));
        }
        let name = known_hosts::host_name(host, port);
        let files = match known_hosts::read_each(&self.known_hosts) {
            Ok(f) => f,
            Err(e) => return refuse(format!("Cannot verify the SSH host key of {}: {}.", name, e)),
        };
        let fingerprint = known_hosts::fingerprint(key);
        match known_hosts::check(&known_hosts::join(&files), host, port, key_type, key) {
            known_hosts::HostKeyStatus::Known => Ok(CertificateCheckStatus::CertificateOk),
            // A host known only by another key type: a server rarely drops the type its users
            // trusted, a man-in-the-middle would. Not offered as an ordinary unknown host.
            known_hosts::HostKeyStatus::Unknown { other_types } if !other_types.is_empty() => refuse(format!(
                "Host key verification failed: known_hosts has a {} key for {}, but the server offered a {} key ({}). This could be a man-in-the-middle attack. If the server really uses this key, verify its fingerprint with the server's administrator and add it to known_hosts yourself.",
                other_types.join(" / "),
                name,
                key_type,
                fingerprint
            )),
            known_hosts::HostKeyStatus::Unknown { other_types } => {
                self.state.borrow_mut().trust =
                    Some(Trust::HostKey { host: host.to_string(), port, key_type: key_type.to_string(), key: key.to_vec(), other_types });
                Err(git2::Error::new(ErrorCode::Certificate, ErrorClass::Ssh, format!("The SSH host key of {} is not in known_hosts", name)))
            }
            known_hosts::HostKeyStatus::Changed { known_fingerprint } => {
                // The host name was validated, so double quotes are enough in sh, PowerShell and cmd.
                let mut fix_command = if port == 22 { format!("ssh-keygen -R {}", name) } else { format!("ssh-keygen -R \"{}\"", name) };
                let stale_file = known_hosts::changed_entry_file(&files, host, port, key_type, key);
                let default_file = self.known_hosts.first();
                if let Some(file) = stale_file.as_ref().filter(|f| Some(*f) != default_file) {
                    fix_command.push_str(&format!(" -f \"{}\"", file.display()));
                }
                let known_hosts_path = stale_file.as_ref().or(default_file).map(|p| p.display().to_string()).unwrap_or_default();
                if let Some(prompter) = &self.prompter {
                    prompter.notify(PromptKind::ChangedHostKey {
                        host: host.to_string(),
                        port,
                        key_type: key_type.to_string(),
                        fingerprint: fingerprint.clone(),
                        known_fingerprint: known_fingerprint.clone(),
                        known_hosts_path,
                        fix_command: fix_command.clone(),
                    });
                }
                refuse(format!(
                    "Host key verification failed: the {} host key of {} has changed (known {}, received {}). This could be a man-in-the-middle attack. If the server's key really changed, remove the old entry with `{}` and try again.",
                    key_type, name, known_fingerprint, fingerprint, fix_command
                ))
            }
            known_hosts::HostKeyStatus::Revoked => {
                refuse(format!("Host key verification failed: the {} host key of {} is marked as revoked in known_hosts.", key_type, name))
            }
        }
    }
}

/// The host key's type name and blob, or None when libssh2 could not tell them: such a key
/// cannot be checked against known_hosts and must not be passed through.
fn raw_host_key(key: Option<&[u8]>, key_type: Option<git2::cert::SshHostKeyType>) -> Option<(&'static str, &[u8])> {
    match (key, key_type) {
        (Some(key), Some(t)) if !key.is_empty() && !matches!(t, git2::cert::SshHostKeyType::Unknown) => Some((t.name(), key)),
        _ => None,
    }
}

// ── Credentials for Git CLI subprocesses ─────────────────────────────────────

const CLI_USER_VAR: &str = "GITSU_CREDENTIAL_USERNAME";
const CLI_SECRET_VAR: &str = "GITSU_CREDENTIAL_PASSWORD";

/// HTTPS credentials handed to one Git CLI subprocess (git-lfs transfers, the pre-push hook):
/// the CLI never sees the tokens Gitsu stores, and cannot prompt. A one-off credential helper
/// reads them from environment variables set only on that child — never on a command line,
/// in a file or in logs.
pub struct CliCredentials {
    /// `scheme://host[:port]`: the helper only answers for this server.
    origin: String,
    username: String,
    secret: Zeroizing<String>,
}

impl CliCredentials {
    pub(crate) fn new(url: &str, username: &str, secret: Zeroizing<String>) -> Option<Self> {
        let parsed = url::Url::parse(url).ok()?;
        if !matches!(parsed.scheme(), "https" | "http") || [username, secret.as_str()].iter().any(|v| v.contains(['\n', '\0'])) {
            return None;
        }
        Some(CliCredentials { origin: parsed.origin().ascii_serialization(), username: username.to_string(), secret })
    }

    /// `-c` options to pass before the git subcommand: the helpers configured for this server
    /// are reset, then the one-off helper answers `get`.
    pub fn config_args(&self) -> Vec<String> {
        let key = format!("credential.{}.helper", self.origin);
        vec![
            "-c".to_string(),
            format!("{}=", key),
            "-c".to_string(),
            format!(
                "{}=!f() {{ if [ \"$1\" = get ]; then printf 'username=%s\\npassword=%s\\n' \"${}\" \"${}\"; fi; }}; f",
                key, CLI_USER_VAR, CLI_SECRET_VAR
            ),
        ]
    }

    pub fn envs(&self) -> [(&'static str, &str); 2] {
        [(CLI_USER_VAR, self.username.as_str()), (CLI_SECRET_VAR, self.secret.as_str())]
    }
}

/// The stored provider token for `url`, under the exact-host rules of `provider_for_url`.
pub fn cli_credentials_for(url: &str) -> Option<CliCredentials> {
    let (user, token) = provider_token(url, url_username(url).as_deref())?;
    CliCredentials::new(url, &user, Zeroizing::new(token))
}

impl AuthSession {
    /// Credentials for a Git CLI subprocess talking to the same server during this operation
    /// (the pre-push hook): the HTTPS credential in use, else the stored provider token.
    pub fn cli_credentials(&self) -> Option<CliCredentials> {
        if let Some(c) = &self.state.borrow().http_cred {
            return CliCredentials::new(&c.url, &c.username, c.secret.clone());
        }
        let (user, token) = (self.token)(&self.url, url_username(&self.url).as_deref())?;
        CliCredentials::new(&self.url, &user, Zeroizing::new(token))
    }
}

fn auth_failed(url: &str) -> git2::Error {
    git2::Error::from_str(&format!(
        "Authentication failed for {}. Configure an SSH key or agent, a git credential helper, \
         or add a personal access token in Settings.",
        crate::util::redact_url_credentials(url)
    ))
}

/// Keyring service and token username for a URL on a hosted provider. Tokens are only ever
/// offered over HTTPS to the exact provider host (or a configured self-hosted origin, port
/// included): substring matches would leak them to look-alike hosts
/// (`git.attacker.io/github-tools/x.git`), and SSH / scp-style URLs never use tokens.
fn provider_for_url(url: &str) -> Option<(String, &'static str)> {
    crate::providers::hosts::token_target(url, &crate::providers::hosts::load_hosts())
}

/// Personal access token stored by the provider settings (see providers/mod.rs),
/// with the username each host expects for token authentication.
fn provider_token(url: &str, username: Option<&str>) -> Option<(String, String)> {
    let (service, default_user) = provider_for_url(url)?;
    let secret = crate::providers::get_token_for(&service).ok()??;
    Some(token_credentials(&service, &secret, username, default_user))
}

/// User name and password offered for a stored secret: Bitbucket secrets may carry an e-mail
/// (API token), which Git never sees.
fn token_credentials(service: &str, secret: &str, username: Option<&str>, default_user: &str) -> (String, String) {
    let (default_user, token) = if service == "gitsu-bitbucket" {
        (crate::providers::bitbucket_git_user(secret), crate::providers::split_bitbucket_secret(secret).1)
    } else {
        (default_user, secret)
    };
    let user = username.filter(|u| !u.is_empty()).unwrap_or(default_user);
    (user.to_string(), token.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bitbucket_git_credentials_depend_on_the_token_kind() {
        let api = crate::providers::bitbucket_secret(Some("me@example.com"), "ATATT:x");
        assert_eq!(token_credentials("gitsu-bitbucket", &api, None, "x-token-auth"), ("x-bitbucket-api-token-auth".into(), "ATATT:x".into()));
        assert_eq!(token_credentials("gitsu-bitbucket", "access", None, "x-token-auth"), ("x-token-auth".into(), "access".into()));
        assert_eq!(token_credentials("gitsu-bitbucket", &api, Some("jane"), "x-token-auth").0, "jane");
        assert_eq!(token_credentials("gitsu-github", "ghp", None, "x-access-token"), ("x-access-token".into(), "ghp".into()));
    }
    use std::collections::VecDeque;

    #[test]
    fn tokens_only_for_exact_https_provider_hosts() {
        assert_eq!(provider_for_url("https://github.com/o/r.git").map(|p| p.0), Some("gitsu-github".to_string()));
        assert_eq!(provider_for_url("https://GitHub.com/o/r").map(|p| p.0), Some("gitsu-github".to_string()));
        assert_eq!(provider_for_url("https://user@gitlab.com/o/r.git").map(|p| p.0), Some("gitsu-gitlab".to_string()));
        assert_eq!(provider_for_url("https://bitbucket.org/o/r.git").map(|p| p.0), Some("gitsu-bitbucket".to_string()));

        for url in [
            "https://git.attacker.io/github-tools/x.git",
            "https://github.com.attacker.io/o/r.git",
            "https://attacker.io/github.com/o/r.git",
            "https://notgithub.com/o/r.git",
            "https://api.github.com.evil/o/r",
            "https://gitlab.example.com/o/r.git",
            "https://github.com:8443/o/r.git",
            "http://github.com/o/r.git",
            "ssh://git@github.com/o/r.git",
            "git@github.com:o/r.git",
            "git://github.com/o/r.git",
            "file:///github.com/o/r",
            "not a url",
        ] {
            assert!(provider_for_url(url).is_none(), "{url}");
        }
    }

    #[test]
    fn auth_error_hides_credentials() {
        let msg = auth_failed("https://user:secret@github.com/o/r.git").message().to_string();
        assert!(!msg.contains("secret"), "{msg}");
        assert!(msg.contains("https://github.com/o/r.git"), "{msg}");
    }

    /// Answers from a script and records every prompt and notice.
    #[derive(Default)]
    struct FakePrompter {
        answers: Mutex<VecDeque<Option<PromptAnswer>>>,
        asked: Mutex<Vec<PromptKind>>,
        notices: Mutex<Vec<PromptKind>>,
    }

    impl FakePrompter {
        fn answering(answers: Vec<Option<PromptAnswer>>) -> Arc<Self> {
            Arc::new(FakePrompter { answers: Mutex::new(answers.into()), ..Default::default() })
        }
        fn asked(&self) -> Vec<PromptKind> {
            crate::util::lock(&self.asked).clone()
        }
    }

    impl Prompter for FakePrompter {
        fn ask(&self, kind: PromptKind, _cancelled: &dyn Fn() -> bool) -> Option<PromptAnswer> {
            crate::util::lock(&self.asked).push(kind);
            crate::util::lock(&self.answers).pop_front().flatten()
        }
        fn notify(&self, kind: PromptKind) {
            crate::util::lock(&self.notices).push(kind);
        }
    }

    fn session(url: &str, prompter: Option<Arc<FakePrompter>>, dir: &Path) -> AuthSession {
        AuthSession {
            url: url.to_string(),
            cwd: None,
            config: None,
            options: AuthOptions { use_agent: false, private_key: None, use_helper: false, use_integrated_auth: false },
            prompter: prompter.map(|p| p as Arc<dyn Prompter>),
            cancel_key: None,
            known_hosts: vec![dir.join("known_hosts")],
            pins: Some(dir.join("pins.json")),
            default_keys: Vec::new(),
            token: |_, _| None,
            state: RefCell::default(),
        }
    }

    fn answer(user: Option<&str>, secret: &str) -> Option<PromptAnswer> {
        Some(PromptAnswer::new(user, secret, false))
    }

    const HTTPS: &str = "https://git.example/team/repo.git";

    #[test]
    fn https_prompts_are_bounded_and_report_rejections() {
        let dir = tempfile::tempdir().unwrap();
        let prompter = FakePrompter::answering(vec![answer(Some("me"), "one"), answer(None, "two"), answer(None, "three"), answer(None, "four")]);
        let s = session(HTTPS, Some(prompter.clone()), dir.path());
        s.begin_attempt();
        let mut accepted = 0;
        let err = loop {
            match s.credentials(HTTPS, None, CredentialType::USER_PASS_PLAINTEXT) {
                Ok(_) => accepted += 1,
                Err(e) => break e,
            }
        };
        assert_eq!(accepted, MAX_HTTP_PROMPTS);
        assert!(err.message().starts_with("Authentication failed"), "{}", err.message());
        let asked = prompter.asked();
        assert_eq!(asked.len(), MAX_HTTP_PROMPTS as usize);
        let fields: Vec<(String, bool)> = asked
            .iter()
            .map(|k| match k {
                PromptKind::Credentials { host, username, rejected, can_remember, .. } => {
                    assert_eq!(host, "git.example");
                    assert!(!can_remember);
                    (username.clone(), *rejected)
                }
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(fields, vec![(String::new(), false), ("me".into(), true), ("me".into(), true)]);
    }

    #[test]
    fn username_prefilled_from_url_and_cancel_stops_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let prompter = FakePrompter::answering(vec![None]);
        let url = "https://alice@git.example/r.git";
        let s = session(url, Some(prompter.clone()), dir.path());
        s.begin_attempt();
        let err = s.credentials(url, None, CredentialType::USER_PASS_PLAINTEXT).err().unwrap();
        assert_eq!(err.message(), AUTH_CANCELLED);
        assert!(matches!(&prompter.asked()[0], PromptKind::Credentials { username, url, .. } if username == "alice" && !url.contains('@')));
        // Nothing else is tried, nothing retried, and the final error says so.
        assert!(s.credentials(url, None, CredentialType::USER_PASS_PLAINTEXT).is_err());
        assert_eq!(prompter.asked().len(), 1);
        assert!(!s.should_retry(&git2::Error::from_str("whatever")));
        assert_eq!(s.final_error(git2::Error::from_str("too many redirects")).message(), AUTH_CANCELLED);
    }

    #[test]
    fn integrated_auth_only_when_enabled() {
        let dir = tempfile::tempdir().unwrap();
        let s = session(HTTPS, None, dir.path());
        s.begin_attempt();
        assert!(s.credentials(HTTPS, None, CredentialType::DEFAULT).is_err());
        assert!(!s.state.borrow().attempt.default_tried);
        let mut s = session(HTTPS, None, dir.path());
        s.options.use_integrated_auth = true;
        s.begin_attempt();
        assert!(s.credentials(HTTPS, None, CredentialType::DEFAULT).is_ok());
        assert!(s.state.borrow().attempt.default_tried);
        assert!(s.credentials(HTTPS, None, CredentialType::DEFAULT).is_err());
    }

    #[test]
    fn background_operations_never_prompt() {
        let dir = tempfile::tempdir().unwrap();
        let s = session(HTTPS, None, dir.path());
        s.begin_attempt();
        let err = s.credentials(HTTPS, None, CredentialType::USER_PASS_PLAINTEXT).err().unwrap();
        assert!(err.message().starts_with("Authentication failed"));

        // AuthSession::new only prompts inside `with_prompter(Some(..))`.
        assert!(AuthSession::new(HTTPS, None).prompter.is_none());
        let fake = FakePrompter::answering(vec![]);
        super::super::prompt::with_prompter(Some(fake as Arc<dyn Prompter>), || {
            assert!(AuthSession::new(HTTPS, None).prompter.is_some());
        });
    }

    fn openssh_key(cipher: &str) -> String {
        use base64::Engine;
        let mut blob = b"openssh-key-v1\0".to_vec();
        blob.extend_from_slice(&(cipher.len() as u32).to_be_bytes());
        blob.extend_from_slice(cipher.as_bytes());
        blob.extend_from_slice(&[0u8; 40]);
        let b64 = base64::engine::general_purpose::STANDARD.encode(blob);
        format!("-----BEGIN OPENSSH PRIVATE KEY-----\n{}\n-----END OPENSSH PRIVATE KEY-----\n", b64)
    }

    #[test]
    fn detects_encrypted_keys() {
        let dir = tempfile::tempdir().unwrap();
        let write = |name: &str, content: &str| {
            let p = dir.path().join(name);
            std::fs::write(&p, content).unwrap();
            p
        };
        assert!(key_is_encrypted(&write("a", &openssh_key("aes256-ctr"))));
        assert!(!key_is_encrypted(&write("b", &openssh_key("none"))));
        assert!(key_is_encrypted(&write("c", "-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\n")));
        assert!(key_is_encrypted(&write("d", "-----BEGIN ENCRYPTED PRIVATE KEY-----\n")));
        assert!(!key_is_encrypted(&write("e", "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n")));
        assert!(!key_is_encrypted(&dir.path().join("missing")));
    }

    fn wrong_passphrase() -> git2::Error {
        git2::Error::new(
            ErrorCode::GenericError,
            ErrorClass::Ssh,
            "Unable to extract public key from private key file: Wrong passphrase or invalid/unrecognized private key file format",
        )
    }

    #[test]
    fn passphrase_is_prompted_retried_and_cached() {
        let dir = tempfile::tempdir().unwrap();
        let key = dir.path().join("id_test");
        std::fs::write(&key, openssh_key("aes256-ctr")).unwrap();
        let url = "ssh://git@git.example/r.git";
        let prompter = FakePrompter::answering(vec![answer(None, "bad1"), answer(None, "bad2"), answer(None, "bad3")]);
        let mut s = session(url, Some(prompter.clone()), dir.path());
        s.options.private_key = Some(key.clone());

        for round in 0..MAX_PASSPHRASE_TRIES {
            s.begin_attempt();
            assert!(s.credentials(url, Some("git"), CredentialType::SSH_KEY).is_ok());
            let retry = s.should_retry(&wrong_passphrase());
            assert_eq!(retry, round + 1 < MAX_PASSPHRASE_TRIES, "round {round}");
        }
        let rejected: Vec<bool> = prompter
            .asked()
            .iter()
            .map(|k| match k {
                PromptKind::Passphrase { key_path, rejected } => {
                    assert!(key_path.ends_with("id_test"));
                    *rejected
                }
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(rejected, vec![false, true, true]);
        assert!(cached_passphrase(&key).is_none(), "a refused passphrase is forgotten");

        // A passphrase that worked is reused for the rest of the session, without prompting.
        let prompter = FakePrompter::answering(vec![answer(None, "good")]);
        let mut s = session(url, Some(prompter.clone()), dir.path());
        s.options.private_key = Some(key.clone());
        assert!(s.run(|| s.credentials(url, Some("git"), CredentialType::SSH_KEY).map(|_| ())).is_ok());
        let mut again = session(url, Some(prompter.clone()), dir.path());
        again.options.private_key = Some(key.clone());
        again.begin_attempt();
        assert!(again.credentials(url, Some("git"), CredentialType::SSH_KEY).is_ok());
        assert_eq!(prompter.asked().len(), 1);
        assert!(cached_passphrase(&key).is_some());
        forget_passphrases();
        assert!(cached_passphrase(&key).is_none(), "nothing is kept at exit");

        // Non-interactive: the encrypted key is skipped, not offered without a passphrase.
        let mut quiet = session(url, None, dir.path());
        quiet.options.private_key = Some(key);
        quiet.begin_attempt();
        assert!(quiet.credentials(url, Some("git"), CredentialType::SSH_KEY).is_err());
    }

    const HOSTKEY: &[u8] = b"\0\0\0\x0bssh-ed25519\0\0\0\x20AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const OTHER_KEY: &[u8] = b"\0\0\0\x0bssh-ed25519\0\0\0\x20BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

    fn unknown_hostkey_error() -> git2::Error {
        git2::Error::new(ErrorCode::Certificate, ErrorClass::Ssh, "invalid or unknown remote ssh hostkey")
    }

    #[test]
    fn unknown_host_key_is_trusted_into_known_hosts() {
        let dir = tempfile::tempdir().unwrap();
        let url = "ssh://git@git.example:2222/r.git";
        let prompter = FakePrompter::answering(vec![answer(None, "")]);
        let s = session(url, Some(prompter.clone()), dir.path());
        s.begin_attempt();
        // Refused by Gitsu itself, never passed through to libgit2's own lookup.
        let refused = s.check_host_key("git.example", "ssh-ed25519", HOSTKEY).err().unwrap();
        assert_eq!(refused.code(), ErrorCode::Certificate);
        assert!(s.should_retry(&refused));
        assert!(matches!(
            &prompter.asked()[0],
            PromptKind::UnknownHostKey { host, port: 2222, key_type, fingerprint, .. }
                if host == "git.example" && key_type == "ssh-ed25519" && *fingerprint == known_hosts::fingerprint(HOSTKEY)
        ));
        let content = std::fs::read_to_string(dir.path().join("known_hosts")).unwrap();
        assert!(content.starts_with("[git.example]:2222 ssh-ed25519 "), "{content}");
        s.begin_attempt();
        assert!(matches!(s.check_host_key("git.example", "ssh-ed25519", HOSTKEY), Ok(CertificateCheckStatus::CertificateOk)));

        // Declined: the operation stops as cancelled and nothing is written.
        let dir = tempfile::tempdir().unwrap();
        let s = session(url, Some(FakePrompter::answering(vec![None])), dir.path());
        s.begin_attempt();
        let _ = s.check_host_key("git.example", "ssh-ed25519", HOSTKEY);
        assert!(!s.should_retry(&unknown_hostkey_error()));
        assert_eq!(s.final_error(unknown_hostkey_error()).message(), AUTH_CANCELLED);
        assert!(!dir.path().join("known_hosts").exists());

        // Background: no prompt, a clear error.
        let s = session(url, None, dir.path());
        s.begin_attempt();
        let _ = s.check_host_key("git.example", "ssh-ed25519", HOSTKEY);
        assert!(!s.should_retry(&unknown_hostkey_error()));
        assert!(s.final_error(unknown_hostkey_error()).message().contains("not in known_hosts"));
    }

    #[test]
    fn changed_host_key_is_refused_with_a_warning() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("known_hosts"), known_hosts::format_line("git.example", 22, "ssh-ed25519", HOSTKEY)).unwrap();
        let prompter = FakePrompter::answering(vec![answer(None, "")]);
        let s = session("git@git.example:r.git", Some(prompter.clone()), dir.path());
        s.begin_attempt();
        assert!(s.check_host_key("git.example", "ssh-ed25519", OTHER_KEY).is_err());
        assert!(prompter.asked().is_empty(), "no one-click override");
        let notices = crate::util::lock(&prompter.notices).clone();
        assert!(matches!(
            &notices[..],
            [PromptKind::ChangedHostKey { fix_command, known_fingerprint, fingerprint, .. }]
                if fix_command == "ssh-keygen -R git.example"
                    && *known_fingerprint == known_hosts::fingerprint(HOSTKEY)
                    && *fingerprint == known_hosts::fingerprint(OTHER_KEY)
        ));
        let generic = git2::Error::new(ErrorCode::Certificate, ErrorClass::Ssh, "invalid or unknown remote ssh hostkey");
        assert!(!s.should_retry(&generic));
        let msg = s.final_error(generic).message().to_string();
        assert!(msg.contains("has changed") && msg.contains("ssh-keygen -R git.example"), "{msg}");
    }

    #[test]
    fn unreadable_host_keys_are_not_passed_through() {
        use git2::cert::SshHostKeyType;
        assert_eq!(raw_host_key(Some(HOSTKEY), Some(SshHostKeyType::Ed255219)), Some(("ssh-ed25519", HOSTKEY)));
        assert_eq!(raw_host_key(Some(HOSTKEY), Some(SshHostKeyType::Unknown)), None);
        assert_eq!(raw_host_key(None, Some(SshHostKeyType::Rsa)), None);
        assert_eq!(raw_host_key(Some(&[]), Some(SshHostKeyType::Rsa)), None);
        assert_eq!(raw_host_key(Some(HOSTKEY), None), None);
    }

    #[test]
    fn host_key_edge_cases_are_refused_without_prompt() {
        let dir = tempfile::tempdir().unwrap();
        let prompter = FakePrompter::answering(vec![answer(None, "")]);
        let url = "git@git.example:r.git";

        // Known only for another key type: refused, no "trust" prompt.
        std::fs::write(dir.path().join("known_hosts"), known_hosts::format_line("git.example", 22, "ssh-rsa", b"rsa-key")).unwrap();
        let s = session(url, Some(prompter.clone()), dir.path());
        s.begin_attempt();
        let err = s.check_host_key("git.example", "ssh-ed25519", HOSTKEY).err().unwrap();
        assert!(!s.should_retry(&err));
        assert!(s.final_error(err).message().contains("man-in-the-middle"));

        // Injected host names never reach known_hosts.
        let s = session(url, Some(prompter.clone()), dir.path());
        s.begin_attempt();
        let err = s.check_host_key("evil,git.example", "ssh-ed25519", HOSTKEY).err().unwrap();
        assert!(!s.should_retry(&err));
        assert!(s.final_error(err).message().contains("not a valid SSH host name"));

        // An unreadable known_hosts file refuses instead of reading as empty.
        let mut s = session(url, Some(prompter.clone()), dir.path());
        s.known_hosts = vec![dir.path().to_path_buf(), dir.path().join("known_hosts")];
        s.begin_attempt();
        let err = s.check_host_key("git.example", "ssh-rsa", b"rsa-key").err().unwrap();
        assert!(!s.should_retry(&err));
        assert!(s.final_error(err).message().contains("Cannot verify"));

        // Every file counts: a mismatch in the second file is still a change.
        let other = dir.path().join("other_known_hosts");
        std::fs::write(&other, known_hosts::format_line("git.example", 22, "ssh-ed25519", OTHER_KEY)).unwrap();
        let mut s = session(url, Some(prompter.clone()), dir.path());
        s.known_hosts = vec![dir.path().join("known_hosts"), other.clone()];
        s.begin_attempt();
        let err = s.check_host_key("git.example", "ssh-ed25519", HOSTKEY).err().unwrap();
        let msg = s.final_error(err).message().to_string();
        assert!(msg.contains("has changed"), "{msg}");
        assert!(msg.contains(&format!("-f \"{}\"", other.display())), "the fix names the file with the stale entry: {msg}");
        let notices = crate::util::lock(&prompter.notices).clone();
        assert!(matches!(notices.last(), Some(PromptKind::ChangedHostKey { known_hosts_path, .. }) if *known_hosts_path == other.display().to_string()));
        assert!(prompter.asked().is_empty());

        // Key rotation: the old and the new key of the same type both listed, like OpenSSH accepts.
        std::fs::write(&other, format!("{}\n{}\n", known_hosts::format_line("git.example", 22, "ssh-ed25519", OTHER_KEY), known_hosts::format_line("git.example", 22, "ssh-ed25519", HOSTKEY))).unwrap();
        s.begin_attempt();
        assert!(matches!(s.check_host_key("git.example", "ssh-ed25519", HOSTKEY), Ok(CertificateCheckStatus::CertificateOk)));
    }

    #[test]
    fn refused_certificate_is_pinned_after_consent() {
        let dir = tempfile::tempdir().unwrap();
        let prompter = FakePrompter::answering(vec![answer(None, "")]);
        let s = session(HTTPS, Some(prompter.clone()), dir.path());
        s.begin_attempt();
        assert!(matches!(s.check_x509("git.example", b"der-one"), Ok(CertificateCheckStatus::CertificatePassthrough)));
        // A failure unrelated to the certificate does not prompt, nor does another TLS failure.
        assert!(!s.should_retry(&git2::Error::from_str("unexpected http status code: 500")));
        let client_cert = git2::Error::new(ErrorCode::GenericError, ErrorClass::Ssl, "client certificate required");
        assert!(!s.should_retry(&client_cert));
        s.begin_attempt();
        let _ = s.check_x509("git.example", b"der-one");
        let refused = git2::Error::new(ErrorCode::Certificate, ErrorClass::Http, "the SSL certificate is invalid");
        assert!(s.should_retry(&refused));
        assert!(matches!(&prompter.asked()[0], PromptKind::Certificate { host, fingerprint, .. } if host == "git.example" && *fingerprint == cert_pins::fingerprint(b"der-one")));
        let pins = dir.path().join("pins.json");
        assert_eq!(cert_pins::decision(&pins, "git.example", 443, &cert_pins::fingerprint(b"der-one")), cert_pins::PinDecision::Pinned);
        s.begin_attempt();
        assert!(matches!(s.check_x509("git.example", b"der-one"), Ok(CertificateCheckStatus::CertificateOk)));
        // Any other certificate of the pinned host is refused outright and not offered: passing
        // it through would let WinHTTP accept it after a pinned handshake.
        let err = s.check_x509("git.example", b"der-two").err().unwrap();
        assert_eq!(err.code(), ErrorCode::Certificate);
        assert!(s.state.borrow().trust.is_none());
        assert!(!s.should_retry(&err));
        assert!(s.final_error(err).message().contains("not the one you trusted"));
        assert_eq!(prompter.asked().len(), 1);
    }

    #[test]
    fn credential_helper_input_is_safe() {
        let input = credential_input("https://u:p@git.example/r.git", "me", "tok").unwrap();
        assert_eq!(input.as_str(), "url=https://git.example/r.git\nusername=me\npassword=tok\n\n");
        assert!(credential_input("https://git.example/r.git", "me\nhost=evil", "x").is_none());
        assert!(credential_input("https://git.example/r.git", "me", "a\nb").is_none());
    }

    #[test]
    fn cli_credentials_reach_git_through_the_environment_only() {
        let creds = CliCredentials::new("https://me@git.example:8443/team/r.git", "me", Zeroizing::new("s3cret".into())).unwrap();
        let args = creds.config_args();
        assert!(args.iter().all(|a| !a.contains("s3cret")), "{args:?}");
        assert!(args[1] == "credential.https://git.example:8443.helper=");

        let dir = tempfile::tempdir().unwrap();
        let mut cmd = crate::util::git_command();
        cmd.current_dir(dir.path()).args(&args).args(["credential", "fill"]);
        for (k, v) in creds.envs() {
            cmd.env(k, v);
        }
        let out = crate::util::command_output(cmd, Some(b"url=https://git.example:8443/team/r.git\n\n".to_vec())).unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(text.contains("username=me\n") && text.contains("password=s3cret\n"), "{text}");

        assert!(CliCredentials::new("ssh://git@git.example/r.git", "me", Zeroizing::new("x".into())).is_none());
        assert!(CliCredentials::new("https://git.example/r.git", "me", Zeroizing::new("a\nb".into())).is_none());
        assert!(cli_credentials_for("https://git.attacker.io/github.com/x.git").is_none());
    }

    #[test]
    fn session_hands_its_https_credential_to_the_cli() {
        let dir = tempfile::tempdir().unwrap();
        let s = session(HTTPS, Some(FakePrompter::answering(vec![answer(Some("me"), "typed")])), dir.path());
        assert!(s.cli_credentials().is_none());
        s.begin_attempt();
        s.credentials(HTTPS, None, CredentialType::USER_PASS_PLAINTEXT).unwrap();
        let creds = s.cli_credentials().unwrap();
        assert_eq!(creds.envs()[0], (CLI_USER_VAR, "me"));
        assert_eq!(creds.envs()[1].1, "typed");
    }

    #[test]
    fn ports_and_hosts_from_urls() {
        assert_eq!(ssh_port("ssh://git@host:2222/r.git"), 2222);
        assert_eq!(ssh_port("ssh://git@host/r.git"), 22);
        assert_eq!(ssh_port("git@host:team/r.git"), 22);
        assert_eq!(url_host("https://user:pw@Git.Example:8443/r"), "git.example");
    }
}
