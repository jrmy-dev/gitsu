//! Keeps files that look like secrets (dotenv files, private keys, keystores, credential
//! files) out of anything sent to an AI provider. Works on unified diffs (`diff --git`
//! sections) and on single paths.

/// True for paths whose content is likely a secret, whatever it contains.
pub fn is_secret_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/");
    let name = normalized.rsplit('/').next().unwrap_or(&normalized).to_ascii_lowercase();
    if name.is_empty() {
        return false;
    }
    // `.env`, `.env.local`, `.envrc`, `.env-prod`, `.env_local`, `prod.env`… but not
    // `.env.example`-style templates.
    let env_template = [".example", ".sample", ".template", ".dist", ".defaults"].iter().any(|s| name.ends_with(s));
    if (name.starts_with(".env") || name.ends_with(".env")) && !env_template {
        return true;
    }
    const EXACT: &[&str] = &[
        ".npmrc", ".pypirc", ".netrc", "_netrc", ".git-credentials", ".htpasswd", ".pgpass", ".yarnrc.yml",
        "credentials", "credentials.json", "secrets.json", "secrets.yml", "secrets.yaml", "secrets.toml",
        "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "service-account.json", "terraform.tfvars",
        "terraform.tfstate", "terraform.tfstate.backup",
    ];
    if EXACT.contains(&name.as_str()) {
        return true;
    }
    // Credential files known by their folder.
    let lower = normalized.to_ascii_lowercase();
    if [".docker/config.json", ".kube/config"].iter().any(|s| lower == *s || lower.ends_with(&format!("/{s}"))) {
        return true;
    }
    const EXTENSIONS: &[&str] = &[
        ".pem", ".key", ".der", ".p12", ".pfx", ".jks", ".keystore", ".ppk", ".asc", ".gpg", ".kdbx", ".tfvars", ".tfstate",
    ];
    if EXTENSIONS.iter().any(|e| name.ends_with(e)) {
        return true;
    }
    // Private SSH keys under another name (`id_rsa_work`), not their `.pub` halves.
    (name.starts_with("id_rsa") || name.starts_with("id_ed25519") || name.starts_with("id_ecdsa")) && !name.ends_with(".pub")
}

/// True when text contains a private key block.
pub fn contains_private_key(text: &str) -> bool {
    text.contains("-----BEGIN") && text.contains("PRIVATE KEY")
}

fn token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// A known token format: `prefix` at a word start followed by at least `min` token characters
/// (`upper_digits`: only A-Z and 0-9, like AWS key ids).
fn has_token(text: &str, prefix: &str, min: usize, upper_digits: bool) -> bool {
    text.match_indices(prefix).any(|(i, _)| {
        let word_start = text[..i].chars().next_back().map_or(true, |c| !c.is_ascii_alphanumeric());
        let rest = &text[i + prefix.len()..];
        let n = rest
            .chars()
            .take_while(|c| if upper_digits { c.is_ascii_uppercase() || c.is_ascii_digit() } else { token_char(*c) })
            .count();
        word_start && n >= min
    })
}

const SECRET_KEYS: &[&str] = &["password", "passwd", "secret", "api_key", "apikey", "access_token", "auth_token"];

/// `password = "…"`, `"client_secret": "…"`, `DB_PASSWORD=…`: a literal value assigned to a
/// secret-named key. Code reading a secret (`password: String`, `let password = read()`) and
/// placeholders (`$VAR`, `${…}`, `<…>`, `%…%`, `***`) do not count.
fn has_secret_assignment(line: &str) -> bool {
    let line = line.trim_start_matches(['+', '-', ' ', '\t']);
    let lower = line.to_ascii_lowercase();
    SECRET_KEYS.iter().any(|key| {
        lower.match_indices(key).any(|(i, _)| {
            let after_key = &line[i + key.len()..];
            // The rest of the identifier (`password_hash` stays a key), an optional closing quote.
            let ident_end = after_key.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')).unwrap_or(after_key.len());
            let mut rest = after_key[ident_end..].trim_start_matches(['"', '\'']);
            let spaced = rest.starts_with([' ', '\t']);
            rest = rest.trim_start();
            let Some(sep) = rest.chars().next().filter(|c| *c == '=' || *c == ':') else { return false };
            let value = rest[1..].trim();
            let placeholder = |v: &str| v.starts_with(['$', '{', '<', '%', '*']) || v.len() < 6;
            if let Some(q) = value.chars().next().filter(|c| *c == '"' || *c == '\'') {
                let inner = &value[1..];
                let lit = inner.split(q).next().unwrap_or("");
                return inner.contains(q) && !placeholder(lit);
            }
            // Unquoted: only `KEY=value` lines (dotenv, properties), never code.
            let word = value.split_whitespace().next().unwrap_or("");
            sep == '=' && !spaced && !value.contains('(') && !placeholder(word)
        })
    })
}

