//! Schlüsselbund des Systems (macOS Keychain, Windows Credential Manager) für Refresh- und Geräte-Tokens.

use keyring::Entry;

const SERVICE: &str = "org.clubforge.desktop";

/// Schlüssel wie `cf.refresh.<host>` oder `cf.pushgw.<hash>`; die Oberfläche darf nicht beliebige Einträge benennen.
pub fn valid_key(key: &str) -> bool {
    ["cf.refresh.", "cf.pending.", "cf.pushgw."].iter().any(|p| key.starts_with(p))
        && key.len() <= 120
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn entry(key: &str) -> Result<Entry, String> {
    if !valid_key(key) {
        return Err("invalid_key".into());
    }
    Entry::new(SERVICE, key).map_err(|e| e.to_string())
}

pub fn get(key: &str) -> Result<Option<String>, String> {
    match entry(key)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn set(key: &str, value: &str) -> Result<(), String> {
    entry(key)?.set_password(value).map_err(|e| e.to_string())
}

pub fn delete(key: &str) -> Result<(), String> {
    match entry(key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Der Schlüsselbund kann blockieren (Rückfrage des Systems); nie im Hauptfaden aufrufen.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

pub async fn get_async(key: String) -> Result<Option<String>, String> {
    blocking(move || get(&key)).await
}

pub async fn set_async(key: String, value: String) -> Result<(), String> {
    blocking(move || set(&key, &value)).await
}

pub async fn delete_async(key: String) -> Result<(), String> {
    blocking(move || delete(&key)).await
}

#[tauri::command]
pub async fn secret_get(key: String) -> Result<Option<String>, String> {
    get_async(key).await
}

#[tauri::command]
pub async fn secret_set(key: String, value: String) -> Result<(), String> {
    set_async(key, value).await
}

#[tauri::command]
pub async fn secret_delete(key: String) -> Result<(), String> {
    delete_async(key).await
}

#[cfg(test)]
mod tests {
    use super::valid_key;

    #[test]
    fn keys() {
        assert!(valid_key("cf.refresh.verein.example.org"));
        assert!(valid_key("cf.pushgw.0123abcd"));
        assert!(valid_key("cf.refresh.localhost_8080"));
        assert!(!valid_key(""));
        assert!(!valid_key("cf.refresh.host:8080"));
        assert!(!valid_key("cf/../x"));
        assert!(!valid_key("cf refresh"));
        assert!(!valid_key("ä"));
        assert!(!valid_key("andere.app"));
        assert!(!valid_key("cf.anderes"));
        assert!(!valid_key(&format!("cf.refresh.{}", "a".repeat(110))));
        assert!(valid_key(&format!("cf.refresh.{}", "a".repeat(109))));
    }
}
