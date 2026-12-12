use crate::diagnostics;
use fs2::FileExt;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

fn write_error(error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::StorageFull || error.raw_os_error() == Some(112) {
        "DISK_FULL".into()
    } else if error.kind() == std::io::ErrorKind::PermissionDenied {
        "DOCUMENTS_NOT_WRITABLE".into()
    } else {
        "DIAGNOSTIC_EXPORT_FAILED".into()
    }
}

fn regular(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            m.is_file() && m.file_attributes() & 0x400 == 0
        }
        #[cfg(not(windows))]
        {
            m.is_file() && !m.file_type().is_symlink()
        }
    })
}

fn safe_directory(directory: &Path) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|_| "DOCUMENTS_NOT_WRITABLE")?;
    for ancestor in directory.ancestors() {
        let m = fs::symlink_metadata(ancestor).map_err(|_| "REPORT_DIRECTORY_INVALID")?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if !m.is_dir() || m.file_attributes() & 0x400 != 0 {
                return Err("REPORT_DIRECTORY_INVALID".into());
            }
        }
        #[cfg(not(windows))]
        if !m.is_dir() || m.file_type().is_symlink() {
            return Err("REPORT_DIRECTORY_INVALID".into());
        }
    }
    Ok(())
}

fn valid_name(name: &str) -> bool {
    let Some(value) = name
        .strip_prefix("NGTManager-diagnostics-")
        .and_then(|s| s.strip_suffix(".txt"))
    else {
        return false;
    };
    // Timestamp plus a server-generated UUID. Never accept a path.
    value.is_ascii()
        && value.len() == 53
        && value.as_bytes()[16] == b'-'
        && value[..16]
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'T' | b'Z'))
        && value[17..].bytes().enumerate().all(|(i, b)| {
            if [8, 13, 18, 23].contains(&i) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

fn report_path(directory: &Path, name: &str) -> Result<PathBuf, String> {
    if !valid_name(name) {
        return Err("REPORT_ID_INVALID".into());
    }
    safe_directory(directory)?;
    let path = directory.join(name);
    if !regular(&path)
        || fs::metadata(&path).map_err(|_| "REPORT_UNAVAILABLE")?.len() > 15 * 1024 * 1024
    {
        return Err("REPORT_UNAVAILABLE".into());
    }
    Ok(path)
}

fn prune(directory: &Path, keep: &Path) -> Result<(), String> {
    let mut reports = Vec::new();
    for (index, entry) in fs::read_dir(directory)
        .map_err(|_| "REPORT_RETENTION_FAILED")?
        .enumerate()
    {
        if index >= 1024 {
            return Err("REPORT_RETENTION_FAILED".into());
        }
        let entry = entry.map_err(|_| "REPORT_RETENTION_FAILED")?;
        let path = entry.path();
        if valid_name(&entry.file_name().to_string_lossy()) && regular(&path) {
            let m = entry.metadata().map_err(|_| "REPORT_RETENTION_FAILED")?;
            reports.push((
                m.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                path,
                m.len(),
            ));
        }
    }
    reports.sort_by_key(|a| (std::cmp::Reverse(a.1 == keep), std::cmp::Reverse(a.0)));
    let mut bytes = 0u64;
    for (index, (time, path, size)) in reports.into_iter().enumerate() {
        bytes = bytes.saturating_add(size);
        if path != keep
            && (index >= 10
                || bytes > 50 * 1024 * 1024
                || time.elapsed().unwrap_or_default() > Duration::from_secs(14 * 86400))
        {
            fs::remove_file(path).map_err(|_| "REPORT_RETENTION_FAILED")?;
        }
    }
    Ok(())
}

fn save_in(root: &Path, directory: &Path, id: &str) -> Result<String, String> {
    let name = format!(
        "NGTManager-diagnostics-{}-{id}.txt",
        chrono::Utc::now().format("%Y%m%dT%H%M%SZ")
    );
    if !valid_name(&name) {
        return Err("REPORT_ID_INVALID".into());
    }
    safe_directory(directory)?;
    fs::create_dir_all(root.join("state")).map_err(|_| "REPORT_LOCK_UNAVAILABLE")?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("state/diagnostics-export.lock"))
        .map_err(|_| "REPORT_LOCK_UNAVAILABLE")?;
    lock.try_lock_exclusive()
        .map_err(|_| "REPORT_EXPORT_IN_PROGRESS")?;
    let temporary = directory.join(format!(".{name}.tmp"));
    let destination = directory.join(&name);
    let result = diagnostics::export_diagnostics(root, &temporary).map_err(write_error)
        .and_then(|_| {
            if destination.exists() { return Err("REPORT_ALREADY_EXISTS".into()); }
            fs::rename(&temporary, &destination).map_err(write_error)?;
            // A retention failure must not invalidate an already saved report.
            let retention = prune(directory, &destination).err();
            Ok(serde_json::json!({"reportId":name,"filename":name,"reportPath":destination,"generatedAt":chrono::Utc::now().to_rfc3339(),"retentionWarning":retention}).to_string())
        });
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(windows)]
pub fn save(root: &Path, id: &str) -> Result<String, String> {
    save_in(
        root,
        &crate::memory_sample::documents_path()?.join("NGTManager/diagnostics"),
        id,
    )
}

#[cfg(windows)]
pub fn reveal(name: &str) -> Result<String, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::{
        System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        UI::Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems},
    };
    let directory = crate::memory_sample::documents_path()?.join("NGTManager/diagnostics");
    let report = report_path(&directory, name)?;
    let path: Vec<u16> = report.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        let initialized = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32);
        if initialized < 0 {
            return Err("REPORT_REVEAL_FAILED".into());
        }
        let item = ILCreateFromPathW(path.as_ptr());
        let result = if item.is_null() {
            -1
        } else {
            let result = SHOpenFolderAndSelectItems(item, 0, std::ptr::null(), 0);
            ILFree(item);
            result
        };
        CoUninitialize();
        if result < 0 {
            return Err("REPORT_REVEAL_FAILED".into());
        }
    }
    Ok("Report folder opened.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retention_enforces_byte_and_age_limits_without_buffering_report_files() {
        let directory =
            std::env::temp_dir().join(format!("ngt-report-byte-limit-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let mut keep = PathBuf::new();
        for n in 0..5 {
            keep = directory.join(format!(
                "NGTManager-diagnostics-20261204T010000Z-00000000-0000-4000-8000-{n:012}.txt"
            ));
            let file = std::fs::File::create(&keep).unwrap();
            file.set_len(15 * 1024 * 1024).unwrap();
            if n == 0 {
                file.set_times(std::fs::FileTimes::new().set_modified(SystemTime::UNIX_EPOCH))
                    .unwrap();
            }
        }
        prune(&directory, &keep).unwrap();
        let bytes: u64 = fs::read_dir(&directory)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.metadata().unwrap().len())
            .sum();
        assert!(bytes <= 50 * 1024 * 1024);
        assert!(keep.exists());
        assert!(!directory
            .join(
                "NGTManager-diagnostics-20261204T010000Z-00000000-0000-4000-8000-000000000000.txt"
            )
            .exists());
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn retention_is_bounded_and_preserves_unrelated_files() {
        let directory =
            std::env::temp_dir().join(format!("ngt-report-retention-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let mut keep = PathBuf::new();
        for n in 0..12 {
            let name = format!(
                "NGTManager-diagnostics-20261204T010000Z-00000000-0000-4000-8000-{n:012}.txt"
            );
            keep = directory.join(name);
            fs::write(&keep, b"report").unwrap();
        }
        fs::write(directory.join("personal-notes.txt"), b"keep me").unwrap();
        prune(&directory, &keep).unwrap();
        assert!(keep.exists());
        assert!(directory.join("personal-notes.txt").exists());
        assert_eq!(
            fs::read_dir(&directory)
                .unwrap()
                .filter_map(Result::ok)
                .filter(|e| valid_name(&e.file_name().to_string_lossy()))
                .count(),
            10
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn simultaneous_export_is_rejected_without_leaving_partial_reports() {
        let root = std::env::temp_dir().join(format!("ngt-report-busy-{}", std::process::id()));
        fs::create_dir_all(root.join("state")).unwrap();
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(root.join("state/diagnostics-export.lock"))
            .unwrap();
        lock.try_lock_exclusive().unwrap();
        let directory = root.join("reports");
        assert_eq!(
            save_in(&root, &directory, "00000000-0000-4000-8000-000000000001").unwrap_err(),
            "REPORT_EXPORT_IN_PROGRESS"
        );
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 0);
        drop(lock);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_directory_junctions_before_creating_report_files() {
        let root = std::env::temp_dir().join(format!("ngt-report-junction-{}", std::process::id()));
        let target = root.join("target");
        let link = root.join("link");
        fs::create_dir_all(&target).unwrap();
        let output = std::process::Command::new("powershell.exe")
            .env("NGT_REPORT_TEST_LINK", &link)
            .env("NGT_REPORT_TEST_TARGET", &target)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "New-Item -ItemType Junction -Path $env:NGT_REPORT_TEST_LINK -Target $env:NGT_REPORT_TEST_TARGET | Out-Null",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(safe_directory(&link).is_err());
        fs::remove_dir(&link).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn saves_bounded_report_and_only_reveals_owned_names() {
        let root = std::env::temp_dir().join(format!("ngt-report-{}", std::process::id()));
        let directory = root.join("Documents with spaces 文档/NGTManager/diagnostics");
        let id = "00000000-0000-4000-8000-000000000001";
        let result: serde_json::Value =
            serde_json::from_str(&save_in(&root, &directory, id).unwrap()).unwrap();
        assert!(report_path(&directory, result["reportId"].as_str().unwrap()).is_ok());
        assert_eq!(
            Path::new(result["reportPath"].as_str().unwrap()),
            directory.join(result["reportId"].as_str().unwrap())
        );
        assert!(report_path(&directory, "../../secrets.txt").is_err());
        assert!(save_in(&root, &directory, "invalid/id").is_err());
        fs::remove_file(directory.join(result["reportId"].as_str().unwrap())).unwrap();
        assert_eq!(
            report_path(&directory, result["reportId"].as_str().unwrap()).unwrap_err(),
            "REPORT_UNAVAILABLE"
        );
        fs::remove_dir_all(root).unwrap();
    }
}
