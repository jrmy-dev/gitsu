//! An SSH key passphrase kept for the session.
//!
//! The text is copied into one memory page that the system is asked not to swap out (`mlock` /
//! `VirtualLock`). The page then stays read-only until it is dropped, which wipes it. When the
//! system refuses, or the passphrase does not fit, it stays in a `Zeroizing<String>`.
//!
//! memsafe is only used in this file. Its docs point secrets to `Secret` because heap types such
//! as `String` are not protected in `MemSafe`. The array below is stored in the page itself, and
//! `Secret` opens the page for every read and aborts the process if it cannot be sealed again.

use memsafe::{
    type_state::{MemSafe, ReadOnly},
    MemoryError,
};
use zeroize::Zeroizing;

/// Longest passphrase kept in a locked page, in bytes.
const CAPACITY: usize = 1024;

pub(super) struct Text {
    len: usize,
    bytes: [u8; CAPACITY],
}

type LockedPage = MemSafe<Text, ReadOnly>;

/// Has no `Debug`, so a passphrase cannot end up in a log.
pub(super) enum HeldPassphrase {
    Locked(LockedPage),
    Unlocked(Zeroizing<String>),
}

impl HeldPassphrase {
    pub(super) fn new(passphrase: Zeroizing<String>) -> Self {
        if passphrase.len() > CAPACITY {
            tracing::warn!(
                "an SSH key passphrase is too long to lock in memory, it may be written to swap"
            );
            return Self::Unlocked(passphrase);
        }
        match lock_page(&passphrase) {
            Ok(page) => Self::Locked(page),
            Err(e) => {
                tracing::warn!(error = %e, "an SSH key passphrase could not be locked in memory, it may be written to swap");
                Self::Unlocked(passphrase)
            }
        }
    }

    /// A copy in ordinary memory, wiped when the caller drops it.
    pub(super) fn copy(&self) -> Zeroizing<String> {
        match self {
            Self::Locked(page) => {
                let text =
                    std::str::from_utf8(&page.bytes[..page.len]).expect("copied from a string");
                Zeroizing::new(text.to_owned())
            }
            Self::Unlocked(passphrase) => passphrase.clone(),
        }
    }
}

/// Locks an empty page first and then writes into it, so the text is never passed by value.
fn lock_page(passphrase: &str) -> Result<LockedPage, MemoryError> {
    let mut page = MemSafe::new(Text {
        len: 0,
        bytes: [0; CAPACITY],
    })?
    .read_write()?;
    page.len = passphrase.len();
    page.bytes[..passphrase.len()].copy_from_slice(passphrase.as_bytes());
    page.read_only()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn held(text: &str) -> HeldPassphrase {
        HeldPassphrase::new(Zeroizing::new(text.to_owned()))
    }

    #[test]
    fn a_passphrase_is_kept_in_a_locked_page() {
        for text in ["", "correct horse", "pässwörd 🔑", &"x".repeat(CAPACITY)] {
            let held = held(text);
            assert!(
                matches!(held, HeldPassphrase::Locked(_)),
                "{} bytes",
                text.len()
            );
            assert_eq!(*held.copy(), text);
        }
    }

    #[test]
    fn a_passphrase_that_does_not_fit_is_kept_whole() {
        let text = "x".repeat(CAPACITY + 1);
        let held = held(&text);
        assert!(matches!(held, HeldPassphrase::Unlocked(_)));
        assert_eq!(*held.copy(), text);
    }

    /// Runs itself again in a process that uses up what the system lets it lock, so the other
    /// tests keep their share.
    #[test]
    fn a_passphrase_is_kept_when_the_system_refuses_the_lock() {
        const CHILD: &str = "GITSU_TEST_LOCK_LIMIT";
        if std::env::var_os(CHILD).is_none() {
            let exe = std::env::current_exe().unwrap();
            #[cfg(windows)]
            let mut command = std::process::Command::new(exe);
            #[cfg(not(windows))]
            let mut command = {
                let mut sh = std::process::Command::new("sh");
                sh.args(["-c", r#"ulimit -l 64 && exec "$0" "$@""#])
                    .arg(exe);
                sh
            };
            let test = "git::held_passphrase::tests::a_passphrase_is_kept_when_the_system_refuses_the_lock";
            let output = command
                .args(["--exact", test])
                .env(CHILD, "1")
                .output()
                .unwrap();
            let stdout = String::from_utf8_lossy(&output.stdout);
            // A wrong test name would run nothing and still succeed.
            assert!(
                output.status.success() && stdout.contains("1 passed"),
                "{stdout}"
            );
            return;
        }

        let mut locked = Vec::new();
        let refused = (0..4096).find_map(|_| match held("correct horse") {
            HeldPassphrase::Locked(page) => {
                locked.push(page);
                None
            }
            refused => Some(refused),
        });
        assert!(!locked.is_empty());
        // Root may lock any amount on Linux.
        if cfg!(target_os = "linux") && refused.is_none() {
            return;
        }
        assert_eq!(
            *refused.expect("the system never refused").copy(),
            "correct horse"
        );
    }
}
