//! Whole-file reads for the file, blame, image and editor views (working tree, index or any
//! commit), text decoding in a chosen encoding, and the editor's guarded write.
use base64::Engine as _;
use git2::Repository;
use serde::{Deserialize, Serialize};
use std::path::Path;

use super::conflicts::{read_workdir_file, safe_path, write_workdir_file};
use super::engine::{resolve_commit, validate_workdir_path, WIP_SHA};
use super::types::{GitError, GitResult};

/// Revision names besides commit-ish ones.
pub const WORKTREE_REV: &str = "WORKTREE";
pub const INDEX_REV: &str = "INDEX";

/// Files above this are not decoded for display.
pub const MAX_VIEW_BYTES: usize = 5 * 1024 * 1024;
/// Files above this are not opened in the editor.
pub const MAX_EDIT_BYTES: usize = 2 * 1024 * 1024;
/// Images above this are not sent to the UI.
pub const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;

const LFS_POINTER_PREFIX: &[u8] = b"version https://git-lfs.github.com/spec/v1";
/// Git's own binary heuristic looks at the first 8000 bytes.
const BINARY_SNIFF_BYTES: usize = 8000;
/// Prefix of the error returned when the file changed since the editor opened it.
pub const CHANGED_ON_DISK: &str = "File changed on disk";

/// Identity of a working-tree file version, used to detect changes made by other programs.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileStamp {
    pub mtime_ms: i64,
    pub size: u64,
}

#[derive(Debug, Serialize)]
pub struct FileContent {
    /// Decoded text; `None` when binary or too large.
    pub text: Option<String>,
    pub size: u64,
    pub binary: bool,
    pub lfs_pointer: bool,
    pub too_large: bool,
    /// Some bytes are not valid in `encoding` and were replaced: the text cannot be edited.
    pub lossy: bool,
    /// Encoding used to decode the text (WHATWG label, e.g. "UTF-8", "windows-1252").
    pub encoding: String,
    /// The bytes started with a byte order mark (kept when saving).
    pub bom: bool,
    /// Working-tree reads only.
    pub stamp: Option<FileStamp>,
}

#[derive(Debug, Serialize)]
pub struct FileBytes {
    /// Base64 of the content; `None` when above the cap.
    pub base64: Option<String>,
    pub size: u64,
    pub too_large: bool,
}

pub(crate) fn workdir_of(repo: &Repository) -> GitResult<&Path> {
    repo.workdir()
        .ok_or_else(|| GitError::Git("Bare repositories have no working tree".to_string()))
}

pub(crate) fn is_worktree_rev(rev: &str) -> bool {
    let r = rev.trim();
    r.is_empty() || r == WORKTREE_REV || r == WIP_SHA
}

fn stamp_of(meta: &std::fs::Metadata) -> FileStamp {
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    FileStamp { mtime_ms, size: meta.len() }
}

/// Raw bytes of `path` at `rev` (working tree, index or commit) and, for the working tree,
/// its stamp. `max` caps what is read into memory: larger files return `None`.
pub(crate) fn read_raw(
    repo: &Repository,
    rev: &str,
    path: &str,
    max: usize,
) -> GitResult<(Option<Vec<u8>>, u64, Option<FileStamp>)> {
    let rel = validate_workdir_path(path)?;
    if is_worktree_rev(rev) {
        let target = safe_path(workdir_of(repo)?, &rel)?;
        let meta = std::fs::symlink_metadata(&target).map_err(GitError::Io)?;
        if meta.is_dir() {
            return Err(GitError::Git(format!("'{}' is a folder", rel)));
        }
        let stamp = stamp_of(&meta);
        if meta.len() as usize > max {
            return Ok((None, meta.len(), Some(stamp)));
        }
        return Ok((Some(read_workdir_file(&target)?), meta.len(), Some(stamp)));
    }
    let id = if rev.trim() == INDEX_REV {
        let index = repo.index()?;
        index
            .get_path(Path::new(&rel), 0)
            .ok_or_else(|| GitError::Git(format!("'{}' is not in the index", rel)))?
            .id
    } else {
        let commit = resolve_commit(repo, rev.trim())?;
        let entry = commit.tree()?.get_path(Path::new(&rel)).map_err(|_| {
            GitError::Git(format!("'{}' does not exist in commit {}", rel, &commit.id().to_string()[..7]))
        })?;
        entry.id()
    };
    let blob = repo.find_blob(id)?;
    let size = blob.size() as u64;
    if blob.size() > max {
        return Ok((None, size, None));
    }
    Ok((Some(blob.content().to_vec()), size, None))
}

