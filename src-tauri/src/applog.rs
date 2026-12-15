//! Gitsu's own log file (`<config dir>/logs/gitsu.log`), what "View logs" shows. The previous
//! session's log is kept as `gitsu.log.1`; a file never grows past one session.

use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const FILE_NAME: &str = "gitsu.log";
const ROTATE_ABOVE: u64 = 512 * 1024;
const TAIL_BYTES: u64 = 256 * 1024;

pub fn log_dir() -> Result<PathBuf, String> {
    Ok(crate::settings_manager::config_dir()?.join("logs"))
}

pub fn log_path() -> Result<PathBuf, String> {
    Ok(log_dir()?.join(FILE_NAME))
}

fn rotate(path: &Path) {
    if std::fs::metadata(path).map(|m| m.len() > ROTATE_ABOVE).unwrap_or(false) {
        let _ = std::fs::rename(path, path.with_extension("log.1"));
    }
}

/// Hides the credentials of URLs in `text`: `https://user:token@host/x` becomes `https://***@host/x`.
pub fn redact_urls(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("://") {
        let (head, tail) = rest.split_at(i + 3);
        out.push_str(head);
        let end = tail.find(|c: char| c.is_whitespace() || matches!(c, '/' | '?' | '#' | '"' | '\'' | '<' | '>')).unwrap_or(tail.len());
        let authority = &tail[..end];
        match authority.rfind('@') {
            Some(at) => {
                out.push_str("***");
                out.push_str(&authority[at..]);
            }
            None => out.push_str(authority),
        }
        rest = &tail[end..];
    }
    out.push_str(rest);
    out
}

/// Writes every log line to stderr and, when the file could be opened, to the log file.
#[derive(Clone)]
pub struct LogWriter(Option<Arc<Mutex<std::fs::File>>>);

impl LogWriter {
    pub fn open() -> LogWriter {
        let file = log_path().ok().and_then(|path| {
            std::fs::create_dir_all(path.parent()?).ok()?;
            rotate(&path);
            std::fs::OpenOptions::new().create(true).append(true).open(path).ok()
        });
        LogWriter(file.map(|f| Arc::new(Mutex::new(f))))
    }
}

impl Write for LogWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let safe = redact_urls(&String::from_utf8_lossy(buf));
        let _ = std::io::stderr().write_all(safe.as_bytes());
        if let Some(file) = &self.0 {
            let _ = crate::util::lock(file).write_all(safe.as_bytes());
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        if let Some(file) = &self.0 {
            let _ = crate::util::lock(file).flush();
        }
        Ok(())
    }
}

/// The last `max_lines` lines of the file at `path` (empty when it does not exist yet).
pub fn tail(path: &Path, max_lines: usize) -> Result<Vec<String>, String> {
    let mut file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("Cannot read the log file: {}", e)),
    };
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let start = len.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|e| format!("Cannot read the log file: {}", e))?;
    let text = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<&str> = text.lines().collect();
    // The read may start in the middle of a line.
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    let from = lines.len().saturating_sub(max_lines);
    // Older lines may predate the redaction in `LogWriter`.
    Ok(lines[from..].iter().map(|l| redact_urls(l)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_in_urls_are_hidden() {
        assert_eq!(redact_urls("fetch https://user:s3cret@github.com/o/r.git failed"), "fetch https://***@github.com/o/r.git failed");
        assert_eq!(redact_urls("ssh://git@host:22/r and https://tok@h/x"), "ssh://***@host:22/r and https://***@h/x");
        assert_eq!(redact_urls("url=\"https://a:b@h\" next"), "url=\"https://***@h\" next");
        assert_eq!(redact_urls("https://github.com/o/r no secret, a@b.c"), "https://github.com/o/r no secret, a@b.c");
        assert_eq!(redact_urls("pass@word://x"), "pass@word://x");
    }

    #[test]
    fn tail_redacts_old_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("old.log");
        std::fs::write(&path, "clone https://u:p@h/r\n").unwrap();
        assert_eq!(tail(&path, 5).unwrap(), ["clone https://***@h/r"]);
    }

    #[test]
    fn tail_returns_the_last_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.log");
        assert_eq!(tail(&path, 5).unwrap(), Vec::<String>::new());
        std::fs::write(&path, "one\ntwo\nthree\n").unwrap();
        assert_eq!(tail(&path, 2).unwrap(), ["two", "three"]);
        assert_eq!(tail(&path, 10).unwrap().len(), 3);
    }

    #[test]
    fn tail_drops_the_partial_first_line_of_a_big_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("big.log");
        let line = "x".repeat(99);
        let text: String = (0..6000).map(|i| format!("{i:04}{line}\n")).collect();
        std::fs::write(&path, &text).unwrap();
        let lines = tail(&path, 100_000).unwrap();
        assert!(lines.len() < 6000);
        assert!(lines.iter().all(|l| l.len() == 103), "no truncated line");
        assert!(lines.last().unwrap().starts_with("5999"));
    }

    #[test]
    fn a_big_log_is_rotated() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        std::fs::write(&path, vec![b'a'; ROTATE_ABOVE as usize + 1]).unwrap();
        rotate(&path);
        assert!(!path.exists());
        assert!(dir.path().join("gitsu.log.1").exists());
    }
}
