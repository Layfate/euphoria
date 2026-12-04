//! Encryption for secrets.bin: Windows DPAPI (tied to the Windows user), or a key kept in the
//! macOS Keychain / Linux Secret Service.

#[cfg(windows)]
mod imp {
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};

    const ENTROPY: &[u8] = b"euphoria-secrets-v1";

    fn blob(b: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB { cbData: b.len() as u32, pbData: b.as_ptr() as *mut u8 }
    }

    unsafe fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData as _);
        v
    }

    pub fn encrypt(data: &[u8]) -> Option<Vec<u8>> {
        let input = blob(data);
        let entropy = blob(ENTROPY);
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
        let ok = unsafe { CryptProtectData(&input, std::ptr::null(), &entropy, null_mut(), null_mut(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) };
        (ok != 0).then(|| unsafe { take(out) })
    }

    pub fn decrypt(data: &[u8]) -> Option<Vec<u8>> {
        let input = blob(data);
        let entropy = blob(ENTROPY);
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
        let ok = unsafe { CryptUnprotectData(&input, null_mut(), &entropy, null_mut(), null_mut(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) };
        (ok != 0).then(|| unsafe { take(out) })
    }

    pub fn available() -> bool {
        true
    }
}

/// macOS and Linux: a random key lives in the system keychain (macOS Keychain, or the
/// Secret Service on Linux) and seals secrets.bin with ChaCha20-Poly1305.
#[cfg(not(windows))]
mod imp {
    use chacha20poly1305::aead::{Aead, KeyInit};
    use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
    use std::sync::Mutex;

    const MAGIC: &[u8] = b"EUK1";
    static KEY: Mutex<Option<[u8; 32]>> = Mutex::new(None);

    #[cfg(not(test))]
    fn load_key() -> Option<[u8; 32]> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use keyring::{Entry, Error};
        let entry = Entry::new("Euphoria", "secrets-key").ok()?;
        match entry.get_password() {
            Ok(b64) => STANDARD.decode(b64.trim()).ok()?.try_into().ok(),
            // only a missing entry makes a new key; any other error means "unavailable", so an
            // existing secrets.bin is never orphaned by a keychain hiccup
            Err(Error::NoEntry) => {
                let key: [u8; 32] = std::array::from_fn(|_| fastrand::u8(..));
                entry.set_password(&STANDARD.encode(key)).ok()?;
                Some(key)
            }
            Err(_) => None,
        }
    }

    /// Tests never touch the real keychain.
    #[cfg(test)]
    fn load_key() -> Option<[u8; 32]> {
        Some([7u8; 32])
    }

    fn key() -> Option<[u8; 32]> {
        let mut g = KEY.lock().unwrap();
        if g.is_none() {
            *g = load_key();
        }
        *g
    }

    pub fn encrypt(data: &[u8]) -> Option<Vec<u8>> {
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&key()?));
        let nonce: [u8; 12] = std::array::from_fn(|_| fastrand::u8(..));
        let ct = cipher.encrypt(Nonce::from_slice(&nonce), data).ok()?;
        Some([MAGIC, &nonce, &ct].concat())
    }

    pub fn decrypt(data: &[u8]) -> Option<Vec<u8>> {
        let rest = data.strip_prefix(MAGIC)?;
        if rest.len() < 12 {
            return None;
        }
        let (nonce, ct) = rest.split_at(12);
        ChaCha20Poly1305::new(Key::from_slice(&key()?)).decrypt(Nonce::from_slice(nonce), ct).ok()
    }

    pub fn available() -> bool {
        key().is_some()
    }
}

pub use imp::{available, decrypt, encrypt};

#[cfg(test)]
mod tests {
    #[test]
    fn round_trip() {
        let enc = super::encrypt(b"{\"k\":\"v\"}").unwrap();
        assert_ne!(enc, b"{\"k\":\"v\"}");
        assert_eq!(super::decrypt(&enc).unwrap(), b"{\"k\":\"v\"}");
        assert!(super::decrypt(b"v10garbage").is_none());
    }
}
