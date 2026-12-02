use sha2::{Digest, Sha256};
use std::path::Path;

#[cfg(windows)]
pub struct WindowsMutex(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl WindowsMutex {
    pub fn acquire(install_root: &Path) -> Result<Self, String> {
        use windows_sys::Win32::Foundation::{WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT};
        use windows_sys::Win32::System::Threading::{CreateMutexW, WaitForSingleObject};
        let name: Vec<u16> = update_mutex_name(install_root)?
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
        if handle.is_null() {
            return Err("Unable to create the update mutex.".to_owned());
        }
        let result = unsafe { WaitForSingleObject(handle, 15_000) };
        if result != WAIT_OBJECT_0 && result != WAIT_ABANDONED {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(handle);
            }
            return Err(if result == WAIT_TIMEOUT {
                "Timed out waiting for the update mutex after 15 seconds."
            } else {
                "Unable to acquire the update mutex."
            }
            .to_owned());
        }
        Ok(Self(handle))
    }
}

pub fn update_mutex_name(install_root: &Path) -> Result<String, String> {
    let path = std::fs::canonicalize(install_root).map_err(|error| error.to_string())?;
    let identity = normalize_mutex_root(&path.to_string_lossy());
    Ok(format!(
        "Global\\NGTStudioUpdate-{:x}",
        Sha256::digest(identity.as_bytes())
    ))
}

pub fn normalize_mutex_root(path: &str) -> String {
    let mut root = path.replace('/', "\\");
    if root
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("\\\\?\\UNC\\"))
    {
        root = format!("\\\\{}", &root[8..]);
    } else if root
        .get(..4)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("\\\\?\\"))
    {
        root = root[4..].to_owned();
    }
    root.trim_end_matches('\\').to_lowercase()
}

#[cfg(windows)]
impl Drop for WindowsMutex {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::System::Threading::ReleaseMutex(self.0);
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
