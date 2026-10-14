//! TLS certificates the user chose to trust for a host (self-signed / private CA servers),
//! pinned by SHA-256 fingerprint in `trusted_certificates.json`. Kept out of `settings.json`:
//! the UI saves settings from its own snapshot and would drop a pin added during an operation.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CertPin {
    pub host: String,
    pub fingerprint: String,
}

pub fn default_path() -> Option<PathBuf> {
    crate::settings_manager::config_file("trusted_certificates.json").ok()
}

/// `AB:CD:…` SHA-256 of the DER certificate, as browsers show it.
pub fn fingerprint(der: &[u8]) -> String {
    Sha256::digest(der).iter().map(|b| format!("{:02X}", b)).collect::<Vec<_>>().join(":")
}

fn load(path: &Path) -> Vec<CertPin> {
    std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// Key a pin is stored under: `host:port` (`[v6]:port`), so a pin for one port says nothing
/// about another service on the same host.
pub fn pin_host(host: &str, port: u16) -> String {
    let host = host.to_ascii_lowercase();
    if host.contains(':') {
        format!("[{}]:{}", host, port)
    } else {
        format!("{}:{}", host, port)
    }
}

/// Pins written before ports were recorded (`git.example`) apply to port 443 only.
fn pin_applies(pin: &CertPin, host: &str, port: u16) -> bool {
    let key = pin.host.to_ascii_lowercase();
    let has_port = key
        .rsplit_once(':')
        .is_some_and(|(h, p)| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) && (!h.contains(':') || h.starts_with('[')));
    if has_port {
        key == pin_host(host, port)
    } else {
        port == 443 && key == host.to_ascii_lowercase()
    }
}

/// What a presented certificate means for a host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PinDecision {
    /// The user trusted this exact certificate for this host and port.
    Pinned,
    /// The host has pins but not this certificate: refuse it. Leaving it to libgit2 is not
    /// safe: once a pinned certificate was accepted, WinHTTP retries with certificate errors
    /// ignored, and the next certificate would pass unchecked.
    Mismatch,
    /// No pin: system validation decides.
    Unpinned,
}

pub fn decide(pins: &[CertPin], host: &str, port: u16, fingerprint: &str) -> PinDecision {
    let mut any = false;
    for pin in pins.iter().filter(|p| pin_applies(p, host, port)) {
        if pin.fingerprint.eq_ignore_ascii_case(fingerprint) {
            return PinDecision::Pinned;
        }
        any = true;
    }
    if any {
        PinDecision::Mismatch
    } else {
        PinDecision::Unpinned
    }
}

pub fn decision(path: &Path, host: &str, port: u16, fingerprint: &str) -> PinDecision {
    decide(&load(path), host, port, fingerprint)
}

/// Adds a pin for `host` (a `pin_host` key). A host may have several (servers behind a load
/// balancer).
pub fn add(path: &Path, host: &str, fingerprint: &str) -> Result<(), String> {
    let lock = crate::settings_manager::file_lock(path);
    let _guard = crate::util::lock(&lock);
    let mut pins = load(path);
    if !pins.iter().any(|p| p.host.eq_ignore_ascii_case(host) && p.fingerprint.eq_ignore_ascii_case(fingerprint)) {
        pins.push(CertPin { host: host.to_ascii_lowercase(), fingerprint: fingerprint.to_string() });
    }
    let json = serde_json::to_string_pretty(&pins).map_err(|e| e.to_string())?;
    crate::settings_manager::write_atomic_locked(path, &json)
}

// ── Minimal X.509 reading (subject and issuer names for the prompt) ─────────

fn der(input: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    let (&tag, rest) = input.split_first()?;
    let (&first, rest) = rest.split_first()?;
    let (len, rest) = if first < 0x80 {
        (first as usize, rest)
    } else {
        let n = (first & 0x7f) as usize;
        if n == 0 || n > 4 || rest.len() < n {
            return None;
        }
        (rest[..n].iter().fold(0usize, |acc, b| (acc << 8) | *b as usize), &rest[n..])
    };
    (rest.len() >= len).then(|| (tag, &rest[..len], &rest[len..]))
}

fn name_to_string(mut name: &[u8]) -> Option<String> {
    let mut parts = Vec::new();
    while let Some((0x31, set, rest)) = der(name) {
        name = rest;
        let Some((0x30, attr, _)) = der(set) else { continue };
        let Some((0x06, oid, rest)) = der(attr) else { continue };
        let Some((tag, value, _)) = der(rest) else { continue };
        let label = match oid {
            [0x55, 0x04, 0x03] => "CN",
            [0x55, 0x04, 0x0a] => "O",
            [0x55, 0x04, 0x0b] => "OU",
            [0x55, 0x04, 0x06] => "C",
            _ => continue,
        };
        let text = if tag == 0x1e {
            let units: Vec<u16> = value.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
            String::from_utf16_lossy(&units)
        } else {
            String::from_utf8_lossy(value).into_owned()
        };
        parts.push(format!("{}={}", label, text));
    }
    (!parts.is_empty()).then(|| parts.join(", "))
}

