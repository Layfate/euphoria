//! Encryption for secrets.bin: Windows DPAPI, tied to the signed-in Windows user.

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

#[cfg(not(windows))]
mod imp {
    pub fn encrypt(_: &[u8]) -> Option<Vec<u8>> {
        None
    }
    pub fn decrypt(_: &[u8]) -> Option<Vec<u8>> {
        None
    }
    pub fn available() -> bool {
        false
    }
}

pub use imp::{available, decrypt, encrypt};

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn round_trip() {
        let enc = super::encrypt(b"{\"k\":\"v\"}").unwrap();
        assert_ne!(enc, b"{\"k\":\"v\"}");
        assert_eq!(super::decrypt(&enc).unwrap(), b"{\"k\":\"v\"}");
        assert!(super::decrypt(b"v10garbage").is_none());
    }
}
