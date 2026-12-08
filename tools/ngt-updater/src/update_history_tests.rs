use super::*;
use serde_json::{json, Value};

const OLD_ID: &str = "00000000-0000-4000-8000-000000000001";
const NEXT_ID: &str = "00000000-0000-4000-8000-000000000002";

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = tests::create_test_install("2.0.27");
        atomic_write(&update_status_path(&root), &serde_json::to_vec(&json!({
            "status":"failed", "stage":"recovery", "recoveryStatus":"failed",
            "updateId":OLD_ID, "targetVersion":"2.0.26", "previousVersion":"2.0.25",
            "manualReview":true, "message":"original failure", "createdAt":"2026-11-24T09:00:00Z"
        })).unwrap()).unwrap();
        atomic_write(
            &update_lock_path(&root),
            &serde_json::to_vec(&json!({"updateId":OLD_ID})).unwrap(),
        )
        .unwrap();
        let config = read_config(&root).unwrap().unwrap();
        let mut transaction = create_transaction(
            &root,
            Operation::Repair,
            "manual-repair".to_owned(),
            Some(config.clone()),
            PostgresDirectoryState::Initialized,
        )
        .unwrap();
        transaction.previous_update = capture_previous_update(&root).unwrap();
        transaction.candidate_release = Some(config.active_release);
        transaction.stage = Stage::Committed;
        write_transaction(&root, &transaction).unwrap();
        Self(root)
    }
    fn status(&self) -> Value {
        read_update_value(&update_status_path(&self.0)).unwrap()
    }
    fn transaction(&self) -> Transaction {
        read_transaction(&self.0).unwrap()
    }
    fn change_transaction(&self, change: impl FnOnce(&mut Transaction)) {
        let mut transaction = self.transaction();
        change(&mut transaction);
        write_transaction(&self.0, &transaction).unwrap();
    }
    fn change_status(&self, change: impl FnOnce(&mut Value)) {
        let mut status = self.status();
        change(&mut status);
        atomic_write(
            &update_status_path(&self.0),
            &serde_json::to_vec(&status).unwrap(),
        )
        .unwrap();
    }
    fn reconcile(&self) -> Result<(), String> {
        self.with_health(
            json!({"status":"ok","currentVersion":"2.0.27","buildCommit":"a".repeat(40)}),
            |url| reconcile_previous_update_at(&self.0, url),
        )
    }
    fn with_health<T>(&self, body: Value, action: impl FnOnce(&str) -> T) -> T {
        use std::net::TcpListener;
        use std::sync::atomic::{AtomicBool, Ordering};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/api/health", listener.local_addr().unwrap());
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let server = thread::spawn(move || {
            while !stopped.load(Ordering::SeqCst) {
                if let Ok((mut stream, _)) = listener.accept() {
                    // Windows inherits the listener's nonblocking mode on accepted sockets.
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let mut request = Vec::new();
                    let mut buffer = [0; 1024];
                    while !request.windows(4).any(|bytes| bytes == b"\r\n\r\n") {
                        let count = stream.read(&mut buffer).unwrap();
                        assert!(count > 0, "health request ended before its headers");
                        request.extend_from_slice(&buffer[..count]);
                    }
                    let body = body.to_string();
                    let response = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
                    stream.write_all(response.as_bytes()).unwrap();
                } else {
                    thread::sleep(Duration::from_millis(5));
                }
            }
        });
        let result = action(&url);
        stop.store(true, Ordering::SeqCst);
        server.join().unwrap();
        result
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn update_history_replaces_failed_recovery_and_allows_the_next_update() {
    let fixture = Fixture::new();
    let previous = fixture.status();
    ensure_update_operation(&fixture.0, "install", None).unwrap();
    assert_eq!(fixture.status(), previous);
    fixture.reconcile().unwrap();
    assert_eq!(fixture.status()["status"], "superseded");
    assert_eq!(fixture.status()["previousUpdateId"], OLD_ID);
    assert_eq!(fixture.status()["manualReview"], false);
    assert!(!update_lock_path(&fixture.0).exists());
    let history =
        read_update_value(&update_history_path(&fixture.0, &fixture.transaction()).unwrap())
            .unwrap();
    assert_eq!(history["status"], previous);
    let settled = fixture.status();
    fixture.reconcile().unwrap();
    assert_eq!(fixture.status(), settled);
    reserve_online_update(&fixture.0, NEXT_ID, "2.0.28").unwrap();
    assert!(fixture.reconcile().is_err());
    assert_eq!(fixture.status()["updateId"], NEXT_ID);
    assert_eq!(
        read_update_value(&update_lock_path(&fixture.0)).unwrap()["updateId"],
        NEXT_ID
    );
}

#[test]
fn update_history_resumes_after_status_write_before_lock_cleanup() {
    let fixture = Fixture::new();
    let lock = fixture.transaction().previous_update.unwrap().lock.unwrap();
    fixture.reconcile().unwrap();
    atomic_write(
        &update_lock_path(&fixture.0),
        &serde_json::to_vec(&lock).unwrap(),
    )
    .unwrap();
    fixture.reconcile().unwrap();
    assert!(!update_lock_path(&fixture.0).exists());
}

#[test]
fn update_history_keeps_subsequent_repairs_updateable_and_avoids_rechecking_settled_tasks() {
    let fixture = Fixture::new();
    fixture.reconcile().unwrap();
    // A settled task needs no additional HTTP check on subsequent starts.
    reconcile_previous_update_at(&fixture.0, "http://127.0.0.1:1/api/health").unwrap();
    let previous = capture_previous_update(&fixture.0).unwrap().unwrap();
    fixture.change_transaction(|transaction| {
        transaction.operation_id = "second-repair".to_owned();
        transaction.previous_update = Some(previous);
    });
    fixture.reconcile().unwrap();
    assert_eq!(fixture.status()["previousStatus"], "failed");
    assert_eq!(fixture.status()["previousUpdateId"], OLD_ID);
    reserve_online_update(&fixture.0, NEXT_ID, "2.0.28").unwrap();
}

#[test]
fn update_history_rejects_unsafe_history_identities_and_forged_supersession() {
    let fixture = Fixture::new();
    let mut transaction = fixture.transaction();
    transaction.operation_id = "../outside".to_owned();
    fs::write(
        fixture.0.join("state/transaction.json"),
        serde_json::to_vec(&transaction).unwrap(),
    )
    .unwrap();
    assert!(fixture.reconcile().is_err());
    assert_eq!(fixture.status()["status"], "failed");
    let fixture = Fixture::new();
    fixture.reconcile().unwrap();
    fixture.change_status(|status| status["manualInstallId"] = json!("different-install"));
    assert!(reserve_online_update(&fixture.0, NEXT_ID, "2.0.28").is_err());
}

#[test]
fn update_history_requires_a_committed_matching_available_installation() {
    for case in 0..6 {
        let fixture = Fixture::new();
        match case {
            0 => fixture.change_transaction(|t| t.stage = Stage::Failed),
            1 => fixture.change_transaction(|t| t.failure = Some("failed".to_owned())),
            2 => fixture.change_transaction(|t| t.candidate_release = None),
            3 => fixture.change_transaction(|t| t.operation = Operation::Uninstall),
            4 => {
                let mut config = read_config(&fixture.0).unwrap().unwrap();
                config.maintenance = true;
                write_config(&fixture.0, &config).unwrap();
            }
            _ => fs::write(fixture.0.join("state/update-maintenance.json"), b"{}").unwrap(),
        }
        assert!(fixture.reconcile().is_err(), "case {case}");
        assert_eq!(fixture.status()["status"], "failed");
        assert!(update_lock_path(&fixture.0).exists());
    }
}

#[test]
fn update_history_requires_database_health_version_commit_and_file_integrity() {
    for body in [
        json!({"status":"unavailable"}),
        json!({"status":"ok","currentVersion":"2.0.26","buildCommit":"a".repeat(40)}),
        json!({"status":"ok","currentVersion":"2.0.27","buildCommit":"b".repeat(40)}),
    ] {
        let fixture = Fixture::new();
        assert!(fixture
            .with_health(body, |url| reconcile_previous_update_at(&fixture.0, url))
            .is_err());
        assert_eq!(fixture.status()["status"], "failed");
    }
    let fixture = Fixture::new();
    fs::write(
        fixture.0.join("releases/v2.0.27/application.bin"),
        b"corrupt",
    )
    .unwrap();
    assert!(fixture.reconcile().is_err());
    assert_eq!(fixture.status()["status"], "failed");
}

#[test]
fn update_history_does_not_replace_changed_status_or_foreign_locks() {
    let fixture = Fixture::new();
    fixture.change_status(|s| s["message"] = json!("changed by another writer"));
    assert!(fixture.reconcile().is_err());
    assert_eq!(fixture.status()["message"], "changed by another writer");
    let fixture = Fixture::new();
    fs::write(
        update_lock_path(&fixture.0),
        json!({"updateId":NEXT_ID}).to_string(),
    )
    .unwrap();
    assert!(fixture.reconcile().is_err());
    assert!(capture_previous_update(&fixture.0).is_err());
    assert_eq!(
        read_update_value(&update_lock_path(&fixture.0)).unwrap()["updateId"],
        NEXT_ID
    );
}

#[test]
fn update_history_preserves_failure_if_archiving_fails_or_conflicts() {
    for conflict in [false, true] {
        let fixture = Fixture::new();
        if conflict {
            let path = update_history_path(&fixture.0, &fixture.transaction()).unwrap();
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"{}").unwrap();
        } else {
            fs::write(fixture.0.join("state/update-history"), b"blocked").unwrap();
        }
        assert!(fixture.reconcile().is_err());
        assert_eq!(fixture.status()["status"], "failed");
        assert!(update_lock_path(&fixture.0).exists());
    }
}

