#[cfg(windows)]
mod diagnostic_reports;
pub mod diagnostics;
#[path = "manager.rs"]
mod manager;
pub mod memory_sample;
mod runtime_health;

pub fn run_manager() -> std::process::ExitCode {
    manager::main()
}

pub fn release_completed_update_lock(
    root: &std::path::Path,
    update_id: &str,
) -> Result<String, String> {
    manager::release_completed_update_lock(root, update_id)
}

pub mod update_mutex;