fn utf16_bom(bytes: &[u8]) -> Option<&'static encoding_rs::Encoding> {
    match bytes {
        [0xFF, 0xFE, ..] => Some(encoding_rs::UTF_16LE),
        [0xFE, 0xFF, ..] => Some(encoding_rs::UTF_16BE),
        _ => None,
    }
}

pub(crate) fn find_encoding(label: Option<&str>) -> GitResult<Option<&'static encoding_rs::Encoding>> {
    match label.map(str::trim).filter(|l| !l.is_empty()) {
        None => Ok(None),
        Some(l) => encoding_rs::Encoding::for_label(l.as_bytes())
            .map(Some)
            .ok_or_else(|| GitError::Git(format!("Unknown encoding '{}'", l))),
    }
}

/// Decodes `bytes` with `label` (default: UTF-8, or UTF-16 when a BOM says so).
/// Returns the text, the encoding used, whether a BOM was present and whether some bytes were
/// invalid in that encoding (replaced by U+FFFD: saving the text would change them).
pub fn decode(bytes: &[u8], label: Option<&str>) -> GitResult<Decoded> {
    let enc = match find_encoding(label)? {
        Some(e) => e,
        None => utf16_bom(bytes).unwrap_or(encoding_rs::UTF_8),
    };
    let bom = encoding_rs::Encoding::for_bom(bytes).is_some_and(|(e, _)| e == enc);
    let (text, lossy) = enc.decode_with_bom_removal(bytes);
    Ok(Decoded { text: text.into_owned(), enc, bom, lossy })
}

pub struct Decoded {
    pub text: String,
    pub enc: &'static encoding_rs::Encoding,
    pub bom: bool,
    pub lossy: bool,
}

/// True when `bytes` decode without loss in `enc` and encode back to the same bytes, so an
/// unchanged line is written back unchanged.
fn round_trips(bytes: &[u8], enc: &'static encoding_rs::Encoding) -> bool {
    let Ok(d) = decode(bytes, Some(enc.name())) else { return false };
    !d.lossy && encode(&d.text, enc, d.bom).is_ok_and(|b| b == bytes)
}

/// Encodes `text` for writing (encoding_rs does not encode UTF-16, done here).
pub fn encode(text: &str, enc: &'static encoding_rs::Encoding, bom: bool) -> GitResult<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() + 3);
    if enc == encoding_rs::UTF_16LE || enc == encoding_rs::UTF_16BE {
        let le = enc == encoding_rs::UTF_16LE;
        if bom {
            out.extend_from_slice(if le { &[0xFF, 0xFE] } else { &[0xFE, 0xFF] });
        }
        for unit in text.encode_utf16() {
            out.extend_from_slice(&if le { unit.to_le_bytes() } else { unit.to_be_bytes() });
        }
        return Ok(out);
    }
    if enc == encoding_rs::UTF_8 {
        if bom {
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
        }
        out.extend_from_slice(text.as_bytes());
        return Ok(out);
    }
    let (bytes, _, unmappable) = enc.encode(text);
    if unmappable {
        return Err(GitError::Git(format!(
            "The text contains characters that {} cannot represent; pick another encoding",
            enc.name()
        )));
    }
    out.extend_from_slice(&bytes);
    Ok(out)
}

pub fn looks_binary(bytes: &[u8], enc: &'static encoding_rs::Encoding) -> bool {
    // UTF-16 text is full of NUL bytes.
    if enc == encoding_rs::UTF_16LE || enc == encoding_rs::UTF_16BE {
        return false;
    }
    bytes[..bytes.len().min(BINARY_SNIFF_BYTES)].contains(&0)
}