/// (subject, issuer) of a DER certificate, when readable.
pub fn subject_and_issuer(cert: &[u8]) -> (Option<String>, Option<String>) {
    let parse = || -> Option<(Option<String>, Option<String>)> {
        let (_, certificate, _) = der(cert)?;
        let (_, tbs, _) = der(certificate)?;
        let mut rest = tbs;
        let mut fields = Vec::new();
        while let Some((tag, content, next)) = der(rest) {
            if tag != 0xa0 {
                fields.push(content);
            }
            rest = next;
        }
        // serialNumber, signature, issuer, validity, subject
        Some((fields.get(4).and_then(|n| name_to_string(n)), fields.get(2).and_then(|n| name_to_string(n))))
    };
    parse().unwrap_or((None, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tlv(tag: u8, content: &[u8]) -> Vec<u8> {
        let mut out = vec![tag];
        if content.len() < 0x80 {
            out.push(content.len() as u8);
        } else {
            out.push(0x82);
            out.extend_from_slice(&(content.len() as u16).to_be_bytes());
        }
        out.extend_from_slice(content);
        out
    }

    fn name(cn: &str, org: &str) -> Vec<u8> {
        let rdn = |oid: &[u8], v: &str| tlv(0x31, &tlv(0x30, &[tlv(0x06, oid), tlv(0x0c, v.as_bytes())].concat()));
        tlv(0x30, &[rdn(&[0x55, 0x04, 0x03], cn), rdn(&[0x55, 0x04, 0x0a], org)].concat())
    }

    #[test]
    fn reads_subject_and_issuer() {
        let tbs = tlv(0x30, &[
            tlv(0xa0, &tlv(0x02, &[2])),
            tlv(0x02, &[1, 2, 3]),
            tlv(0x30, &tlv(0x06, &[0x2a, 0x86, 0x48])),
            name("Corp Root CA", "Corp"),
            tlv(0x30, &[tlv(0x17, b"240101000000Z"), tlv(0x17, b"340101000000Z")].concat()),
            name("git.corp.example", "Corp"),
            tlv(0x30, &[0u8; 200]),
        ].concat());
        let cert = tlv(0x30, &[tbs, tlv(0x30, &[]), tlv(0x03, &[0])].concat());
        let (subject, issuer) = subject_and_issuer(&cert);
        assert_eq!(subject.as_deref(), Some("CN=git.corp.example, O=Corp"));
        assert_eq!(issuer.as_deref(), Some("CN=Corp Root CA, O=Corp"));
        assert_eq!(subject_and_issuer(b"garbage"), (None, None));
    }

    #[test]
    fn pin_store_matches_host_port_and_fingerprint() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("trusted_certificates.json");
        let fp = fingerprint(b"cert-one");
        assert_eq!(fp.len(), 32 * 3 - 1);
        assert_eq!(decision(&path, "git.example", 443, &fp), PinDecision::Unpinned);
        add(&path, &pin_host("Git.Example", 443), &fp).unwrap();
        add(&path, &pin_host("git.example", 443), &fp).unwrap();
        assert_eq!(load(&path).len(), 1);
        assert_eq!(decision(&path, "git.example", 443, &fp), PinDecision::Pinned);
        assert_eq!(decision(&path, "GIT.example", 443, &fp.to_lowercase()), PinDecision::Pinned);
        // Another certificate for a pinned host is refused, never left to libgit2.
        assert_eq!(decision(&path, "git.example", 443, &fingerprint(b"cert-two")), PinDecision::Mismatch);
        // Pins are per host and port.
        assert_eq!(decision(&path, "other.example", 443, &fp), PinDecision::Unpinned);
        assert_eq!(decision(&path, "git.example", 8443, &fp), PinDecision::Unpinned);
    }

    #[test]
    fn legacy_and_ipv6_pins() {
        let legacy = CertPin { host: "git.example".into(), fingerprint: "AA".into() };
        let v6 = CertPin { host: pin_host("::1", 8443), fingerprint: "BB".into() };
        assert_eq!(v6.host, "[::1]:8443");
        let pins = vec![legacy, v6];
        assert_eq!(decide(&pins, "git.example", 443, "aa"), PinDecision::Pinned);
        assert_eq!(decide(&pins, "git.example", 8443, "aa"), PinDecision::Unpinned);
        assert_eq!(decide(&pins, "::1", 8443, "BB"), PinDecision::Pinned);
        assert_eq!(decide(&pins, "::1", 8443, "CC"), PinDecision::Mismatch);
        assert_eq!(decide(&pins, "::1", 443, "BB"), PinDecision::Unpinned);
    }
}
