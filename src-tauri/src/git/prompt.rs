//! Interactive prompts for network operations (credentials, key passphrases, host keys,
//! certificates). libgit2 asks from inside its callbacks on a blocking-pool thread: the
//! broker emits a `credential-request` event and blocks that thread until the UI answers
//! through `cmd_answer_credential_request`, the user cancels, the operation is cancelled or
//! the request times out.

use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

pub const REQUEST_EVENT: &str = "credential-request";
/// The request is no longer pending (operation cancelled or timed out): the UI drops its dialog.
pub const CLOSED_EVENT: &str = "credential-request-closed";
const TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// How often a waiting prompt checks the operation's cancellation flag.
const POLL: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PromptKind {
    /// HTTPS username + password or token. `url` has no credentials.
    Credentials { host: String, url: String, username: String, rejected: bool, can_remember: bool },
    Passphrase { key_path: String, rejected: bool },
    UnknownHostKey { host: String, port: u16, key_type: String, fingerprint: String, other_key_types: Vec<String> },
    /// Shown as a warning only: a changed host key is never accepted from the UI.
    ChangedHostKey {
        host: String,
        port: u16,
        key_type: String,
        fingerprint: String,
        known_fingerprint: String,
        known_hosts_path: String,
        fix_command: String,
    },
    Certificate { host: String, fingerprint: String, subject: Option<String>, issuer: Option<String> },
}

#[derive(Debug, Clone, Serialize)]
pub struct PromptRequest {
    pub id: String,
    /// True for warnings that expect no answer.
    pub notice: bool,
    #[serde(flatten)]
    pub kind: PromptKind,
}

#[derive(Deserialize)]
struct RawAnswer {
    username: Option<String>,
    secret: Option<String>,
    #[serde(default)]
    remember: bool,
}

/// The user's answer; for trust prompts any answer means "trust". The secret is wiped on drop.
#[derive(Deserialize)]
#[serde(from = "RawAnswer")]
pub struct PromptAnswer {
    pub username: Option<String>,
    pub secret: Zeroizing<String>,
    pub remember: bool,
}

impl From<RawAnswer> for PromptAnswer {
    fn from(raw: RawAnswer) -> Self {
        PromptAnswer { username: raw.username, secret: Zeroizing::new(raw.secret.unwrap_or_default()), remember: raw.remember }
    }
}

impl PromptAnswer {
    #[cfg(test)]
    pub fn new(username: Option<&str>, secret: &str, remember: bool) -> Self {
        PromptAnswer { username: username.map(str::to_string), secret: Zeroizing::new(secret.to_string()), remember }
    }
}

pub trait Prompter: Send + Sync {
    /// Blocks until answered. `None`: the user cancelled, `cancelled()` became true or the
    /// request timed out.
    fn ask(&self, kind: PromptKind, cancelled: &dyn Fn() -> bool) -> Option<PromptAnswer>;
    /// Shows a warning without waiting.
    fn notify(&self, kind: PromptKind);
}

pub type Emit = Box<dyn Fn(&str, serde_json::Value) + Send + Sync>;

pub struct Broker {
    pending: Mutex<HashMap<String, mpsc::Sender<PromptAnswer>>>,
    emit: Emit,
    timeout: Duration,
}

impl Broker {
    pub fn new(emit: Emit, timeout: Duration) -> Self {
        Broker { pending: Mutex::new(HashMap::new()), emit, timeout }
    }

    /// Delivers the UI's answer (`None` = cancel). Unknown or expired ids are ignored.
    pub fn answer(&self, id: &str, answer: Option<PromptAnswer>) -> bool {
        // Dropping the sender without sending wakes the waiter with "cancelled".
        let Some(tx) = crate::util::lock(&self.pending).remove(id) else { return false };
        if let Some(a) = answer {
            let _ = tx.send(a);
        }
        true
    }

    fn emit_request(&self, id: String, notice: bool, kind: PromptKind) {
        if let Ok(payload) = serde_json::to_value(PromptRequest { id, notice, kind }) {
            (self.emit)(REQUEST_EVENT, payload);
        }
    }
}

impl Prompter for Broker {
    fn ask(&self, kind: PromptKind, cancelled: &dyn Fn() -> bool) -> Option<PromptAnswer> {
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = mpsc::channel();
        crate::util::lock(&self.pending).insert(id.clone(), tx);
        self.emit_request(id.clone(), false, kind);
        let deadline = Instant::now() + self.timeout;
        let result = loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match rx.recv_timeout(POLL.min(left)) {
                Ok(answer) => break Some(answer),
                Err(mpsc::RecvTimeoutError::Disconnected) => break None,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if cancelled() || Instant::now() >= deadline {
                        break None;
                    }
                }
            }
        };
        if crate::util::lock(&self.pending).remove(&id).is_some() {
            (self.emit)(CLOSED_EVENT, serde_json::json!({ "id": id }));
        }
        result
    }

    fn notify(&self, kind: PromptKind) {
        self.emit_request(uuid::Uuid::new_v4().to_string(), true, kind);
    }
}

static BROKER: OnceLock<Arc<Broker>> = OnceLock::new();

/// Installs the app-wide broker (once, at startup).
pub fn install(emit: Emit) {
    let _ = BROKER.set(Arc::new(Broker::new(emit, TIMEOUT)));
}

/// The app-wide prompter, when the UI is running.
pub fn broker() -> Option<Arc<dyn Prompter>> {
    BROKER.get().map(|b| b.clone() as Arc<dyn Prompter>)
}