pub fn is_lfs_pointer(bytes: &[u8]) -> bool {
    bytes.len() < 1024 && bytes.starts_with(LFS_POINTER_PREFIX)
}

pub fn read_file(repo_path: &str, rev: &str, path: &str, encoding: Option<&str>) -> GitResult<FileContent> {
    let repo = Repository::open(repo_path)?;
    let (bytes, size, stamp) = read_raw(&repo, rev, path, MAX_VIEW_BYTES)?;
    let Some(bytes) = bytes else {
        return Ok(FileContent {
            text: None,
            size,
            binary: false,
            lfs_pointer: false,
            too_large: true,
            lossy: false,
            encoding: encoding_rs::UTF_8.name().to_string(),
            bom: false,
            stamp,
        });
    };
    let Decoded { text, enc, bom, lossy } = decode(&bytes, encoding)?;
    let binary = looks_binary(&bytes, enc);
    Ok(FileContent {
        text: (!binary).then_some(text),
        lossy: lossy && !binary,
        size,
        binary,
        lfs_pointer: is_lfs_pointer(&bytes),
        too_large: false,
        encoding: enc.name().to_string(),
        bom,
        stamp,
    })
}

pub fn read_file_bytes(repo_path: &str, rev: &str, path: &str) -> GitResult<FileBytes> {
    let repo = Repository::open(repo_path)?;
    let (bytes, size, _) = read_raw(&repo, rev, path, MAX_IMAGE_BYTES)?;
    Ok(FileBytes {
        base64: bytes.map(|b| base64::engine::general_purpose::STANDARD.encode(b)),
        size,
        too_large: size as usize > MAX_IMAGE_BYTES,
    })
}

