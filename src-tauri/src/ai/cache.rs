use std::collections::HashMap;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

struct Entry {
    value: String,
    created: Instant,
}

static CACHE: OnceLock<Mutex<HashMap<u64, Entry>>> = OnceLock::new();
static LAST_REQ: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();

const TTL: Duration = Duration::from_secs(3600);
const MIN_GAP_MS: u128 = 500;

fn store() -> &'static Mutex<HashMap<u64, Entry>> {
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn hash(key: &str) -> u64 {
    let mut h = DefaultHasher::new();
    key.hash(&mut h);
    h.finish()
}

pub fn get(key: &str) -> Option<String> {
    let k = hash(key);
    let guard = crate::util::lock(store());
    guard.get(&k).and_then(|e| {
        if e.created.elapsed() < TTL { Some(e.value.clone()) } else { None }
    })
}

pub fn set(key: &str, value: String) {
    let mut guard = crate::util::lock(store());
    // Expired entries are never read again: drop them so the cache cannot grow without bound.
    guard.retain(|_, e| e.created.elapsed() < TTL);
    guard.insert(hash(key), Entry { value, created: Instant::now() });
}

pub fn check_rate_limit() -> Result<(), String> {
    let last_cell = LAST_REQ.get_or_init(|| Mutex::new(None));
    let mut last = crate::util::lock(last_cell);
    if let Some(t) = *last {
        let elapsed = t.elapsed().as_millis();
        if elapsed < MIN_GAP_MS {
            return Err(format!("Please wait {}ms before requesting another suggestion", MIN_GAP_MS - elapsed));
        }
    }
    *last = Some(Instant::now());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cache_roundtrip() {
        set("test_key", "hello".to_string());
        assert_eq!(get("test_key"), Some("hello".to_string()));
    }

    #[test]
    fn test_set_evicts_expired_entries() {
        let Some(old) = Instant::now().checked_sub(TTL + Duration::from_secs(1)) else { return };
        crate::util::lock(store()).insert(hash("expired_entry_test"), Entry { value: "x".into(), created: old });
        set("fresh_entry_test", "y".to_string());
        assert!(!crate::util::lock(store()).contains_key(&hash("expired_entry_test")));
        assert_eq!(get("fresh_entry_test"), Some("y".to_string()));
    }

    #[test]
    fn test_cache_miss() {
        assert_eq!(get("nonexistent_xyz_abc"), None);
    }
}
