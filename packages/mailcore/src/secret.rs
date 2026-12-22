//! Protects secrets (refresh tokens) before they are written to disk.
//! Windows: DPAPI, so only this Windows user on this PC can read them.
//! Other systems: NOT protected (development only), marked with "plain:".
use base64::{engine::general_purpose::STANDARD, Engine};

#[cfg(windows)]
mod imp {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};

    fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
    }

    fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        let v = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec() };
        unsafe { LocalFree(out.pbData as _) };
        v
    }

    pub fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
        let input = blob(data);
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
        let ok = unsafe { CryptProtectData(&input, null(), null(), null(), null(), 0, &mut out) };
        if ok == 0 {
            return Err("Windows could not protect the token".into());
        }
        Ok(take(out))
    }

    pub fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
        let input = blob(data);
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
        let ok = unsafe { CryptUnprotectData(&input, null_mut(), null(), null(), null(), 0, &mut out) };
        if ok == 0 {
            return Err("Windows could not unprotect the token".into());
        }
        Ok(take(out))
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
        Ok(data.to_vec())
    }
    pub fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
        Ok(data.to_vec())
    }
}

pub fn protect_str(s: &str) -> Result<String, String> {
    Ok(STANDARD.encode(imp::protect(s.as_bytes())?))
}

pub fn unprotect_str(s: &str) -> Result<String, String> {
    let bytes = STANDARD.decode(s).map_err(|e| e.to_string())?;
    String::from_utf8(imp::unprotect(&bytes)?).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let p = protect_str("refresh-token-123").unwrap();
        assert_eq!(unprotect_str(&p).unwrap(), "refresh-token-123");
    }
}
