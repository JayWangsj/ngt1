#![cfg(windows)]

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

struct Installation(PathBuf);
impl Installation {
    fn new() -> Self {
        let parent = std::env::temp_dir().join(format!(
            "ngt update history {}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(parent.join("NGTManager/state/update-history")).unwrap();
        Self(parent)
    }
    fn root(&self) -> PathBuf {
        self.0.join("NGTManager")
    }
}
impl Drop for Installation {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn windows_manager_accepts_only_a_matching_archived_supersession() {
    for (previous_status, forged) in [
        ("failed", false),
        ("failed", true),
        ("complete", false),
        ("complete", true),
    ] {
        let fixture = Installation::new();
        let root = fixture.root();
        let release = root.join("releases/v2.0.27");
        fs::create_dir_all(&release).unwrap();
        fs::write(release.join("application.bin"), b"release").unwrap();
        let commit = "a".repeat(40);
        fs::write(release.join("studio-release.json"), json!({"version":"2.0.27","commit":commit,"files":{"application.bin":format!("{:x}",Sha256::digest(b"release"))}}).to_string()).unwrap();
        fs::write(root.join("state/studio.json"), json!({"formatVersion":1,"installRoot":root,"activeRelease":release,"dataRoot":root.join("data"),"version":"2.0.27","repository":"JayWangsj/ngt1","maintenance":false}).to_string()).unwrap();
        let old = "00000000-0000-4000-8000-000000000001";
        let snapshot = json!({"status":{"status":previous_status,"updateId":old,"previousVersion":"2.0.25"},"lock":null});
        fs::write(root.join("state/transaction.json"),json!({"formatVersion":3,"operationId":"repair","operation":"repair","stage":"committed","candidateRelease":release,"previousUpdate":snapshot}).to_string()).unwrap();
        fs::write(
            root.join("state/update-history/repair.json"),
            snapshot.to_string(),
        )
        .unwrap();
        fs::write(root.join("state/update-status.json"),json!({
            "status":"superseded","stage":"complete","operation":"manual-install",
            "updateId":old,"previousUpdateId":old,"previousStatus":previous_status,
            "manualInstallId":if forged {"different-repair"} else {"repair"},
            "previousVersion":"2.0.25","targetVersion":"2.0.27","currentVersion":"2.0.27","actualVersion":"2.0.27","buildCommit":commit,
            "executorAlive":false,"manualReview":false,"createdAt":null,"updatedAt":"2026-12-01T10:00:00Z",
            "message":"The previous update task was superseded by a verified installation."
        }).to_string()).unwrap();
        let result = Command::new(env!("CARGO_BIN_EXE_NGTManager"))
            .env("LOCALAPPDATA", &fixture.0)
            .args([
                "reserve-update",
                "00000000-0000-4000-8000-000000000002",
                "2.0.28",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        assert_eq!(
            result.status.success(),
            !forged,
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let status: Value =
            serde_json::from_slice(&fs::read(root.join("state/update-status.json")).unwrap())
                .unwrap();
        assert_eq!(
            status["status"],
            if forged { "superseded" } else { "starting" }
        );
        assert_eq!(root.join("state/update.lock").exists(), !forged);
    }
}

#[test]
fn windows_updater_and_manager_share_the_same_cross_process_mutex() {
    let fixture = Installation::new();
    let root = fixture.root();
    let ready = fixture.0.join("ready");
    let result = fixture.0.join("result");
    let mut child = Command::new(env!("CARGO_BIN_EXE_NGTUpdater"))
        .arg("--hold-update-mutex")
        .arg(&root)
        .arg(&ready)
        .arg(&result)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !ready.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(ready.exists(), "updater did not acquire the update mutex");
    let (sender, receiver) = std::sync::mpsc::channel();
    let acquire = std::thread::spawn(move || {
        let _guard = ngt_updater::update_mutex::WindowsMutex::acquire(&root).unwrap();
        sender.send(()).unwrap();
    });
    assert!(receiver.recv_timeout(Duration::from_millis(150)).is_err());
    drop(child.stdin.take());
    assert!(child.wait().unwrap().success());
    receiver.recv_timeout(Duration::from_secs(3)).unwrap();
    acquire.join().unwrap();
    assert!(fs::read_to_string(result).unwrap().starts_with("SUCCESS"));
}
