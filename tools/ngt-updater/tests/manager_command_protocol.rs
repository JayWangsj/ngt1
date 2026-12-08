#![cfg(windows)]
use std::{
    fs,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

#[test]
fn setup_pid_is_published_as_a_complete_line_before_a_preflight_failure() {
    let root = std::env::temp_dir().join(format!("ngt-native-pid-protocol-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let path = root.join("NGTManager-setup-process-pid-protocol.pid");
    let output = Command::new(env!("CARGO_BIN_EXE_NGTManager"))
        .env("LOCALAPPDATA", &root)
        .arg("install")
        .arg(root.join("missing-package"))
        .args(["pid-protocol", "--process-id-file"])
        .arg(&path)
        .output()
        .unwrap();
    let record = fs::read_to_string(path).unwrap();
    assert!(record.ends_with('\n'), "Incomplete PID record: {record:?}");
    assert!(record.trim().parse::<u32>().unwrap() > 0);
    assert!(!output.status.success());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn diagnostic_commands_return_native_errors_through_the_web_protocol() {
    let root = std::env::temp_dir().join(format!("ngt-native-diagnostic-{}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let result = std::env::temp_dir().join(format!(
        "ngt-manager-command-{:08x}-0001-4000-8000-123456789abc.txt",
        std::process::id()
    ));
    for command in ["diagnose-save", "diagnose-reveal"] {
        let output = Command::new(env!("CARGO_BIN_EXE_NGTManager"))
            .env("LOCALAPPDATA", &root)
            .args([command, "invalid-id", "--result-file"])
            .arg(&result)
            .output()
            .unwrap();
        assert!(!output.status.success());
        let contents = fs::read_to_string(&result).unwrap();
        assert!(contents.starts_with("ERROR\n"), "{contents}");
        assert!(contents.contains("REPORT_ID_INVALID"), "{contents}");
        fs::remove_file(&result).unwrap();
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn actual_manager_accepts_web_result_file_and_preserves_existing_files() {
    let identity = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root = std::env::temp_dir().join(format!("ngt-native-protocol-{identity}"));
    fs::create_dir_all(root.join("tools")).unwrap();
    let executable = root.join("tools/NGTManager.exe");
    fs::copy(env!("CARGO_BIN_EXE_NGTManager"), &executable).unwrap();
    let result = std::env::temp_dir().join(format!(
        "ngt-manager-command-{:08x}-0000-4000-8000-123456789abc.txt",
        std::process::id()
    ));
    let output = Command::new(&executable)
        .args([
            "update-process",
            "12345678-1234-4234-8234-123456789abc",
            "--result-file",
        ])
        .arg(&result)
        .output()
        .unwrap();
    let contents =
        fs::read_to_string(&result).expect("actual manager must publish the web result protocol");
    assert!(
        contents.starts_with("SUCCESS\n"),
        "{contents} {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(contents.contains("\"active\":false"));
    assert!(output.status.success());
    let rejected = Command::new(&executable)
        .args([
            "update-process",
            "12345678-1234-4234-8234-123456789abc",
            "--result-file",
        ])
        .arg(&result)
        .output()
        .unwrap();
    assert!(!rejected.status.success());
    assert_eq!(fs::read_to_string(&result).unwrap(), contents);
    fs::remove_file(result).unwrap();
    fs::remove_dir_all(root).unwrap();
}
