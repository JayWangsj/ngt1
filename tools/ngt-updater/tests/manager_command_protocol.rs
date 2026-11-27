#![cfg(windows)]
use std::{
    fs,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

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