/// True when text contains a private key, a token in a known format (AWS, GitHub, OpenAI-style
/// `sk-`, Slack, GitLab) or a literal secret assignment.
pub fn contains_secret(text: &str) -> bool {
    contains_private_key(text)
        || has_token(text, "AKIA", 16, true)
        || ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"].iter().any(|p| has_token(text, p, 30, false))
        || has_token(text, "github_pat_", 20, false)
        || has_token(text, "sk-", 20, false)
        || ["xoxb-", "xoxp-", "xoxa-", "xoxr-", "xoxs-"].iter().any(|p| has_token(text, p, 10, false))
        || has_token(text, "glpat-", 20, false)
        || text.lines().any(has_secret_assignment)
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct FilteredPatch {
    pub text: String,
    /// Files kept, in diff order.
    pub files: Vec<String>,
    /// Files removed because they look like secrets.
    pub excluded: Vec<String>,
}

/// Path of a `diff --git a/x b/y` header (the `b/` side; quoted paths unquoted roughly).
fn header_path(header: &str) -> String {
    let rest = header.trim_start_matches("diff --git ").trim();
    let unquoted = rest.replace('"', "");
    match unquoted.rfind(" b/") {
        Some(i) => unquoted[i + 3..].to_string(),
        None => unquoted.trim_start_matches("a/").to_string(),
    }
}

/// Removes the sections of secret-looking files (by path, or containing a secret).
#[cfg(test)]
pub fn filter_patch(patch: &str) -> FilteredPatch {
    filter_patch_with(patch, |_| false)
}

/// `filter_patch`, also removing the files `also_secret` names (e.g. files handled by a filter
/// driver such as git-crypt, whose work tree content is the decrypted text).
pub fn filter_patch_with(patch: &str, also_secret: impl Fn(&str) -> bool) -> FilteredPatch {
    let mut out = FilteredPatch::default();
    let mut sections: Vec<(String, String)> = Vec::new();
    let mut preamble = String::new();
    for line in patch.split_inclusive('\n') {
        if line.starts_with("diff --git ") {
            sections.push((header_path(line), line.to_string()));
        } else if let Some((_, body)) = sections.last_mut() {
            body.push_str(line);
        } else {
            preamble.push_str(line);
        }
    }
    out.text.push_str(&preamble);
    for (path, body) in sections {
        if is_secret_path(&path) || also_secret(&path) || contains_secret(&body) {
            if !out.excluded.contains(&path) {
                out.excluded.push(path);
            }
            continue;
        }
        if !out.files.contains(&path) {
            out.files.push(path);
        }
        out.text.push_str(&body);
    }
    out
}

/// Note appended to prompts (and shown to the user) about the files left out.
pub fn excluded_note(excluded: &[String]) -> String {
    if excluded.is_empty() {
        return String::new();
    }
    format!(
        "\n\n(Not included because they may contain secrets: {})",
        excluded.join(", ")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_paths() {
        for p in [
            ".env", "app/.env.local", "config/prod.env", "certs/server.pem", "tls.key", "id_rsa", "home/id_ed25519_work",
            ".npmrc", "store.jks", "C:\\x\\cert.pfx", "deploy/credentials.json", "infra/terraform.tfvars",
            ".envrc", ".env-prod", "app/.env_local", "infra/terraform.tfstate", ".yarnrc.yml", "home/.docker/config.json",
            ".kube/config", "secrets.toml", "certs/ca.der", "a.p12", "b.keystore", ".netrc", ".pgpass",
        ] {
            assert!(is_secret_path(p), "{p}");
        }
        for p in [
            ".env.example", ".env.sample", ".env.template", "src/env.ts", "id_rsa.pub", "keyboard.rs", "docs/keys.md",
            "src/main.rs", "environment.yml", "config.json", "kube/config.go", ".yarnrc",
        ] {
            assert!(!is_secret_path(p), "{p}");
        }
    }

    #[test]
    fn secret_contents() {
        for text in [
            "aws_key = AKIAIOSFODNN7EXAMPLE",
            "token: ghp_0123456789abcdefghijABCDEFGHIJ012345",
            "github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
            "OPENAI=sk-proj-abcdefghijklmnopqrstuvwx",
            "slack xoxb-1234567890-abcdef",
            "glpat-abcdefghij0123456789",
            "+DB_PASSWORD=hunter2hunter2",
            "password = \"correct horse\"",
            "  \"client_secret\": \"0123456789abcdef\",",
            "spring.datasource.password=s3cr3tpass",
        ] {
            assert!(contains_secret(text), "{text}");
        }
        for text in [
            "fn check(password: String) -> bool",
            "let password = read_password();",
            "password=$DB_PASSWORD",
            "secret: ${VAULT_SECRET}",
            "password = \"\"",
            "password_hash = hash(input)",
            "task-runner and disk-usage are words",
            "AKIA is a prefix",
            "PASSWORD=<your password>",
        ] {
            assert!(!contains_secret(text), "{text}");
        }
    }

    #[test]
    fn filter_patch_with_drops_extra_paths_and_token_sections() {
        let patch = "diff --git a/crypt/db.yml b/crypt/db.yml\n+++ b/crypt/db.yml\n+user: x\n\
diff --git a/ci.yml b/ci.yml\n+++ b/ci.yml\n+  token: glpat-abcdefghij0123456789\n\
diff --git a/ok.rs b/ok.rs\n+++ b/ok.rs\n+fn main() {}\n";
        let f = filter_patch_with(patch, |p| p.starts_with("crypt/"));
        assert_eq!(f.files, vec!["ok.rs"]);
        assert_eq!(f.excluded, vec!["crypt/db.yml", "ci.yml"]);
    }

    const PATCH: &str = "diff --git a/src/a.rs b/src/a.rs\n--- a/src/a.rs\n+++ b/src/a.rs\n@@ -1 +1 @@\n-a\n+b\n\
diff --git a/.env b/.env\nnew file mode 100644\n--- /dev/null\n+++ b/.env\n@@ -0,0 +1 @@\n+TOKEN=abc\n\
diff --git a/notes.txt b/notes.txt\n--- a/notes.txt\n+++ b/notes.txt\n@@ -0,0 +1,3 @@\n+-----BEGIN OPENSSH PRIVATE KEY-----\n+xyz\n+-----END OPENSSH PRIVATE KEY-----\n";

    #[test]
    fn filter_patch_drops_secret_sections() {
        let f = filter_patch(PATCH);
        assert_eq!(f.files, vec!["src/a.rs"]);
        assert_eq!(f.excluded, vec![".env", "notes.txt"]);
        assert!(f.text.contains("+b"));
        assert!(!f.text.contains("TOKEN=abc"));
        assert!(!f.text.contains("PRIVATE KEY"));
    }

    #[test]
    fn filter_patch_keeps_plain_text_without_headers() {
        let f = filter_patch("just text\n");
        assert_eq!(f.text, "just text\n");
        assert!(f.files.is_empty() && f.excluded.is_empty());
    }

    #[test]
    fn excluded_note_lists_files() {
        assert_eq!(excluded_note(&[]), "");
        assert!(excluded_note(&[".env".into()]).contains(".env"));
    }
}