#[test]
fn update_history_does_not_override_a_live_executor() {
    let fixture = Fixture::new();
    let path = fixture
        .0
        .join(format!("state/update-process-{OLD_ID}.lock"));
    let lease = OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .open(&path)
        .unwrap();
    lease.try_lock_exclusive().unwrap();
    assert!(capture_previous_update(&fixture.0).is_err());
    assert!(fixture.reconcile().is_err());
    assert_eq!(fixture.status()["status"], "failed");
    drop(lease);
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(capture_previous_update(&fixture.0).is_err());
    assert!(fixture.reconcile().is_err());
    fs::remove_dir(&path).unwrap();
    fixture.reconcile().unwrap();
}

#[test]
fn update_history_keeps_legacy_transactions_without_evidence_unchanged() {
    let fixture = Fixture::new();
    let mut legacy = serde_json::to_value(fixture.transaction()).unwrap();
    legacy.as_object_mut().unwrap().remove("previousUpdate");
    let legacy: Transaction = serde_json::from_value(legacy).unwrap();
    write_transaction(&fixture.0, &legacy).unwrap();
    fixture.reconcile().unwrap();
    assert_eq!(fixture.status()["status"], "failed");
    fixture.change_status(|s| {
        s["status"] = json!("superseded");
        s["manualReview"] = json!(false);
    });
    assert!(reserve_online_update(&fixture.0, NEXT_ID, "2.0.28").is_err());
}