/// Writes the editor's text to a working-tree file. Refuses paths outside the working tree
/// (`..`, `.git`, symlinked folders), symlinks, binary files, LFS pointers and files over
/// `MAX_EDIT_BYTES`; with `expected`, refuses when the file changed since it was read.
pub fn write_worktree_file(
    repo_path: &str,
    path: &str,
    content: &str,
    encoding: Option<&str>,
    bom: bool,
    expected: Option<FileStamp>,
) -> GitResult<FileStamp> {
    let repo = Repository::open(repo_path)?;
    let rel = validate_workdir_path(path)?;
    let target = safe_path(workdir_of(&repo)?, &rel)?;
    let enc = find_encoding(encoding)?.unwrap_or(encoding_rs::UTF_8);

    match std::fs::symlink_metadata(&target) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(GitError::Git(format!("'{}' is a symbolic link and cannot be edited", rel)));
            }
            if meta.is_dir() {
                return Err(GitError::Git(format!("'{}' is a folder", rel)));
            }
            if meta.len() as usize > MAX_EDIT_BYTES {
                return Err(GitError::Git(format!("'{}' is too large to edit in Gitsu", rel)));
            }
            if let Some(exp) = expected {
                if stamp_of(&meta) != exp {
                    return Err(GitError::Git(format!(
                        "{}: '{}' was modified by another program since it was opened",
                        CHANGED_ON_DISK, rel
                    )));
                }
            }
            let current = read_workdir_file(&target)?;
            if is_lfs_pointer(&current) {
                return Err(GitError::Git(format!("'{}' is a Git LFS pointer and cannot be edited", rel)));
            }
            if looks_binary(&current, enc) {
                return Err(GitError::Git(format!("'{}' is a binary file and cannot be edited", rel)));
            }
            if !round_trips(&current, enc) {
                return Err(GitError::Git(format!(
                    "'{}' is not valid {} text: saving would change bytes you did not edit. Reopen it with its encoding",
                    rel,
                    enc.name()
                )));
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if expected.is_some() {
                return Err(GitError::Git(format!("{}: '{}' was deleted since it was opened", CHANGED_ON_DISK, rel)));
            }
        }
        Err(e) => return Err(GitError::Io(e)),
    }

    let bytes = encode(content, enc, bom)?;
    if bytes.len() > MAX_EDIT_BYTES {
        return Err(GitError::Git("The content is too large to save from Gitsu".to_string()));
    }
    write_workdir_file(&target, &bytes)?;
    let meta = std::fs::symlink_metadata(&target).map_err(GitError::Io)?;
    Ok(stamp_of(&meta))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\ntwo\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("a.txt")).unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let sig = git2::Signature::now("t", "t@t").unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[]).unwrap();
        let p = dir.path().to_str().unwrap().to_string();
        (dir, p)
    }

    #[test]
    fn reads_worktree_index_and_commit() {
        let (dir, p) = repo();
        std::fs::write(dir.path().join("a.txt"), "changed\n").unwrap();
        assert_eq!(read_file(&p, WORKTREE_REV, "a.txt", None).unwrap().text.as_deref(), Some("changed\n"));
        assert_eq!(read_file(&p, INDEX_REV, "a.txt", None).unwrap().text.as_deref(), Some("one\ntwo\n"));
        let head = read_file(&p, "HEAD", "a.txt", None).unwrap();
        assert_eq!(head.text.as_deref(), Some("one\ntwo\n"));
        assert!(head.stamp.is_none());
        assert!(read_file(&p, WORKTREE_REV, "a.txt", None).unwrap().stamp.is_some());
    }

    #[test]
    fn write_rejects_escapes_and_git_dir() {
        let (_dir, p) = repo();
        for bad in ["../evil.txt", ".git/config", "/abs.txt", "sub/../../x", "GIT~1/config", "a/git~2/hooks/x", ".GIT/config"] {
            assert!(write_worktree_file(&p, bad, "x", None, false, None).is_err(), "{bad}");
        }
        if cfg!(windows) {
            for bad in [".git./config", ".git /config", ".git::$INDEX_ALLOCATION/config", "a.txt:stream", "dir./a.txt"] {
                assert!(write_worktree_file(&p, bad, "x", None, false, None).is_err(), "{bad}");
            }
        }
        // Look-alikes that are ordinary names stay allowed.
        for ok in ["agit~1.txt", "git~x.txt", "git.txt"] {
            assert!(write_worktree_file(&p, ok, "x", None, false, None).is_ok(), "{ok}");
        }
    }

    #[test]
    fn lossy_decoding_is_reported_and_never_saved() {
        let (dir, p) = repo();
        std::fs::write(dir.path().join("latin.txt"), b"caf\xe9\n").unwrap();
        let auto = read_file(&p, WORKTREE_REV, "latin.txt", None).unwrap();
        assert!(auto.lossy);
        let err = write_worktree_file(&p, "latin.txt", "caf\u{fffd} edited\n", None, false, auto.stamp).unwrap_err();
        assert!(err.to_string().contains("UTF-8"), "{err}");
        assert_eq!(std::fs::read(dir.path().join("latin.txt")).unwrap(), b"caf\xe9\n");

        let latin = read_file(&p, WORKTREE_REV, "latin.txt", Some("windows-1252")).unwrap();
        assert!(!latin.lossy);
        assert_eq!(latin.text.as_deref(), Some("caf\u{e9}\n"));
        write_worktree_file(&p, "latin.txt", "caf\u{e9} edited\n", Some("windows-1252"), false, latin.stamp).unwrap();
        assert_eq!(std::fs::read(dir.path().join("latin.txt")).unwrap(), b"caf\xe9 edited\n");
        assert!(!read_file(&p, WORKTREE_REV, "a.txt", None).unwrap().lossy);
    }

    #[cfg(unix)]
    #[test]
    fn write_rejects_symlinked_folders_and_links() {
        let (dir, p) = repo();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("link")).unwrap();
        assert!(write_worktree_file(&p, "link/x.txt", "x", None, false, None).is_err());
        std::os::unix::fs::symlink(dir.path().join("a.txt"), dir.path().join("l.txt")).unwrap();
        assert!(write_worktree_file(&p, "l.txt", "x", None, false, None).is_err());
    }

    #[test]
    fn write_refuses_binary_lfs_and_stale_files() {
        let (dir, p) = repo();
        std::fs::write(dir.path().join("bin.dat"), [0u8, 1, 2, 3]).unwrap();
        assert!(write_worktree_file(&p, "bin.dat", "x", None, false, None).is_err());
        std::fs::write(dir.path().join("big.psd"), "version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 12\n").unwrap();
        let err = write_worktree_file(&p, "big.psd", "x", None, false, None).unwrap_err().to_string();
        assert!(err.contains("LFS"), "{err}");

        let opened = read_file(&p, WORKTREE_REV, "a.txt", None).unwrap().stamp.unwrap();
        let stale = FileStamp { mtime_ms: opened.mtime_ms - 5000, size: opened.size };
        let err = write_worktree_file(&p, "a.txt", "x", None, false, Some(stale)).unwrap_err().to_string();
        assert!(err.starts_with(CHANGED_ON_DISK), "{err}");

        let saved = write_worktree_file(&p, "a.txt", "one\r\nthree\r\n", None, false, Some(opened)).unwrap();
        assert_eq!(std::fs::read(dir.path().join("a.txt")).unwrap(), b"one\r\nthree\r\n");
        assert_eq!(saved.size, 12);
        // A new file can be created.
        write_worktree_file(&p, "dir/new.txt", "n\n", None, false, None).unwrap();
        assert_eq!(std::fs::read_to_string(dir.path().join("dir/new.txt")).unwrap(), "n\n");
    }

    #[test]
    fn encodings_round_trip() {
        let (dir, p) = repo();
        let latin = encode("café", encoding_rs::WINDOWS_1252, false).unwrap();
        assert_eq!(latin, b"caf\xe9");
        std::fs::write(dir.path().join("l1.txt"), &latin).unwrap();
        let c = read_file(&p, WORKTREE_REV, "l1.txt", Some("windows-1252")).unwrap();
        assert_eq!(c.text.as_deref(), Some("café"));
        assert_eq!(c.encoding, "windows-1252");
        let utf8 = read_file(&p, WORKTREE_REV, "l1.txt", None).unwrap();
        assert_eq!(utf8.text.as_deref(), Some("caf\u{FFFD}"));

        let u16 = encode("hé", encoding_rs::UTF_16LE, true).unwrap();
        assert_eq!(u16, [0xFF, 0xFE, b'h', 0, 0xE9, 0]);
        std::fs::write(dir.path().join("u16.txt"), &u16).unwrap();
        let c = read_file(&p, WORKTREE_REV, "u16.txt", None).unwrap();
        assert!(!c.binary);
        assert!(c.bom);
        assert_eq!(c.text.as_deref(), Some("hé"));
        assert_eq!(c.encoding, "UTF-16LE");

        let sjis = encode("日本", encoding_rs::SHIFT_JIS, false).unwrap();
        assert_eq!(decode(&sjis, Some("shift_jis")).unwrap().text, "日本");
        assert!(encode("日本", encoding_rs::WINDOWS_1252, false).is_err());
        assert!(find_encoding(Some("no-such-encoding")).is_err());
    }

    #[test]
    fn image_bytes_are_capped() {
        let (dir, p) = repo();
        std::fs::write(dir.path().join("small.png"), [0x89, b'P', b'N', b'G']).unwrap();
        let small = read_file_bytes(&p, WORKTREE_REV, "small.png").unwrap();
        assert_eq!(small.base64.as_deref(), Some("iVBORw=="));
        assert!(!small.too_large);
        std::fs::write(dir.path().join("huge.png"), vec![0u8; MAX_IMAGE_BYTES + 1]).unwrap();
        let huge = read_file_bytes(&p, WORKTREE_REV, "huge.png").unwrap();
        assert!(huge.base64.is_none());
        assert!(huge.too_large);
        assert_eq!(huge.size as usize, MAX_IMAGE_BYTES + 1);
    }

    #[test]
    fn large_files_are_not_decoded() {
        let (dir, p) = repo();
        std::fs::write(dir.path().join("big.txt"), vec![b'a'; MAX_VIEW_BYTES + 1]).unwrap();
        let c = read_file(&p, WORKTREE_REV, "big.txt", None).unwrap();
        assert!(c.too_large);
        assert!(c.text.is_none());
    }
}