pub fn answer(id: &str, answer: Option<PromptAnswer>) {
    if let Some(b) = BROKER.get() {
        b.answer(id, answer);
    }
}

thread_local! {
    static CURRENT: RefCell<Option<Arc<dyn Prompter>>> = const { RefCell::new(None) };
}

/// Runs `f` with `prompter` available to the network operations it starts on this thread.
/// libgit2 runs its callbacks synchronously on the calling thread, so the engine functions keep
/// their signatures; without a prompter (auto-fetch, tests) operations never prompt.
pub fn with_prompter<T>(prompter: Option<Arc<dyn Prompter>>, f: impl FnOnce() -> T) -> T {
    struct Restore(Option<Arc<dyn Prompter>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            let previous = self.0.take();
            CURRENT.with(|c| *c.borrow_mut() = previous);
        }
    }
    let previous = CURRENT.with(|c| c.replace(prompter));
    let _restore = Restore(previous);
    f()
}

pub fn current() -> Option<Arc<dyn Prompter>> {
    CURRENT.with(|c| c.borrow().clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    type Events = Arc<Mutex<Vec<(String, serde_json::Value)>>>;

    fn broker(timeout: Duration) -> (Arc<Broker>, Events) {
        let events: Events = Arc::default();
        let sink = events.clone();
        let emit: Emit = Box::new(move |name, payload| crate::util::lock(&sink).push((name.to_string(), payload)));
        (Arc::new(Broker::new(emit, timeout)), events)
    }

    fn passphrase() -> PromptKind {
        PromptKind::Passphrase { key_path: "/k".into(), rejected: false }
    }

    /// Waits for the request event and returns its id.
    fn request_id(events: &Events) -> String {
        for _ in 0..200 {
            if let Some((_, p)) = crate::util::lock(events).iter().find(|(n, _)| n == REQUEST_EVENT) {
                return p["id"].as_str().unwrap().to_string();
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("no request emitted");
    }

    #[test]
    fn answer_unblocks_the_waiting_thread() {
        let (b, events) = broker(Duration::from_secs(10));
        let waiter = { let b = b.clone(); std::thread::spawn(move || b.ask(passphrase(), &|| false)) };
        let id = request_id(&events);
        assert_eq!(crate::util::lock(&events)[0].1["kind"], "passphrase");
        assert!(b.answer(&id, Some(PromptAnswer::new(None, "s3cret", false))));
        let got = waiter.join().unwrap().unwrap();
        assert_eq!(got.secret.as_str(), "s3cret");
        // Answered: no "closed" event, and a second answer is ignored.
        assert!(!crate::util::lock(&events).iter().any(|(n, _)| n == CLOSED_EVENT));
        assert!(!b.answer(&id, None));
    }

    #[test]
    fn user_cancel_returns_none() {
        let (b, events) = broker(Duration::from_secs(10));
        let waiter = { let b = b.clone(); std::thread::spawn(move || b.ask(passphrase(), &|| false)) };
        let id = request_id(&events);
        assert!(b.answer(&id, None));
        assert!(waiter.join().unwrap().is_none());
    }

    #[test]
    fn operation_cancel_and_timeout_close_the_request() {
        let (b, events) = broker(Duration::from_secs(10));
        let flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let waiter = {
            let (b, flag) = (b.clone(), flag.clone());
            std::thread::spawn(move || b.ask(passphrase(), &|| flag.load(std::sync::atomic::Ordering::SeqCst)))
        };
        let id = request_id(&events);
        flag.store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(waiter.join().unwrap().is_none());
        let closed: Vec<_> = crate::util::lock(&events).iter().filter(|(n, _)| n == CLOSED_EVENT).map(|(_, p)| p["id"].clone()).collect();
        assert_eq!(closed, vec![serde_json::json!(id)]);
        assert!(crate::util::lock(&b.pending).is_empty());

        let (b, events) = broker(Duration::from_millis(50));
        let started = Instant::now();
        assert!(b.ask(passphrase(), &|| false).is_none());
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(crate::util::lock(&events).iter().any(|(n, _)| n == CLOSED_EVENT));
        assert!(crate::util::lock(&b.pending).is_empty());
    }

    #[test]
    fn unknown_ids_are_ignored_and_notices_do_not_wait() {
        let (b, events) = broker(Duration::from_secs(10));
        assert!(!b.answer("nope", Some(PromptAnswer::new(None, "x", false))));
        b.notify(passphrase());
        let ev = crate::util::lock(&events);
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].1["notice"], true);
        assert!(crate::util::lock(&b.pending).is_empty());
    }

    #[test]
    fn answers_deserialize_from_the_ui() {
        let a: PromptAnswer = serde_json::from_str(r#"{"username":"me","secret":"pw","remember":true}"#).unwrap();
        assert_eq!((a.username.as_deref(), a.secret.as_str(), a.remember), (Some("me"), "pw", true));
        let a: PromptAnswer = serde_json::from_str("{}").unwrap();
        assert!(a.secret.is_empty() && !a.remember);
    }

    #[test]
    fn prompter_is_scoped_to_the_closure() {
        let (b, _) = broker(Duration::from_secs(1));
        assert!(current().is_none());
        with_prompter(Some(b as Arc<dyn Prompter>), || {
            assert!(current().is_some());
            with_prompter(None, || assert!(current().is_none()));
            assert!(current().is_some());
        });
        assert!(current().is_none());
    }
}