#[test]
fn update_history_captures_same_version_repairs_and_completed_online_updates() {
    let fixture = Fixture::new();
    fixture.change_status(|s| {
        s["targetVersion"] = json!("2.0.27");
    });
    assert!(capture_previous_update(&fixture.0).unwrap().is_some());
    let captured = capture_previous_update(&fixture.0).unwrap();
    fixture.change_transaction(|transaction| transaction.previous_update = captured);
    fixture.reconcile().unwrap();
    assert_eq!(fixture.status()["status"], "superseded");
    let fixture = Fixture::new();
    fs::remove_file(update_lock_path(&fixture.0)).unwrap();
    fixture.change_transaction(|transaction| {
        transaction.previous_update.as_mut().unwrap().lock = None
    });
    fixture.reconcile().unwrap();
    assert_eq!(fixture.status()["status"], "superseded");
    let fixture = Fixture::new();
    fixture.change_status(|s| {
        s["status"] = json!("complete");
    });
    let captured = capture_previous_update(&fixture.0).unwrap();
    assert!(captured.is_some());
    fixture.change_transaction(|transaction| transaction.previous_update = captured);
    let completed = fixture.status();
    fixture.reconcile().unwrap();
    assert_eq!(fixture.status()["status"], "superseded");
    assert_eq!(fixture.status()["previousStatus"], "complete");
    let history =
        read_update_value(&update_history_path(&fixture.0, &fixture.transaction()).unwrap())
            .unwrap();
    assert_eq!(history["status"], completed);
    reserve_online_update(&fixture.0, NEXT_ID, "2.0.28").unwrap();
}

#[test]
fn update_history_preserves_completed_task_when_new_install_health_fails() {
    let fixture = Fixture::new();
    fixture.change_status(|s| s["status"] = json!("complete"));
    let captured = capture_previous_update(&fixture.0).unwrap();
    assert!(captured.is_some());
    fixture.change_transaction(|transaction| transaction.previous_update = captured);
    let previous = fixture.status();
    assert!(fixture
        .with_health(json!({"status":"unavailable"}), |url| {
            reconcile_previous_update_at(&fixture.0, url)
        })
        .is_err());
    assert_eq!(fixture.status(), previous);
    assert!(update_lock_path(&fixture.0).exists());
    assert!(!update_history_path(&fixture.0, &fixture.transaction())
        .unwrap()
        .exists());
}

#[cfg(windows)]
#[test]
fn update_history_retries_when_windows_blocks_the_status_write() {
    use std::os::windows::fs::OpenOptionsExt;
    let fixture = Fixture::new();
    let held = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(update_status_path(&fixture.0))
        .unwrap();
    assert!(fixture.reconcile().is_err());
    assert_eq!(fixture.status()["status"], "failed");
    assert!(update_history_path(&fixture.0, &fixture.transaction())
        .unwrap()
        .exists());
    drop(held);
    fixture.reconcile().unwrap();
    assert_eq!(fixture.status()["status"], "superseded");
}
