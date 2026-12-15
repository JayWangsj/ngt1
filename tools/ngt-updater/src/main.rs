#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

use chrono::{SecondsFormat, Utc};
use fs2::{available_space, FileExt};
use ngt_updater::diagnostics::{Component as DiagnosticComponent, LogOwner, LogSession};
#[cfg(test)]
use ngt_updater::update_mutex::normalize_mutex_root;
#[cfg(windows)]
use ngt_updater::update_mutex::WindowsMutex;
use reqwest::blocking::{Client, Response};
use reqwest::header::{ACCEPT, AUTHORIZATION, USER_AGENT};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, ExitStatus, Stdio};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const GITHUB_API: &str = "https://api.github.com";
const CHECKSUM_LIMIT: u64 = 1024;
const SETUP_RESULT_LIMIT: u64 = 4096;
const UPDATE_LOG_FILE_LIMIT: u64 = 512 * 1024;
const UPDATE_LOG_TOTAL_LIMIT: u64 = 6 * 1024 * 1024;
static UPDATER_DIAGNOSTICS: OnceLock<Option<LogSession>> = OnceLock::new();

#[derive(Debug)]
struct UpdateError {
    stage: &'static str,
    message: String,
}

impl UpdateError {
    fn new(stage: &'static str, message: impl Into<String>) -> Self {
        Self {
            stage,
            message: message.into(),
        }
    }
}

type Result<T> = std::result::Result<T, UpdateError>;

#[cfg(any(test, feature = "acceptance-api"))]
fn acceptance_mutex_diagnostic(result: Result<String>) -> (String, bool) {
    match result {
        Ok(name) => (format!("OK\n{}", name), true),
        Err(error) => (format!("ERROR {}: {}", error.stage, error.message), false),
    }
}

impl From<std::io::Error> for UpdateError {
    fn from(error: std::io::Error) -> Self {
        Self::new("running", error.to_string())
    }
}

impl From<serde_json::Error> for UpdateError {
    fn from(error: serde_json::Error) -> Self {
        Self::new("running", error.to_string())
    }
}

#[derive(Debug)]
struct Args {
    install_root: PathBuf,
    release_root: PathBuf,
    update_id: String,
    target_version: String,
    repository: String,
}

#[derive(Debug, Deserialize)]
struct Asset {
    id: u64,
    name: String,
    size: u64,
    digest: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Release {
    tag_name: String,
    body: Option<String>,
    draft: bool,
    assets: Vec<Asset>,
}

#[derive(Debug, Deserialize)]
struct GraphqlReleaseLookup {
    data: Option<GraphqlReleaseData>,
    #[serde(default)]
    errors: Vec<GraphqlError>,
}

#[derive(Debug, Deserialize)]
struct GraphqlReleaseData {
    repository: Option<GraphqlRepository>,
}

#[derive(Debug, Deserialize)]
struct GraphqlRepository {
    release: Option<GraphqlRelease>,
}

#[derive(Debug, Deserialize)]
struct GraphqlRelease {
    #[serde(rename = "databaseId")]
    database_id: Option<u64>,
    #[serde(rename = "isDraft")]
    is_draft: bool,
}

#[derive(Debug, Deserialize)]
struct GraphqlError {
    message: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallConfig {
    install_root: PathBuf,
    active_release: PathBuf,
    data_root: PathBuf,
}

#[derive(Debug, Deserialize)]
struct ReleaseMetadata {
    version: String,
    #[serde(default)]
    commit: String,
}

fn main() -> ExitCode {
    #[cfg(all(feature = "acceptance-api", windows))]
    if let Some(code) = run_acceptance_diagnostic() {
        return code;
    }
    #[cfg(windows)]
    if let Some(code) = run_update_mutex_hold() {
        return code;
    }
    let args = match parse_args() {
        Ok(args) => args,
        Err(error) => {
            let root = env::var_os("LOCALAPPDATA")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
                .map(|path| path.join("NGTManager"));
            if let Some(root) = root {
                let _ = UPDATER_DIAGNOSTICS
                    .set(LogSession::start(&root, "none", "unknown", LogOwner::Updater).ok());
                record_updater_failure(&error);
                finish_updater_diagnostics();
            }
            return ExitCode::FAILURE;
        }
    };
    let _ = UPDATER_DIAGNOSTICS.set(
        LogSession::start(
            &args.install_root,
            &args.update_id,
            &args.target_version,
            LogOwner::Updater,
        )
        .ok(),
    );
    if let Some(logger) = updater_diagnostics() {
        logger.record(
            DiagnosticComponent::Updater,
            "info",
            "updater.process.started",
            "starting",
            "none",
        );
    }
    let _process_lease = match UpdateProcessLease::acquire(&args) {
        Ok(lease) => lease,
        Err(error) => {
            record_updater_failure(&error);
            finish_updater_diagnostics();
            return ExitCode::FAILURE;
        }
    };
    if let Err(error) = run(&args) {
        let log_path = update_log_path(&args.install_root, &args.update_id);
        let _ = append_log(
            &log_path,
            &format!("FAILED {}: {}", error.stage, redact(&error.message)),
        );
        record_updater_failure(&error);
        let _ = finish_failed(&args, &error);
        finish_updater_diagnostics();
        return ExitCode::FAILURE;
    }
    drop(_process_lease);
    if let Err(error) =
        ngt_updater::release_completed_update_lock(&args.install_root, &args.update_id)
    {
        let log_path = update_log_path(&args.install_root, &args.update_id);
        let _ = append_log(
            &log_path,
            &format!("Post-update task lock cleanup warning: {}", redact(&error)),
        );
    }
    if let Some(logger) = updater_diagnostics() {
        logger.record(
            DiagnosticComponent::Updater,
            "info",
            "updater.operation.completed",
            "complete",
            "none",
        );
    }
    finish_updater_diagnostics();
    ExitCode::SUCCESS
}

fn updater_diagnostics() -> Option<&'static LogSession> {
    UPDATER_DIAGNOSTICS.get()?.as_ref()
}

fn record_updater_failure(error: &UpdateError) {
    if let Some(logger) = updater_diagnostics() {
        let error_code = error
            .message
            .split_once("(os error ")
            .and_then(|(_, suffix)| suffix.split_once(')'))
            .map(|(digits, _)| digits)
            .filter(|digits| {
                !digits.is_empty()
                    && digits.len() <= 5
                    && digits.bytes().all(|byte| byte.is_ascii_digit())
            })
            .map(|code| format!("WIN32_{code}"))
            .unwrap_or_else(|| {
                format!(
                    "UPDATER_{}",
                    error.stage.to_ascii_uppercase().replace('-', "_")
                )
            });
        logger.record(
            DiagnosticComponent::Updater,
            "error",
            "updater.operation.failed",
            error.stage,
            &error_code,
        );
        let detail = format!("{} {}\n", error.stage, redact(&error.message));
        logger.detail(
            DiagnosticComponent::Updater,
            detail.chars().take(1024).collect::<String>().as_bytes(),
        );
    }
}

fn finish_updater_diagnostics() {
    if let Some(logger) = updater_diagnostics() {
        logger.finish();
    }
}

#[cfg(windows)]
fn run_update_mutex_hold() -> Option<ExitCode> {
    use std::ffi::OsStr;
    let mut arguments = env::args_os().skip(1);
    let command = arguments.next()?;
    if command.as_os_str() != OsStr::new("--hold-update-mutex") {
        return None;
    }
    let Some(root) = arguments.next().map(PathBuf::from) else {
        return Some(ExitCode::FAILURE);
    };
    let Some(ready_path) = arguments.next().map(PathBuf::from) else {
        return Some(ExitCode::FAILURE);
    };
    let Some(result_path) = arguments.next().map(PathBuf::from) else {
        return Some(ExitCode::FAILURE);
    };
    if arguments.next().is_some() {
        let _ = fs::write(&result_path, "ERROR\nUnexpected lock command arguments.");
        return Some(ExitCode::FAILURE);
    }
    let result: Result<()> = (|| {
        let _guard =
            WindowsMutex::acquire(&root).map_err(|error| UpdateError::new("running", error))?;
        fs::write(&ready_path, "READY")
            .map_err(|error| UpdateError::new("running", error.to_string()))?;
        let mut input = std::io::stdin();
        let mut buffer = [0u8; 256];
        while input.read(&mut buffer).map_err(UpdateError::from)? > 0 {}
        Ok(())
    })();
    match result {
        Ok(()) => {
            let _ = fs::write(&result_path, "SUCCESS\nUpdate state lock released.");
            Some(ExitCode::SUCCESS)
        }
        Err(error) => {
            let _ = fs::write(&result_path, format!("ERROR\n{}", error.message));
            Some(ExitCode::FAILURE)
        }
    }
}

fn run(args: &Args) -> Result<()> {
    let update_started = Instant::now();
    let log_path = update_log_path(&args.install_root, &args.update_id);
    append_log(&log_path, "Updater process started.")?;

    let context = validate_install(args)?;
    write_progress(
        args,
        "running",
        "checking",
        json!({
            "previousVersion": context.current_version,
            "latestVersion": format!("v{}", args.target_version),
            "executorConfirmed": true,
            "executorPid": std::process::id(),
            "executorPath": env::current_exe()?.to_string_lossy(),
            "operation": "online-update",
        }),
    )?;
    append_log(&log_path, "Startup handshake confirmed.")?;

    let client = Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(30 * 60))
        .build()
        .map_err(|error| UpdateError::new("checking", error.to_string()))?;
    let token = github_token(&args.release_root);
    let release = get_release(&client, args, token.as_deref())?;
    validate_release(&release, args)?;
    if release.draft && token.is_none() {
        return Err(UpdateError::new(
            "checking",
            "A draft GitHub Release requires authenticated access.",
        ));
    }

    let tag = format!("v{}", args.target_version);
    let installer_name = format!("ngt-studio-windows-setup-{}.exe", tag);
    let checksum_name = format!("{}.sha256", installer_name);
    let installer_asset = find_asset(&release, &installer_name)?;
    let checksum_asset = find_asset(&release, &checksum_name)?;
    let download_root = args.install_root.join("state").join("updates");
    fs::create_dir_all(&download_root)?;
    let installer_path = download_root.join(format!("{}-{}", args.update_id, installer_name));
    let partial_path = installer_path.with_extension("exe.partial");

    write_progress(
        args,
        "downloading",
        "downloading",
        json!({
            "bytesDownloaded": 0,
            "totalBytes": installer_asset.size,
            "progressKnown": true,
        }),
    )?;
    check_install_space(args, &context, installer_asset.size)?;
    let checksum_started = Instant::now();
    let checksum_path = download_root.join(format!("{}-{}", args.update_id, checksum_name));
    let checksum_partial = checksum_path.with_extension("sha256.partial");
    let expected_hash = (|| -> Result<String> {
        download_small_asset(
            &client,
            args,
            checksum_asset,
            token.as_deref(),
            &checksum_partial,
        )?;
        let checksum_text = fs::read_to_string(&checksum_partial)?;
        let expected = verified_checksum(
            &checksum_text,
            &installer_name,
            installer_asset.digest.as_deref(),
        )?;
        fs::rename(&checksum_partial, &checksum_path)?;
        Ok(expected)
    })()
    .inspect_err(|_| {
        let _ = fs::remove_file(&checksum_partial);
    })?;
    log_update_timing(&log_path, "checksum_metadata", checksum_started);
    append_log(
        &log_path,
        &format!(
            "Downloading {} ({} bytes).",
            installer_name, installer_asset.size
        ),
    )?;

    let download_started = Instant::now();
    let result = download_asset(
        &client,
        args,
        installer_asset,
        token.as_deref(),
        &partial_path,
        &log_path,
    );
    let downloaded_hash = match result {
        Ok(hash) => hash,
        Err(error) => {
            let _ = fs::remove_file(&partial_path);
            let _ = fs::remove_file(&checksum_path);
            return Err(error);
        }
    };
    log_update_timing(&log_path, "installer_download", download_started);

    let verification_started = Instant::now();
    write_progress(
        args,
        "verifying",
        "verifying",
        json!({
            "bytesDownloaded": installer_asset.size,
            "totalBytes": installer_asset.size,
            "progressKnown": true,
        }),
    )?;
    if !digest_matches(&downloaded_hash, &expected_hash) {
        let _ = fs::remove_file(&partial_path);
        let _ = fs::remove_file(&checksum_path);
        return Err(UpdateError::new(
            "verifying",
            "The installer checksum does not match the verified Release metadata.",
        ));
    }
    fs::rename(&partial_path, &installer_path)
        .map_err(|error| UpdateError::new("verifying", error.to_string()))?;
    log_update_timing(&log_path, "installer_verification", verification_started);
    append_log(&log_path, "Installer size and SHA-256 verified.")?;

    write_progress(
        args,
        "running",
        "starting-installer",
        json!({
            "bytesDownloaded": installer_asset.size,
            "totalBytes": installer_asset.size,
            "progressKnown": true,
        }),
    )?;
    let installation_started = Instant::now();
    let setup_result = run_installer(args, &installer_path, &log_path)?;
    log_update_timing(&log_path, "installer_execution", installation_started);
    if let Err(error) = ensure_installer_succeeded(args, &setup_result) {
        let _ = append_log(
            &log_path,
            &format!(
                "Inno Setup failed with exit code {}.",
                exit_code(&setup_result)
            ),
        );
        return Err(error);
    }
    append_log(
        &log_path,
        &format!("Inno Setup exited with code {}.", exit_code(&setup_result)),
    )?;

    write_progress(args, "validating", "validating", json!({}))?;
    let health_started = Instant::now();
    let build_commit = verify_installed_release(args, &client, &log_path)?;
    log_update_timing(&log_path, "installed_runtime_health", health_started);
    append_log(
        &log_path,
        "Installed release and application health verified.",
    )?;
    let cleanup_started = Instant::now();
    let cleanup_warning = remove_owned_downloads(&args.install_root, &args.update_id)
        .err()
        .map(|error| redact(&format!("{}: {}", error.stage, error.message)));
    log_update_timing(&log_path, "download_cleanup", cleanup_started);
    log_update_timing(&log_path, "before_complete_status", update_started);
    write_progress(
        args,
        "complete",
        "complete",
        json!({
            "actualVersion": args.target_version,
            "currentVersion": args.target_version,
            "buildCommit": build_commit,
            "executorAlive": false,
            "executorConfirmed": true,
            "progressKnown": false,
            "cleanupWarning": cleanup_warning.clone(),
        }),
    )?;
    if let Some(warning) = cleanup_warning {
        let _ = append_log(
            &log_path,
            &format!("Post-update cleanup warning: {}", warning),
        );
    }
    Ok(())
}

struct UpdateProcessLease {
    _file: File,
}

impl UpdateProcessLease {
    fn acquire(args: &Args) -> Result<Self> {
        let state = args.install_root.join("state");
        fs::create_dir_all(&state)?;
        let path = state.join(format!("update-process-{}.lock", args.update_id));
        if let Ok(metadata) = fs::symlink_metadata(&path) {
            if !metadata.is_file() || is_reparse(&metadata) {
                return Err(UpdateError::new(
                    "starting",
                    "The updater process lease is not a regular file.",
                ));
            }
        }
        let mut file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path)?;
        file.try_lock_exclusive().map_err(|error| {
            UpdateError::new(
                "starting",
                if error.kind() == std::io::ErrorKind::WouldBlock {
                    "The update task already has an active executor."
                } else {
                    "Unable to acquire the updater process lease."
                },
            )
        })?;
        file.set_len(0)?;
        writeln!(file, "{}", std::process::id())?;
        file.sync_all()?;
        Ok(Self { _file: file })
    }
}

fn is_reparse(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

#[derive(Debug)]
struct InstallContext {
    current_version: String,
    active_release: PathBuf,
    data_root: PathBuf,
}

fn validate_install(args: &Args) -> Result<InstallContext> {
    let config: InstallConfig = read_json(&args.install_root.join("state").join("studio.json"))?;
    if canonical(&config.install_root)? != canonical(&args.install_root)? {
        return Err(UpdateError::new(
            "checking",
            "The installed configuration points to a different installation directory.",
        ));
    }
    if canonical(&config.active_release)? != canonical(&args.release_root)? {
        return Err(UpdateError::new(
            "checking",
            "The running release is no longer the active installed release.",
        ));
    }
    let metadata: ReleaseMetadata = read_json(&args.release_root.join("studio-release.json"))?;
    let current = semver::Version::parse(&metadata.version)
        .map_err(|_| UpdateError::new("checking", "The installed version metadata is invalid."))?;
    let target = semver::Version::parse(&args.target_version)
        .map_err(|_| UpdateError::new("checking", "The requested target version is invalid."))?;
    if target <= current {
        return Err(UpdateError::new(
            "checking",
            "Downgrades and same-version online updates are not supported.",
        ));
    }
    let lock_path = args.install_root.join("state").join("update.lock");
    let lock: Value = read_json(&lock_path)?;
    if lock["updateId"] != args.update_id {
        return Err(UpdateError::new(
            "starting",
            "The updater task does not own the installed update lock.",
        ));
    }
    Ok(InstallContext {
        current_version: metadata.version,
        active_release: config.active_release,
        data_root: config.data_root,
    })
}

fn validate_release(release: &Release, args: &Args) -> Result<()> {
    let expected_tag = format!("v{}", args.target_version);
    if release.tag_name != expected_tag {
        return Err(UpdateError::new(
            "checking",
            "The selected GitHub Release tag changed after confirmation.",
        ));
    }
    if let Some(body) = &release.body {
        let marker = body
            .lines()
            .find(|line| line.contains("ngt-release-build:v1"))
            .unwrap_or_default()
            .trim()
            .trim_start_matches("<!--")
            .trim_end_matches("-->")
            .trim();
        let fields = marker
            .split_whitespace()
            .skip(1)
            .filter_map(|field| field.split_once('='))
            .collect::<BTreeMap<_, _>>();
        if !marker.starts_with("ngt-release-build:v1")
            || fields.get("tag") != Some(&expected_tag.as_str())
            || fields.get("version") != Some(&args.target_version.as_str())
            || !fields
                .get("sha")
                .is_some_and(|sha| sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit()))
            || !fields.get("identity").is_some_and(|identity| {
                identity.len() == 64 && identity.bytes().all(|b| b.is_ascii_hexdigit())
            })
        {
            return Err(UpdateError::new(
                "checking",
                "The Release build identity marker is missing or does not match the requested version.",
            ));
        }
    } else {
        return Err(UpdateError::new(
            "checking",
            "The Release build identity marker is missing.",
        ));
    }
    let names = release
        .assets
        .iter()
        .map(|asset| asset.name.as_str())
        .collect::<Vec<_>>();
    let mut expected = vec![
        format!("ngt-studio-windows-{}.zip", expected_tag),
        format!("ngt-studio-windows-{}.zip.sha256", expected_tag),
        format!("ngt-studio-runtime-{}.zip", expected_tag),
        format!("ngt-studio-runtime-{}.zip.sha256", expected_tag),
        format!("ngt-studio-windows-setup-{}.exe", expected_tag),
        format!("ngt-studio-windows-setup-{}.exe.sha256", expected_tag),
    ];
    expected.sort();
    let mut actual = names
        .iter()
        .map(|name| (*name).to_owned())
        .collect::<Vec<_>>();
    actual.sort();
    if actual != expected || release.assets.iter().any(|asset| asset.size == 0) {
        return Err(UpdateError::new(
            "checking",
            "The Release asset inventory is incomplete or inconsistent.",
        ));
    }
    Ok(())
}

fn get_release(client: &Client, args: &Args, token: Option<&str>) -> Result<Release> {
    get_release_at(client, args, token, &github_api_base())
}

fn get_release_at(
    client: &Client,
    args: &Args,
    token: Option<&str>,
    api_base: &str,
) -> Result<Release> {
    let tag = format!("v{}", args.target_version);
    let url = format!(
        "{}/repos/{}/releases/tags/{}",
        api_base.trim_end_matches('/'),
        args.repository,
        tag
    );
    let response = github_get(client, &url, token)?;
    if response.status().as_u16() == 404 {
        let Some(release_id) = find_draft_release_id(client, args, token, api_base, &tag)? else {
            return release_response(response);
        };
        let url = format!(
            "{}/repos/{}/releases/{}",
            api_base.trim_end_matches('/'),
            args.repository,
            release_id
        );
        return release_response(github_get(client, &url, token)?);
    }
    release_response(response)
}

fn github_get(client: &Client, url: &str, token: Option<&str>) -> Result<Response> {
    let mut request = client
        .get(url)
        .header(ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header(USER_AGENT, "NGT-Studio-Updater");
    if let Some(token) = token {
        request = request.header(AUTHORIZATION, format!("Bearer {}", token));
    }
    request
        .send()
        .map_err(|error| UpdateError::new("checking", error.to_string()))
}

fn find_draft_release_id(
    client: &Client,
    args: &Args,
    token: Option<&str>,
    api_base: &str,
    tag: &str,
) -> Result<Option<u64>> {
    let (owner, name) = args
        .repository
        .split_once('/')
        .filter(|(owner, name)| !owner.is_empty() && !name.is_empty())
        .ok_or_else(|| UpdateError::new("checking", "The Release repository is invalid."))?;
    let url = format!("{}/graphql", api_base.trim_end_matches('/'));
    let mut request = client
        .post(url)
        .header(ACCEPT, "application/vnd.github+json")
        .header("Content-Type", "application/json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header(USER_AGENT, "NGT-Studio-Updater")
        .json(&json!({
            "query": "query ReleaseByTag($owner: String!, $name: String!, $tagName: String!) { repository(owner: $owner, name: $name) { release(tagName: $tagName) { databaseId isDraft } } }",
            "variables": { "owner": owner, "name": name, "tagName": tag }
        }));
    if let Some(token) = token {
        request = request.header(AUTHORIZATION, format!("Bearer {}", token));
    }
    let response = request
        .send()
        .map_err(|error| UpdateError::new("checking", error.to_string()))?;
    if !response.status().is_success() {
        return Err(UpdateError::new(
            "checking",
            format!(
                "GitHub Draft Release lookup failed with HTTP {}.",
                response.status()
            ),
        ));
    }
    let lookup: GraphqlReleaseLookup = response
        .json()
        .map_err(|error| UpdateError::new("checking", error.to_string()))?;
    if let Some(error) = lookup.errors.first() {
        return Err(UpdateError::new(
            "checking",
            format!("GitHub Draft Release lookup failed: {}", error.message),
        ));
    }
    let release = lookup
        .data
        .and_then(|data| data.repository)
        .and_then(|repository| repository.release);
    let Some(release) = release.filter(|release| release.is_draft) else {
        return Ok(None);
    };
    release
        .database_id
        .map(Some)
        .ok_or_else(|| UpdateError::new("checking", "The Draft Release ID is missing."))
}

fn release_response(response: Response) -> Result<Release> {
    if !response.status().is_success() {
        return Err(UpdateError::new(
            "checking",
            format!(
                "GitHub Release lookup failed with HTTP {}.",
                response.status()
            ),
        ));
    }
    response
        .json()
        .map_err(|error| UpdateError::new("checking", error.to_string()))
}

fn github_token(release_root: &Path) -> Option<String> {
    if github_api_base() != GITHUB_API {
        return None;
    }
    let bundled = release_root.join("runtime").join("gh.exe");
    let cli = if bundled.exists() {
        bundled.to_string_lossy().into_owned()
    } else {
        "gh".to_owned()
    };
    let mut command = Command::new(cli);
    command.args(["auth", "token", "--hostname", "github.com"]);
    hide_console(&mut command);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let token = String::from_utf8(output.stdout).ok()?.trim().to_owned();
    (!token.is_empty()).then_some(token)
}

fn find_asset<'a>(release: &'a Release, name: &str) -> Result<&'a Asset> {
    release
        .assets
        .iter()
        .find(|asset| asset.name == name && asset.size > 0)
        .ok_or_else(|| {
            UpdateError::new(
                "checking",
                format!("The Release is missing required asset {}.", name),
            )
        })
}

fn download_asset(
    client: &Client,
    args: &Args,
    asset: &Asset,
    token: Option<&str>,
    destination: &Path,
    log_path: &Path,
) -> Result<String> {
    let response = send_asset_request(client, args, asset, token)?;
    if !response.status().is_success() {
        return Err(UpdateError::new(
            "downloading",
            format!("Installer download failed with HTTP {}.", response.status()),
        ));
    }
    if response
        .content_length()
        .is_some_and(|size| size != asset.size)
    {
        return Err(UpdateError::new(
            "downloading",
            "The installer response size does not match the Release asset size.",
        ));
    }
    let mut reader = response;
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|error| UpdateError::new("downloading", error.to_string()))?;
    let mut writer = BufWriter::with_capacity(256 * 1024, file);
    let mut buffer = vec![0; 256 * 1024];
    let mut hasher = Sha256::new();
    let mut downloaded = 0_u64;
    let mut last_update = Instant::now();
    let mut last_reported_bytes = 0_u64;
    loop {
        let count = reader
            .read(&mut buffer)
            .map_err(|error| UpdateError::new("downloading", error.to_string()))?;
        if count == 0 {
            break;
        }
        downloaded += count as u64;
        if downloaded > asset.size {
            return Err(UpdateError::new(
                "downloading",
                "The installer download exceeded its declared size.",
            ));
        }
        hasher.update(&buffer[..count]);
        writer
            .write_all(&buffer[..count])
            .map_err(|error| UpdateError::new("downloading", error.to_string()))?;
        if last_update.elapsed() >= Duration::from_millis(500) {
            let elapsed = last_update.elapsed().as_secs_f64();
            let bytes_per_second =
                ((downloaded - last_reported_bytes) as f64 / elapsed).round() as u64;
            let eta_seconds = (asset.size - downloaded).checked_div(bytes_per_second);
            write_progress(
                args,
                "downloading",
                "downloading",
                json!({
                    "bytesDownloaded": downloaded,
                    "totalBytes": asset.size,
                    "bytesPerSecond": bytes_per_second,
                    "etaSeconds": eta_seconds,
                    "progressKnown": true,
                }),
            )?;
            last_update = Instant::now();
            last_reported_bytes = downloaded;
        }
    }
    writer
        .flush()
        .and_then(|_| writer.get_ref().sync_all())
        .map_err(|error| UpdateError::new("downloading", error.to_string()))?;
    if downloaded != asset.size {
        return Err(UpdateError::new(
            "downloading",
            format!(
                "The installer download was incomplete: received {} of {} bytes.",
                downloaded, asset.size
            ),
        ));
    }
    let digest = hex_digest(&hasher.finalize());
    append_log(log_path, &format!("Downloaded {} bytes.", downloaded))?;
    Ok(digest)
}

fn download_small_asset(
    client: &Client,
    args: &Args,
    asset: &Asset,
    token: Option<&str>,
    destination: &Path,
) -> Result<()> {
    if asset.size > CHECKSUM_LIMIT {
        return Err(UpdateError::new(
            "verifying",
            "The Release checksum sidecar is unexpectedly large.",
        ));
    }
    let response = send_asset_request(client, args, asset, token)?;
    if !response.status().is_success() {
        return Err(UpdateError::new(
            "verifying",
            format!(
                "Release checksum download failed with HTTP {}.",
                response.status()
            ),
        ));
    }
    let bytes = response
        .bytes()
        .map_err(|error| UpdateError::new("verifying", error.to_string()))?;
    if bytes.len() as u64 != asset.size {
        return Err(UpdateError::new(
            "verifying",
            "The checksum sidecar size does not match the Release metadata.",
        ));
    }
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|error| UpdateError::new("verifying", error.to_string()))?;
    let mut writer = BufWriter::new(file);
    writer
        .write_all(&bytes)
        .and_then(|_| writer.flush())
        .map_err(|error| UpdateError::new("verifying", error.to_string()))
}

fn send_asset_request(
    client: &Client,
    args: &Args,
    asset: &Asset,
    token: Option<&str>,
) -> Result<Response> {
    let url = format!(
        "{}/repos/{}/releases/assets/{}",
        github_api_base(),
        args.repository,
        asset.id
    );
    let mut request = client
        .get(url)
        .header(ACCEPT, "application/octet-stream")
        .header(USER_AGENT, "NGT-Studio-Updater");
    if let Some(token) = token {
        request = request.header(AUTHORIZATION, format!("Bearer {}", token));
    }
    request
        .send()
        .map_err(|error| UpdateError::new("downloading", error.to_string()))
}

fn github_api_base() -> String {
    #[cfg(feature = "acceptance-api")]
    if env::var("GITHUB_ACTIONS").as_deref() == Ok("true") {
        if let Ok(value) = env::var("NGT_TEST_RELEASE_API_URL") {
            if let Some(port) = value.strip_prefix("http://127.0.0.1:") {
                if port.parse::<u16>().is_ok_and(|port| port > 0) {
                    return value;
                }
            }
        }
    }
    GITHUB_API.to_owned()
}

fn parse_checksum(contents: &str, expected_filename: &str) -> Result<String> {
    let mut fields = contents.split_whitespace();
    let hash = fields.next().unwrap_or_default();
    let filename = fields.next().unwrap_or_default().trim_start_matches('*');
    if fields.next().is_some()
        || hash.len() != 64
        || !hash.bytes().all(|byte| byte.is_ascii_hexdigit())
        || filename != expected_filename
    {
        return Err(UpdateError::new(
            "verifying",
            "The installer checksum sidecar is invalid.",
        ));
    }
    Ok(hash.to_ascii_lowercase())
}

fn check_install_space(args: &Args, context: &InstallContext, installer_size: u64) -> Result<()> {
    let release_size = directory_size(&context.active_release)?;
    let data_size = directory_size(&context.data_root.join("postgres"))?.saturating_add(
        fs::metadata(context.data_root.join("local-secrets.json"))
            .map(|metadata| metadata.len())
            .unwrap_or(0),
    );
    let temp_dir = env::temp_dir();
    let mut required = installer_size
        .saturating_add(release_size)
        .saturating_add(release_size / 5)
        .saturating_add(data_size)
        .saturating_add(512 * 1024 * 1024);
    if same_volume(&args.install_root, &context.data_root) {
        required = required.saturating_add(data_size);
    }
    if same_volume(&args.install_root, &temp_dir) {
        required = required.saturating_add(release_size);
    }
    require_space(&args.install_root, required)?;
    if !same_volume(&args.install_root, &temp_dir) {
        require_space(&temp_dir, release_size.saturating_add(release_size / 5))?;
    }
    if !same_volume(&args.install_root, &context.data_root) {
        require_space(&context.data_root, data_size)?;
    }
    Ok(())
}

fn require_space(directory: &Path, required: u64) -> Result<()> {
    let available = available_space(directory)
        .map_err(|error| UpdateError::new("checking", error.to_string()))?;
    if available < required {
        return Err(UpdateError::new(
            "checking",
            format!(
                "There is not enough free disk space at {} ({} bytes available, at least {} required).",
                directory.display(),
                available,
                required
            ),
        ));
    }
    Ok(())
}

fn directory_size(directory: &Path) -> Result<u64> {
    let entries =
        fs::read_dir(directory).map_err(|error| UpdateError::new("checking", error.to_string()))?;
    let mut total = 0_u64;
    for entry in entries {
        let entry = entry.map_err(|error| UpdateError::new("checking", error.to_string()))?;
        let metadata = entry
            .path()
            .symlink_metadata()
            .map_err(|error| UpdateError::new("checking", error.to_string()))?;
        let size = if metadata.is_dir() {
            directory_size(&entry.path())?
        } else if metadata.is_file() {
            metadata.len()
        } else {
            0
        };
        total = total.saturating_add(size);
    }
    Ok(total)
}

fn same_volume(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::Component;
        let volume = |path: &Path| {
            path.components().find_map(|component| match component {
                Component::Prefix(prefix) => {
                    Some(prefix.as_os_str().to_string_lossy().to_lowercase())
                }
                _ => None,
            })
        };
        volume(left).is_some() && volume(left) == volume(right)
    }
    #[cfg(not(windows))]
    {
        let _ = (left, right);
        true
    }
}

fn run_installer(args: &Args, installer: &Path, log_path: &Path) -> Result<ExitStatus> {
    append_log(log_path, "Starting the verified Inno Setup installer.")?;
    let installer_log = log_path.with_file_name(format!("update-{}.inno.log", args.update_id));
    let mut command = Command::new(installer);
    command
        .arg("/VERYSILENT")
        .arg("/SUPPRESSMSGBOXES")
        .arg("/SP-")
        .arg("/NORESTART")
        .arg(format!("/LOG={}", installer_log.display()))
        .arg(format!("/NGTUpdateId={}", args.update_id));
    #[cfg(feature = "acceptance-api")]
    if let Some(stage) = take_acceptance_failure_stage(&args.install_root) {
        command.arg(format!("/NGTAcceptanceFailureStage={stage}"));
    }
    hide_console(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| UpdateError::new("installing", error.to_string()))?;
    let mut last_progress = None;
    let mut last_heartbeat = None;
    let mut progressed_at = now();
    let mut last_status_write = Instant::now();
    write_progress(
        args,
        "running",
        "installing",
        json!({
            "installerPhase": "unpacking",
            "installerProgressAt": progressed_at,
        }),
    )?;
    loop {
        if let Some(result) = child
            .try_wait()
            .map_err(|error| UpdateError::new("installing", error.to_string()))?
        {
            return Ok(result);
        }
        if let Ok(mut log) = File::open(&installer_log) {
            let offset = log
                .metadata()
                .map(|meta| meta.len().saturating_sub(16 * 1024))
                .unwrap_or(0);
            let mut tail = Vec::new();
            if log.seek(SeekFrom::Start(offset)).is_ok()
                && log.take(16 * 1024).read_to_end(&mut tail).is_ok()
            {
                let text = String::from_utf8_lossy(&tail);
                if let Some((complete, _)) = text.rsplit_once('\n') {
                    if let Some(line) = complete
                        .lines()
                        .rev()
                        .find(|line| installer_progress(line, &args.update_id).is_some())
                    {
                        if last_heartbeat.as_deref() != Some(line) {
                            if let Some(progress) = installer_progress(line, &args.update_id) {
                                if last_progress.as_ref() != Some(&progress) {
                                    progressed_at = now();
                                }
                                let (phase, files, bytes, total_files, total_bytes) = &progress;
                                let _ = write_progress(
                                    args,
                                    "running",
                                    "installing",
                                    json!({
                                        "installerPhase": phase, "installerProgressAt": progressed_at,
                                        "installerFiles": files, "installerBytes": bytes,
                                        "installerTotalFiles": total_files, "installerTotalBytes": total_bytes
                                    }),
                                );
                                last_progress = Some(progress);
                                last_heartbeat = Some(line.to_owned());
                                last_status_write = Instant::now();
                            }
                        }
                    }
                }
            }
        }
        if last_status_write.elapsed() >= Duration::from_secs(5) {
            let (phase, files, bytes, total_files, total_bytes) = last_progress
                .clone()
                .unwrap_or_else(|| ("unpacking".to_owned(), None, None, None, None));
            let _ = write_progress(
                args,
                "running",
                "installing",
                json!({
                    "installerPhase": phase,
                    "installerProgressAt": progressed_at,
                    "installerFiles": files,
                    "installerBytes": bytes,
                    "installerTotalFiles": total_files, "installerTotalBytes": total_bytes,
                }),
            );
            last_status_write = Instant::now();
        }
        thread::sleep(Duration::from_secs(2));
    }
}

type InstallerProgress = (String, Option<u32>, Option<u64>, Option<u32>, Option<u64>);

fn installer_progress(line: &str, update_id: &str) -> Option<InstallerProgress> {
    let (_, payload) = line.split_once("NGT_PROGRESS|")?;
    let mut fields = payload.trim_end().split('|');
    if fields.next()? != update_id {
        return None;
    }
    let phase = fields.next()?;
    if phase.is_empty()
        || phase.len() > 40
        || !phase.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
    {
        return None;
    }
    fields.next()?.parse::<u64>().ok()?;
    fields.next()?.parse::<u64>().ok()?;
    fields.next()?.parse::<u8>().ok()?;
    let files = fields.next().and_then(|n| n.parse().ok());
    let bytes = fields.next().and_then(|n| n.parse().ok());
    let total_files = fields.next().and_then(|n| n.parse().ok());
    let total_bytes = fields.next().and_then(|n| n.parse().ok());
    Some((phase.to_owned(), files, bytes, total_files, total_bytes))
}

#[cfg(feature = "acceptance-api")]
fn take_acceptance_failure_stage(install_root: &Path) -> Option<String> {
    if env::var("GITHUB_ACTIONS").as_deref() != Ok("true")
        || env::var("RUNNER_ENVIRONMENT").as_deref() != Ok("github-hosted")
    {
        return None;
    }
    let marker = install_root.join("state").join("acceptance-failure-stage");
    let stage = fs::read_to_string(&marker).ok()?.trim().to_owned();
    if stage != "release-deployment" || fs::remove_file(marker).is_err() {
        return None;
    }
    Some(stage)
}

fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    let _ = command;
}

fn verify_installed_release(args: &Args, client: &Client, log_path: &Path) -> Result<String> {
    let config: InstallConfig = read_json(&args.install_root.join("state").join("studio.json"))?;
    let active_release = canonical(&config.active_release)?;
    let release_directory = canonical(&args.install_root.join("releases"))?;
    if !active_release.starts_with(release_directory) {
        return Err(UpdateError::new(
            "validating",
            "The installed configuration points outside the managed releases directory.",
        ));
    }
    let metadata: ReleaseMetadata = read_json(&active_release.join("studio-release.json"))?;
    if metadata.version != args.target_version {
        return Err(UpdateError::new(
            "validating",
            "The active application release version does not match the requested version.",
        ));
    }
    if metadata.commit.is_empty() {
        return Err(UpdateError::new(
            "validating",
            "The active application release is missing its build commit identity.",
        ));
    }
    if health_reports_release(client, &args.target_version, &metadata.commit) {
        append_log(
            log_path,
            "The installed runtime already reports the target release.",
        )?;
        return Ok(metadata.commit);
    }
    append_log(
        log_path,
        "Starting the installed manager after the installer exited.",
    )?;
    let manager_path = args.install_root.join("tools").join("NGTManager.exe");
    let manager_metadata = fs::symlink_metadata(&manager_path).map_err(|_| {
        UpdateError::new(
            "validating",
            "The updated NGTManager manager executable is missing.",
        )
    })?;
    if !manager_metadata.is_file() || is_reparse(&manager_metadata) {
        return Err(UpdateError::new(
            "validating",
            "The updated NGTManager manager executable is not a regular file.",
        ));
    }
    let manager_log_path = args.install_root.join("logs").join("manager.log");
    let manager_stderr = match fs::symlink_metadata(&manager_log_path) {
        Ok(metadata) if metadata.is_file() && !is_reparse(&metadata) => {
            OpenOptions::new().append(true).open(&manager_log_path).ok()
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => OpenOptions::new()
            .create_new(true)
            .append(true)
            .open(&manager_log_path)
            .ok(),
        _ => None,
    };
    let manager_stderr_attached = manager_stderr.is_some();
    let mut command = Command::new(&manager_path);
    command
        .arg("run")
        .current_dir(&args.install_root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(manager_stderr.map_or_else(Stdio::null, Stdio::from));
    if !manager_stderr_attached {
        append_log(
            log_path,
            "The updated manager stderr could not be attached to the shared manager log.",
        )?;
    }
    hide_console(&mut command);
    let mut manager_process = command.spawn().map_err(|_| {
        UpdateError::new(
            "validating",
            "The updated NGTManager runtime could not be started.",
        )
    })?;
    append_log(
        log_path,
        &format!(
            "Started the installed manager process {}.",
            manager_process.id()
        ),
    )?;
    let deadline = Instant::now() + Duration::from_secs(10 * 60);
    let mut delay = Duration::from_secs(1);
    while Instant::now() < deadline {
        if health_reports_release(client, &args.target_version, &metadata.commit) {
            append_log(
                log_path,
                "The installed manager reached the target release health check.",
            )?;
            return Ok(metadata.commit);
        }
        if let Some(status) = manager_process.try_wait().map_err(|_| {
            UpdateError::new(
                "validating",
                "The updated NGTManager runtime startup could not be monitored.",
            )
        })? {
            if !status.success() {
                let message = format!(
                    "The updated NGTManager runtime exited with code {} before becoming healthy.",
                    exit_code(&status)
                );
                let _ = append_log(log_path, &message);
                return Err(UpdateError::new("validating", message));
            }
        }
        thread::sleep(delay);
        delay = (delay * 2).min(Duration::from_secs(15));
    }
    Err(UpdateError::new(
        "validating",
        format!(
            "The updated application did not report version {} and build commit {} within ten minutes.",
            args.target_version, metadata.commit
        ),
    ))
}

fn health_reports_release(client: &Client, version: &str, commit: &str) -> bool {
    client
        .get("http://127.0.0.1:3000/api/health")
        .timeout(Duration::from_secs(10))
        .send()
        .ok()
        .filter(|response| response.status().is_success())
        .and_then(|response| response.json::<Value>().ok())
        .is_some_and(|body| health_document_reports_release(&body, version, commit))
}

fn health_document_reports_release(body: &Value, version: &str, commit: &str) -> bool {
    body["status"] == "ok"
        && body["currentVersion"] == version
        && body["buildCommit"]
            .as_str()
            .is_some_and(|actual| actual.eq_ignore_ascii_case(commit))
}

fn setup_result_path(update_id: &str) -> Option<PathBuf> {
    is_uuid(update_id)
        .then(|| env::temp_dir().join(format!("NGTManager-setup-result-{update_id}.txt")))
}

fn setup_result_failure(path: &Path) -> Option<String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(_) => return Some("Setup returned a result that could not be read safely.".to_owned()),
    };
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() > SETUP_RESULT_LIMIT
    {
        return Some("Setup returned an invalid or oversized result file.".to_owned());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    if File::open(path)
        .and_then(|file| file.take(SETUP_RESULT_LIMIT + 1).read_to_end(&mut bytes))
        .is_err()
        || bytes.len() as u64 > SETUP_RESULT_LIMIT
    {
        return Some("Setup returned a result that could not be read safely.".to_owned());
    }
    let text = match std::str::from_utf8(&bytes) {
        Ok(text) => text,
        Err(_) => return Some("Setup returned an invalid result file.".to_owned()),
    };
    let Some((status, details)) = text.split_once('\n') else {
        return Some("Setup returned an invalid result file.".to_owned());
    };
    match status.trim_end_matches('\r') {
        "SUCCESS" => None,
        "ERROR" => {
            let details = details.split_whitespace().collect::<Vec<_>>().join(" ");
            if details.is_empty() {
                Some("NGTManager setup failed without a detailed result.".to_owned())
            } else {
                let details = redact(&details).chars().take(1800).collect::<String>();
                Some(format!("NGTManager setup failed: {details}"))
            }
        }
        _ => Some("Setup returned an invalid result file.".to_owned()),
    }
}

fn setup_result_failure_for_update(update_id: &str) -> Option<String> {
    setup_result_path(update_id).and_then(|path| setup_result_failure(&path))
}

fn remove_setup_result_for_update(update_id: &str) {
    if let Some(path) = setup_result_path(update_id) {
        let _ = fs::remove_file(path);
    }
}

fn ensure_installer_succeeded(args: &Args, installer: &ExitStatus) -> Result<()> {
    if let Some(message) = setup_result_failure_for_update(&args.update_id) {
        return Err(UpdateError::new("installing", message));
    }
    if installer.success() {
        if semver::Version::parse(&args.target_version)
            .is_ok_and(|version| (version.major, version.minor, version.patch) >= (2, 0, 25))
        {
            let registration: Value = read_json(
                &args.install_root.join("state/installer-registration.json"),
            )
            .map_err(|_| UpdateError::new("installing", "Setup registration was not confirmed."))?;
            if registration["operationId"] != args.update_id
                || registration["version"] != args.target_version
                || registration["outcome"] != "complete"
            {
                return Err(UpdateError::new(
                    "installing",
                    "Setup registration does not match this update.",
                ));
            }
        }
        remove_setup_result_for_update(&args.update_id);
        return Ok(());
    }
    Err(installer_exit_error(
        &args.install_root,
        &args.update_id,
        exit_code(installer),
    ))
}

fn installer_exit_error(install_root: &Path, update_id: &str, exit_code: String) -> UpdateError {
    UpdateError::new(
        "installing",
        format!(
            "Inno Setup exited with code {}. See {} and install-preflight.log for the original installer diagnostics.",
            exit_code,
            update_log_path(install_root, update_id)
                .with_file_name(format!("update-{}.inno.log", update_id)).display()
        ),
    )
}

fn write_progress(
    args: &Args,
    status: &'static str,
    stage: &'static str,
    fields: Value,
) -> Result<()> {
    with_update_mutex(&args.install_root, || {
        let lock_path = args.install_root.join("state").join("update.lock");
        let mut lock: Value = read_json(&lock_path)?;
        if lock["updateId"] != args.update_id
            || lock["targetVersion"] != args.target_version
            || lock["operation"] != "online-update"
        {
            return Err(UpdateError::new(
                stage,
                "The updater no longer owns the current update task.",
            ));
        }
        lock["executorPid"] = json!(std::process::id());
        lock["executorPath"] = json!(env::current_exe()?.to_string_lossy());
        lock["operation"] = json!("online-update");
        write_json_atomic(&lock_path, &lock)?;

        let status_path = args.install_root.join("state").join("update-status.json");
        let mut state: Value = read_json(&status_path)?;
        if state["updateId"] != args.update_id
            || state["targetVersion"] != args.target_version
            || state["operation"] != "online-update"
        {
            return Err(UpdateError::new(
                stage,
                "The saved task status belongs to a different update.",
            ));
        }
        complete_previous_stage(&mut state, stage);
        if !state["skippedStages"].is_array() {
            state["skippedStages"] = json!([]);
        }
        state["status"] = json!(status);
        state["stage"] = json!(stage);
        state["operation"] = json!("online-update");
        state["updateId"] = json!(args.update_id);
        state["targetVersion"] = json!(args.target_version);
        state["latestVersion"] = json!(format!("v{}", args.target_version));
        state["executorPid"] = json!(std::process::id());
        state["executorPath"] = json!(env::current_exe()?.to_string_lossy());
        state["executorAlive"] = json!(true);
        state["updatedAt"] = json!(now());
        if let Value::Object(fields) = fields {
            for (key, value) in fields {
                state[key] = value;
            }
        }
        write_json_atomic(&status_path, &state)
    })
}

fn tracked_stage(stage: &str) -> Option<&'static str> {
    match stage {
        "checking" | "reading-release" => Some("reading-release"),
        "downloading" => Some("downloading"),
        "verifying" => Some("verifying"),
        "starting-installer" => Some("starting-installer"),
        "backing-up" => Some("backing-up"),
        "preparing-release" => Some("preparing-release"),
        "verifying-backup" => Some("verifying-backup"),
        "preparing-runtime" => Some("preparing-runtime"),
        "installing" => Some("installing"),
        "validating" => Some("validating"),
        _ => None,
    }
}

fn complete_previous_stage(state: &mut Value, next_stage: &str) {
    let previous_stage = state["stage"].as_str().and_then(tracked_stage);
    let next_stage = tracked_stage(next_stage);
    if let Some(previous_stage) = previous_stage.filter(|stage| Some(*stage) != next_stage) {
        if !state["completedStages"].is_array() {
            state["completedStages"] = json!([]);
        }
        let completed = state["completedStages"]
            .as_array_mut()
            .expect("completedStages array was initialized");
        if !completed
            .iter()
            .any(|stage| stage.as_str() == Some(previous_stage))
        {
            completed.push(json!(previous_stage));
        }
    }
}

fn finish_failed(args: &Args, error: &UpdateError) -> Result<()> {
    if !args.install_root.exists() {
        return Ok(());
    }
    with_update_mutex(&args.install_root, || {
        let status_path = args.install_root.join("state").join("update-status.json");
        let lock_path = args.install_root.join("state").join("update.lock");
        let lock: Value = match read_json(&lock_path) {
            Ok(value) => value,
            Err(_) => return Ok(()),
        };
        let mut state: Value = match read_json(&status_path) {
            Ok(value) => value,
            Err(_) => return Ok(()),
        };
        if lock["updateId"] != args.update_id
            || lock["targetVersion"] != args.target_version
            || lock["operation"] != "online-update"
            || state["updateId"] != args.update_id
            || state["targetVersion"] != args.target_version
            || state["operation"] != "online-update"
        {
            return Ok(());
        }
        if state["status"] == "complete" {
            return Ok(());
        }
        let installer_stage = failure_stage(&state, error);
        state["status"] = json!("failed");
        state["stage"] = json!(installer_stage);
        state["failedStage"] = json!(installer_stage);
        if state["message"].as_str().is_none_or(str::is_empty) {
            state["message"] = json!(redact(&error.message));
        } else if let Some(message) = state["message"].as_str() {
            state["message"] = json!(redact(message));
        }
        state["exitReason"] = json!(redact(&error.message));
        state["executorAlive"] = json!(false);
        state["executorConfirmed"] = json!(true);
        state["updatedAt"] = json!(now());
        if state["recoveryStatus"].is_null() {
            state["recoveryStatus"] = json!("not-started");
        }
        if state["recoveryStatus"] == "failed"
            || args
                .install_root
                .join("state")
                .join("update-maintenance.json")
                .exists()
        {
            state["manualReview"] = json!(true);
        }
        write_json_atomic(&status_path, &state)?;
        let _ = remove_owned_downloads(&args.install_root, &args.update_id);
        Ok(())
    })
}

fn failure_stage(state: &Value, error: &UpdateError) -> String {
    state["failedStage"]
        .as_str()
        .or_else(|| {
            (state["status"] == "failed")
                .then(|| state["stage"].as_str())
                .flatten()
        })
        .filter(|stage| !stage.is_empty())
        .unwrap_or(error.stage)
        .to_owned()
}

fn remove_owned_downloads(install_root: &Path, update_id: &str) -> Result<()> {
    let directory = install_root.join("state").join("updates");
    if !directory.exists() {
        return Ok(());
    }
    let prefix = format!("{}-", update_id);
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        let owned_name = path
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with(&prefix));
        let owned_download = path.extension().is_some_and(|extension| {
            extension == "exe" || extension == "sha256" || extension == "partial"
        });
        if owned_name && owned_download && path.is_file() {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

fn parse_args() -> Result<Args> {
    let mut values = BTreeMap::new();
    let mut arguments = env::args_os().skip(1);
    while let Some(key) = arguments.next() {
        let key = key.to_string_lossy().into_owned();
        if !key.starts_with("--") {
            return Err(UpdateError::new(
                "starting",
                "Updater arguments are invalid.",
            ));
        }
        let value = arguments
            .next()
            .ok_or_else(|| UpdateError::new("starting", "Updater arguments are incomplete."))?;
        values.insert(key, value);
    }
    let take_path = |values: &mut BTreeMap<String, std::ffi::OsString>, key: &str| {
        values.remove(key).map(PathBuf::from)
    };
    let install_root = take_path(&mut values, "--install-root")
        .ok_or_else(|| UpdateError::new("starting", "The install root is required."))?;
    let release_root = take_path(&mut values, "--release-root")
        .ok_or_else(|| UpdateError::new("starting", "The active release root is required."))?;
    let take_text = |values: &mut BTreeMap<String, std::ffi::OsString>, key: &str| {
        values
            .remove(key)
            .and_then(|value| value.into_string().ok())
    };
    let update_id = take_text(&mut values, "--update-id")
        .filter(|value| is_uuid(value))
        .ok_or_else(|| UpdateError::new("starting", "The update ID is invalid."))?;
    let target_version = take_text(&mut values, "--target-version")
        .filter(|value| semver::Version::parse(value).is_ok())
        .ok_or_else(|| UpdateError::new("starting", "The target version is invalid."))?;
    let repository = take_text(&mut values, "--repository")
        .filter(|value| {
            let mut parts = value.split('/');
            matches!(
                (parts.next(), parts.next(), parts.next()),
                (Some(owner), Some(repo), None)
                    if !owner.is_empty()
                        && !repo.is_empty()
                        && owner.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                        && repo.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            )
        })
        .ok_or_else(|| UpdateError::new("starting", "The Release repository is invalid."))?;
    if !values.is_empty() {
        return Err(UpdateError::new(
            "starting",
            "Updater arguments contain unknown values.",
        ));
    }
    Ok(Args {
        install_root,
        release_root,
        update_id,
        target_version,
        repository,
    })
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<T> {
    let text = fs::read_to_string(path).map_err(|error| {
        UpdateError::new(
            "starting",
            format!("Unable to read {}: {}", path.display(), error),
        )
    })?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|error| {
        UpdateError::new(
            "starting",
            format!("Unable to parse {}: {}", path.display(), error),
        )
    })
}

fn write_json_atomic(path: &Path, value: &Value) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| UpdateError::new("running", "Update state has no parent directory."))?;
    fs::create_dir_all(parent)?;
    let temporary = path.with_extension(format!(
        "{}-{}.tmp",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)?;
    file.write_all(serde_json::to_string(value)?.as_bytes())?;
    file.sync_all()?;
    drop(file);
    if let Err(error) = replace_file(&temporary, path) {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    Ok(())
}

#[cfg(windows)]
fn replace_file(source: &Path, destination: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let destination: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let result = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        return Err(UpdateError::new(
            "running",
            "Unable to atomically save update state.",
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn replace_file(source: &Path, destination: &Path) -> Result<()> {
    fs::rename(source, destination).map_err(|error| UpdateError::new("running", error.to_string()))
}

fn with_update_mutex<T>(install_root: &Path, action: impl FnOnce() -> Result<T>) -> Result<T> {
    #[cfg(windows)]
    let _guard =
        WindowsMutex::acquire(install_root).map_err(|error| UpdateError::new("running", error))?;
    #[cfg(not(windows))]
    let _ = install_root;
    action()
}

#[cfg(all(feature = "acceptance-api", windows))]
fn update_mutex_name(install_root: &Path) -> Result<String> {
    ngt_updater::update_mutex::update_mutex_name(install_root)
        .map_err(|error| UpdateError::new("running", error))
}

fn log_update_timing(path: &Path, phase: &str, started: Instant) {
    let elapsed_ms = started.elapsed().as_millis() as u64;
    let _ = append_log(
        path,
        &format!("Update timing: phase={phase}; elapsedMs={elapsed_ms}."),
    );
    if let Some(logger) = updater_diagnostics() {
        logger.record_with_metrics(
            DiagnosticComponent::Updater,
            "info",
            "updater.phase.completed",
            phase,
            "none",
            ngt_updater::diagnostics::EventMetrics {
                elapsed_ms: Some(elapsed_ms),
                ..Default::default()
            },
        );
    }
}

fn append_log(path: &Path, message: &str) -> Result<()> {
    let line = format!("{} {}\n", now(), redact(message));
    if append_bounded_update_log(path, line.as_bytes()).is_err() {
        if let Some(logger) = updater_diagnostics() {
            logger.record(
                DiagnosticComponent::Updater,
                "warning",
                "updater.log.write_failed",
                "logging",
                "UPDATER_LOG_WRITE_FAILED",
            );
        }
    }
    Ok(())
}

fn append_bounded_update_log(path: &Path, line: &[u8]) -> std::io::Result<()> {
    let directory = path.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "missing log directory")
    })?;
    fs::create_dir_all(directory)?;
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && !is_reparse(&metadata) => {}
        Ok(_) => {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "update log is not a regular file",
            ))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let mut file = OpenOptions::new()
        .create(true)
        .read(true)
        .append(true)
        .open(path)?;
    file.try_lock_exclusive()?;
    let current = file.metadata()?.len();
    if current.saturating_add(line.len() as u64) > UPDATE_LOG_FILE_LIMIT {
        return Err(std::io::Error::new(
            std::io::ErrorKind::WriteZero,
            "update detail file quota reached",
        ));
    }
    cleanup_update_logs(directory, path, line.len() as u64)?;
    file.write_all(line)?;
    if line.windows(7).any(|window| window == b"FAILED ")
        || line.windows(9).any(|window| window == b"verified.")
        || line.windows(10).any(|window| window == b"completed.")
    {
        file.sync_data()?;
    }
    Ok(())
}

fn cleanup_update_logs(directory: &Path, current: &Path, incoming: u64) -> std::io::Result<()> {
    let now = SystemTime::now();
    let retention = Duration::from_secs(14 * 24 * 60 * 60);
    let mut files = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let update_id = name
            .strip_prefix("update-")
            .and_then(|name| name.strip_suffix(".log"));
        if path == current || !update_id.is_some_and(is_uuid) {
            continue;
        }
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() && !is_reparse(&metadata) => metadata,
            _ => continue,
        };
        files.push((
            metadata.modified().unwrap_or(UNIX_EPOCH),
            metadata.len(),
            path,
        ));
    }
    files.sort_by_key(|(modified, _, _)| *modified);
    let mut total = files.iter().map(|(_, size, _)| *size).sum::<u64>();
    total = total.saturating_add(
        fs::metadata(current)
            .map(|metadata| metadata.len())
            .unwrap_or(0),
    );
    for (modified, size, path) in files {
        let expired = now
            .duration_since(modified)
            .is_ok_and(|age| age > retention);
        if !expired && total.saturating_add(incoming) <= UPDATE_LOG_TOTAL_LIMIT {
            continue;
        }
        let candidate = match OpenOptions::new().read(true).write(true).open(&path) {
            Ok(file) if file.try_lock_exclusive().is_ok() => file,
            _ => continue,
        };
        drop(candidate);
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
    if total.saturating_add(incoming) > UPDATE_LOG_TOTAL_LIMIT {
        return Err(std::io::Error::new(
            std::io::ErrorKind::WriteZero,
            "update detail quota reached",
        ));
    }
    Ok(())
}

fn update_log_path(install_root: &Path, update_id: &str) -> PathBuf {
    install_root
        .join("logs")
        .join("updater")
        .join(format!("update-{}.log", update_id))
}

fn canonical(path: &Path) -> Result<PathBuf> {
    fs::canonicalize(path).map_err(|error| {
        UpdateError::new(
            "checking",
            format!("Unable to resolve installation path: {}", error),
        )
    })
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn hex_digest(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{:02x}", byte)).collect()
}

fn verified_checksum(text: &str, filename: &str, release_digest: Option<&str>) -> Result<String> {
    let expected = parse_checksum(text, filename)?;
    if release_digest
        .is_some_and(|digest| !digest.eq_ignore_ascii_case(&format!("sha256:{expected}")))
    {
        return Err(UpdateError::new(
            "verifying",
            "The installer checksum does not match the verified Release metadata.",
        ));
    }
    Ok(expected)
}

fn digest_matches(actual: &str, expected: &str) -> bool {
    actual.eq_ignore_ascii_case(expected)
}

fn exit_code(status: &ExitStatus) -> String {
    status
        .code()
        .map(|code| code.to_string())
        .unwrap_or_else(|| "unknown".to_owned())
}

fn redact(message: &str) -> String {
    const GITHUB_TOKEN_PREFIXES: [&str; 6] =
        ["github_pat_", "ghp_", "gho_", "ghu_", "ghs_", "ghr_"];
    let bytes = message.as_bytes();
    let mut output = String::with_capacity(message.len());
    let mut index = 0;
    while index < bytes.len() {
        if let Some((end, replacement)) = redact_header_value(message, index) {
            output.push_str(&replacement);
            index = end;
            continue;
        }
        if let Some((end, replacement)) = redact_sensitive_assignment(message, index) {
            output.push_str(&replacement);
            index = end;
            continue;
        }
        if let Some(prefix) = GITHUB_TOKEN_PREFIXES
            .iter()
            .find(|prefix| ascii_starts_with_ignore_case(message, index, prefix))
        {
            let mut end = index + prefix.len();
            while end < bytes.len() && is_token_byte(bytes[end]) {
                end += 1;
            }
            output.push_str("[redacted]");
            index = end;
            continue;
        }
        if let Some((end, replacement)) = redact_url_credentials(message, index) {
            output.push_str(&replacement);
            index = end;
            continue;
        }
        let character = message[index..]
            .chars()
            .next()
            .expect("valid UTF-8 boundary");
        output.push(character);
        index += character.len_utf8();
    }
    output
}

fn redact_header_value(message: &str, index: usize) -> Option<(usize, String)> {
    let header = ["proxy-authorization", "authorization"]
        .into_iter()
        .find(|header| ascii_starts_with_ignore_case(message, index, header))?;
    let bytes = message.as_bytes();
    let mut cursor = index + header.len();
    while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
        cursor += 1;
    }
    if cursor == bytes.len() || !matches!(bytes[cursor], b':' | b'=') {
        return None;
    }
    let delimiter = bytes[cursor] as char;
    cursor += 1;
    while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
        cursor += 1;
    }
    let scheme = ["Bearer", "Basic"]
        .into_iter()
        .find(|scheme| ascii_starts_with_ignore_case(message, cursor, scheme));
    let original_header = &message[index..index + header.len()];
    let mut replacement = format!("{}{}", original_header, delimiter);
    if let Some(scheme) = scheme {
        let after_scheme = cursor + scheme.len();
        if after_scheme < bytes.len() && bytes[after_scheme].is_ascii_whitespace() {
            let mut value_start = after_scheme;
            while value_start < bytes.len() && bytes[value_start].is_ascii_whitespace() {
                value_start += 1;
            }
            replacement.push(' ');
            replacement.push_str(scheme);
            replacement.push(' ');
            let (end, redacted) = redact_value(message, value_start);
            replacement.push_str(&redacted);
            cursor = end;
            return Some((cursor, replacement));
        }
    }
    let (end, redacted) = redact_value(message, cursor);
    replacement.push_str(&redacted);
    cursor = end;
    Some((cursor, replacement))
}

fn redact_sensitive_assignment(message: &str, index: usize) -> Option<(usize, String)> {
    let bytes = message.as_bytes();
    if index > 0 && is_identifier_byte(bytes[index - 1]) {
        return None;
    }
    let mut cursor = index;
    while cursor < bytes.len() && (is_identifier_byte(bytes[cursor]) || bytes[cursor] == b'-') {
        cursor += 1;
    }
    if cursor == index {
        return None;
    }
    let key = message[index..cursor]
        .to_ascii_lowercase()
        .replace('-', "_");
    let sensitive = [
        "token",
        "secret",
        "password",
        "passwd",
        "authorization",
        "credential",
        "private_key",
        "privatekey",
        "api_key",
        "apikey",
        "client_secret",
        "clientsecret",
        "database_url",
        "databaseurl",
        "db_url",
        "dburl",
    ]
    .iter()
    .any(|marker| key.contains(marker));
    if !sensitive {
        return None;
    }
    if index > 0
        && matches!(bytes[index - 1], b'\'' | b'"')
        && bytes.get(cursor) == Some(&bytes[index - 1])
    {
        cursor += 1;
    }
    while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
        cursor += 1;
    }
    if cursor == bytes.len() || !matches!(bytes[cursor], b'=' | b':') {
        return None;
    }
    cursor += 1;
    while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
        cursor += 1;
    }
    let (end, redacted) = redact_value(message, cursor);
    if end == cursor {
        return None;
    }
    Some((end, format!("{}{}", &message[index..cursor], redacted)))
}

fn redact_value(message: &str, start: usize) -> (usize, String) {
    let bytes = message.as_bytes();
    if start >= bytes.len() {
        return (start, String::new());
    }
    if matches!(bytes[start], b'\'' | b'"') {
        let quote = bytes[start];
        let mut end = start + 1;
        while end < bytes.len() {
            if bytes[end] == b'\\' && end + 1 < bytes.len() {
                end += 2;
                continue;
            }
            if bytes[end] == quote {
                return (
                    end + 1,
                    format!("{}[redacted]{}", quote as char, quote as char),
                );
            }
            end += 1;
        }
        return (end, format!("{}[redacted]", quote as char));
    }
    let mut end = start;
    while end < bytes.len() && !is_secret_delimiter(bytes[end]) {
        end += 1;
    }
    if end == start {
        (end, String::new())
    } else {
        (end, "[redacted]".to_owned())
    }
}

fn redact_url_credentials(message: &str, index: usize) -> Option<(usize, String)> {
    if index > 0 && is_identifier_byte(message.as_bytes()[index - 1]) {
        return None;
    }
    let bytes = message.as_bytes();
    let mut authority_start = index;
    if !bytes.get(authority_start)?.is_ascii_alphabetic() {
        return None;
    }
    authority_start += 1;
    while authority_start < bytes.len()
        && (bytes[authority_start].is_ascii_alphanumeric()
            || matches!(bytes[authority_start], b'+' | b'-' | b'.'))
    {
        authority_start += 1;
    }
    if message.get(authority_start..authority_start + 3)? != "://" {
        return None;
    }
    let start_of_authority = authority_start + 3;
    let mut end = start_of_authority;
    while end < bytes.len()
        && !matches!(
            bytes[end],
            b'/' | b'?' | b'#' | b' ' | b'\t' | b'\r' | b'\n' | b'\'' | b'"' | b')'
        )
    {
        end += 1;
    }
    let authority = &message[start_of_authority..end];
    let user_info_end = authority.rfind('@')?;
    let user_info = &authority[..user_info_end];
    if !user_info.contains(':') {
        return None;
    }
    Some((
        end,
        format!(
            "{}://[redacted]@{}",
            &message[index..authority_start],
            &authority[user_info_end + 1..]
        ),
    ))
}

fn ascii_starts_with_ignore_case(value: &str, index: usize, needle: &str) -> bool {
    value
        .as_bytes()
        .get(index..index.saturating_add(needle.len()))
        .is_some_and(|candidate| candidate.eq_ignore_ascii_case(needle.as_bytes()))
}

fn is_identifier_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn is_token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')
}

fn is_secret_delimiter(byte: u8) -> bool {
    byte.is_ascii_whitespace() || matches!(byte, b',' | b';' | b'\'' | b'"' | b')')
}

#[cfg(all(feature = "acceptance-api", windows))]
fn run_acceptance_diagnostic() -> Option<ExitCode> {
    use std::ffi::OsStr;
    let mut arguments = env::args_os().skip(1);
    let command = arguments.next()?;
    if command != OsStr::new("--test-mutex-name") {
        return None;
    }
    let Some(root) = arguments.next().map(PathBuf::from) else {
        return Some(ExitCode::FAILURE);
    };
    let Some(output_path) = arguments.next().map(PathBuf::from) else {
        return Some(ExitCode::FAILURE);
    };
    if arguments.next().is_some() {
        return Some(ExitCode::FAILURE);
    }
    let (diagnostic, success) = acceptance_mutex_diagnostic(update_mutex_name(&root));
    match fs::write(output_path, diagnostic) {
        Ok(()) => Some(if success {
            ExitCode::SUCCESS
        } else {
            ExitCode::FAILURE
        }),
        Err(_) => Some(ExitCode::from(2)),
    }
}

fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updated_runtime_health_must_match_version_and_commit() {
        let expected = json!({
            "status": "ok",
            "currentVersion": "2.0.26",
            "buildCommit": "ABC123"
        });
        assert!(health_document_reports_release(
            &expected, "2.0.26", "abc123"
        ));
        assert!(!health_document_reports_release(
            &expected, "2.0.25", "abc123"
        ));
        assert!(!health_document_reports_release(
            &expected,
            "2.0.26",
            "different"
        ));
        assert!(!health_document_reports_release(
            &json!({"status":"ok"}),
            "2.0.26",
            "abc123"
        ));
    }

    #[test]
    fn completes_the_previous_update_step_once_on_stage_change() {
        let mut state = json!({
            "stage": "checking",
            "completedStages": []
        });

        complete_previous_stage(&mut state, "downloading");
        complete_previous_stage(&mut state, "downloading");

        assert_eq!(state["completedStages"], json!(["reading-release"]));
    }

    #[test]
    fn reads_legacy_release_metadata_without_a_commit() {
        let metadata: ReleaseMetadata =
            serde_json::from_value(json!({ "version": "2.0.19" })).unwrap();

        assert_eq!(metadata.version, "2.0.19");
        assert!(metadata.commit.is_empty());
    }

    #[test]
    fn update_log_cleanup_removes_only_uuid_named_logs() {
        let root = std::env::temp_dir().join(format!(
            "ngt-update-log-cleanup-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let owned = root.join("update-12345678-1234-1234-1234-123456789abc.log");
        let unrelated = root.join("update-customer-backup.log");
        fs::write(&owned, b"owned").unwrap();
        fs::write(&unrelated, b"unrelated").unwrap();
        OpenOptions::new()
            .write(true)
            .open(&owned)
            .unwrap()
            .set_len(3 * 1024 * 1024)
            .unwrap();
        OpenOptions::new()
            .write(true)
            .open(&unrelated)
            .unwrap()
            .set_len(1024 * 1024)
            .unwrap();

        cleanup_update_logs(&root, &root.join("update-current.log"), 4 * 1024 * 1024).unwrap();

        assert!(!owned.exists());
        assert!(unrelated.exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn completes_validation_when_the_update_enters_its_terminal_state() {
        let mut state = json!({
            "stage": "validating",
            "completedStages": ["reading-release", "installing"]
        });

        complete_previous_stage(&mut state, "complete");

        assert_eq!(
            state["completedStages"],
            json!(["reading-release", "installing", "validating"])
        );
    }

    #[cfg(windows)]
    #[test]
    fn same_volume_compares_drive_prefix_case_insensitively() {
        assert!(same_volume(
            Path::new(r"C:\NGT\Install"),
            Path::new(r"c:\NGT\Data"),
        ));
        assert!(!same_volume(
            Path::new(r"C:\NGT\Install"),
            Path::new(r"D:\NGT\Data"),
        ));
        assert!(!same_volume(
            Path::new("relative"),
            Path::new(r"C:\NGT\Data"),
        ));
    }

    #[test]
    fn acceptance_mutex_diagnostic_preserves_success_and_failure_details() {
        assert_eq!(
            acceptance_mutex_diagnostic(Ok("Global\\NGTStudioUpdate-test".to_owned())),
            ("OK\nGlobal\\NGTStudioUpdate-test".to_owned(), true)
        );
        assert_eq!(
            acceptance_mutex_diagnostic(Err(UpdateError::new("checking", "path unavailable"))),
            ("ERROR checking: path unavailable".to_owned(), false)
        );
    }

    #[test]
    fn checksum_requires_matching_filename_and_sha256() {
        assert_eq!(
            parse_checksum(
                "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  update.exe",
                "update.exe"
            )
            .unwrap(),
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
        );
        assert!(parse_checksum("abcd  update.exe", "update.exe").is_err());
        assert!(parse_checksum(&format!("{}  other.exe", "a".repeat(64)), "update.exe").is_err());
        assert!(parse_checksum(
            &format!("{}  update.exe extra", "a".repeat(64)),
            "update.exe"
        )
        .is_err());
    }

    #[test]
    fn validates_checksum_metadata_before_downloading_the_installer() {
        let hash = "a".repeat(64);
        let text = format!("{hash}  update.exe");
        assert_eq!(verified_checksum(&text, "update.exe", None).unwrap(), hash);
        assert!(verified_checksum(
            &text,
            "update.exe",
            Some(&format!("sha256:{}", hash.to_uppercase()))
        )
        .is_ok());
        assert!(verified_checksum(
            &text,
            "update.exe",
            Some(&format!("sha256:{}", "b".repeat(64)))
        )
        .is_err());
        assert!(verified_checksum(&text, "other.exe", None).is_err());
    }

    #[test]
    fn release_requires_the_exact_version_and_complete_asset_inventory() {
        let tag = "v2.1.0";
        let names = [
            format!("ngt-studio-windows-{}.zip", tag),
            format!("ngt-studio-windows-{}.zip.sha256", tag),
            format!("ngt-studio-runtime-{}.zip", tag),
            format!("ngt-studio-runtime-{}.zip.sha256", tag),
            format!("ngt-studio-windows-setup-{}.exe", tag),
            format!("ngt-studio-windows-setup-{}.exe.sha256", tag),
        ];
        let release = Release {
            tag_name: tag.to_owned(),
            body: Some(format!(
                "<!-- ngt-release-build:v1 tag={} sha={} version=2.1.0 identity={} -->",
                tag,
                "a".repeat(40),
                "b".repeat(64)
            )),
            draft: true,
            assets: names
                .iter()
                .enumerate()
                .map(|(id, name)| Asset {
                    id: id as u64,
                    name: name.clone(),
                    size: 10,
                    digest: None,
                })
                .collect(),
        };
        let args = Args {
            install_root: PathBuf::new(),
            release_root: PathBuf::new(),
            update_id: "00000000-0000-4000-8000-000000000001".to_owned(),
            target_version: "2.1.0".to_owned(),
            repository: "JayWangsj/ngt1".to_owned(),
        };
        assert!(validate_release(&release, &args).is_ok());
        let mut incomplete = release;
        incomplete.assets.pop();
        assert!(validate_release(&incomplete, &args).is_err());
    }

    #[test]
    fn draft_release_lookup_falls_back_to_graphql_and_fetches_by_id() {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let responses = [
                (
                    "GET /repos/owner/repo/releases/tags/v2.1.0 HTTP/1.1",
                    404,
                    "Not Found",
                    r#"{"message":"Not Found"}"#,
                ),
                (
                    "POST /graphql HTTP/1.1",
                    200,
                    "OK",
                    r#"{"data":{"repository":{"release":{"databaseId":42,"isDraft":true}}}}"#,
                ),
                (
                    "GET /repos/owner/repo/releases/42 HTTP/1.1",
                    200,
                    "OK",
                    r#"{"tag_name":"v2.1.0","draft":true,"body":"draft","assets":[]}"#,
                ),
            ];

            for (index, (expected_request, status, reason, body)) in
                responses.into_iter().enumerate()
            {
                let deadline = Instant::now() + Duration::from_secs(10);
                let (mut stream, _) = loop {
                    match listener.accept() {
                        Ok(connection) => break connection,
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            assert!(Instant::now() < deadline, "updater request timed out");
                            thread::sleep(Duration::from_millis(10));
                        }
                        Err(error) => panic!("failed to accept updater request: {error}"),
                    }
                };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request = String::new();
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                request.push_str(&line);
                let mut content_length = 0;
                loop {
                    line.clear();
                    if reader.read_line(&mut line).unwrap() == 0 || line.trim().is_empty() {
                        break;
                    }
                    if let Some((name, value)) = line.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            content_length = value.trim().parse::<usize>().unwrap();
                        }
                    }
                }
                let mut request_body = vec![0; content_length];
                reader.read_exact(&mut request_body).unwrap();
                drop(reader);

                assert_eq!(request.trim(), expected_request);
                if index == 1 {
                    let query: Value = serde_json::from_slice(&request_body).unwrap();
                    assert_eq!(query["variables"]["tagName"], "v2.1.0");
                    assert!(query["query"]
                        .as_str()
                        .unwrap()
                        .contains("release(tagName:"));
                }
                let headers = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                stream.write_all(headers.as_bytes()).unwrap();
                stream.write_all(body.as_bytes()).unwrap();
            }
        });

        let client = Client::builder().no_proxy().build().unwrap();
        let args = Args {
            install_root: PathBuf::new(),
            release_root: PathBuf::new(),
            update_id: "00000000-0000-4000-8000-000000000001".to_owned(),
            target_version: "2.1.0".to_owned(),
            repository: "owner/repo".to_owned(),
        };
        let release = get_release_at(&client, &args, None, &format!("http://{address}")).unwrap();

        server.join().unwrap();
        assert_eq!(release.tag_name, "v2.1.0");
        assert!(release.draft);
    }

    #[test]
    fn task_id_is_strictly_validated() {
        assert!(is_uuid("fbe63b6c-5400-41f4-b682-a83238ed879b"));
        assert!(!is_uuid("../bad"));
        assert!(!is_uuid("00000000-0000-0000-0000-000000000000/other"));
    }

    #[test]
    fn updater_process_lease_is_exclusive_and_released_with_the_handle() {
        let root = env::temp_dir().join(format!(
            "ngt-updater-process-lease-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let args = Args {
            install_root: root.clone(),
            release_root: PathBuf::new(),
            update_id: "00000000-0000-4000-8000-000000000001".to_owned(),
            target_version: "2.1.0".to_owned(),
            repository: "owner/repo".to_owned(),
        };
        let active = UpdateProcessLease::acquire(&args).unwrap();
        assert!(UpdateProcessLease::acquire(&args).is_err());
        drop(active);
        assert!(UpdateProcessLease::acquire(&args).is_ok());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn install_space_estimate_counts_nested_files() {
        let root = env::temp_dir().join(format!(
            "ngt-updater-size-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(root.join("nested")).unwrap();
        fs::write(root.join("small.bin"), b"12345").unwrap();
        fs::write(root.join("nested").join("larger.bin"), b"1234567890").unwrap();
        assert_eq!(directory_size(&root).unwrap(), 15);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn installer_progress_is_scoped_to_the_active_task() {
        assert_eq!(
            installer_progress(
                "18:41 NGT_PROGRESS|task|candidate_verification|44|434|0|212|1200|13300|230000000",
                "task"
            ),
            Some((
                "candidate_verification".into(),
                Some(212),
                Some(1200),
                Some(13300),
                Some(230000000)
            ))
        );
        assert!(installer_progress("NGT_PROGRESS|previous|stop_runtime|2|5|0", "task").is_none());
        assert!(installer_progress("NGT_PROGRESS|task|invalid phase|2|5|0", "task").is_none());
    }

    #[test]
    fn installer_exit_failure_keeps_the_installer_stage_and_log_location() {
        let error = installer_exit_error(
            Path::new("C:\\NGT"),
            "00000000-0000-4000-8000-000000000001",
            "23".to_owned(),
        );
        assert_eq!(error.stage, "installing");
        assert!(error.message.contains("code 23"));
        assert!(error
            .message
            .contains("update-00000000-0000-4000-8000-000000000001.inno.log"));
        assert!(error.message.contains("install-preflight.log"));
    }

    #[test]
    fn setup_core_error_is_reported_instead_of_a_stale_registration_mismatch() {
        #[cfg(windows)]
        fn successful_status() -> ExitStatus {
            use std::os::windows::process::ExitStatusExt;
            ExitStatus::from_raw(0)
        }
        #[cfg(unix)]
        fn successful_status() -> ExitStatus {
            use std::os::unix::process::ExitStatusExt;
            ExitStatus::from_raw(0)
        }

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let update_id = format!(
            "{:08x}-{:04x}-4000-8000-{:012x}",
            std::process::id(),
            (nonce >> 48) & 0xffff,
            nonce & 0x0000_ffff_ffff_ffff
        );
        let root = env::temp_dir().join(format!("ngt-updater-setup-result-{update_id}"));
        let result_path = setup_result_path(&update_id).unwrap();
        fs::create_dir_all(root.join("state")).unwrap();
        fs::write(
            root.join("state/installer-registration.json"),
            json!({"operationId":"previous", "version":"2.0.29", "outcome":"complete"}).to_string(),
        )
        .unwrap();
        fs::write(
            &result_path,
            "ERROR\nUnable to open release file node_modules/example.js: The system cannot find the file specified.\n",
        )
        .unwrap();
        let args = Args {
            install_root: root.clone(),
            release_root: root.clone(),
            update_id,
            target_version: "2.0.29".to_owned(),
            repository: "JayWangsj/ngt1".to_owned(),
        };

        let error = ensure_installer_succeeded(&args, &successful_status()).unwrap_err();

        assert_eq!(error.stage, "installing");
        assert!(error.message.contains("node_modules/example.js"));
        assert!(!error.message.contains("registration does not match"));
        let _ = fs::remove_file(result_path);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn updater_redacts_complete_secrets_and_quoted_values() {
        let message = redact(
            "Authorization: Bearer   abc123; password=\"hunter2\"; \"password\" : \"json-secret\"; \"databaseUrl\":\"postgres://dbuser:dbpass@example.com/app\" url=https://user:pass@example.com/path token=ghp_abcdefghijklmnopqrstuvwxyz",
        );
        assert!(message.contains("Authorization: Bearer [redacted]"));
        assert!(message.contains("password=\"[redacted]\""));
        assert!(message.contains("\"password\" : \"[redacted]\""));
        assert!(message.contains("\"databaseUrl\":\"[redacted]\""));
        assert!(message.contains("https://[redacted]@example.com/path"));
        assert!(message.contains("token=[redacted]"));
        for secret in [
            "abc123",
            "hunter2",
            "json-secret",
            "dbuser:dbpass",
            "user:pass",
            "ghp_abcdefghijklmnopqrstuvwxyz",
        ] {
            assert!(!message.contains(secret));
        }
    }

    #[test]
    fn installer_failure_does_not_inherit_a_stale_backup_stage() {
        let installer_error = UpdateError::new("installing", "installer failed");
        assert_eq!(
            failure_stage(
                &json!({ "status": "installing", "stage": "backing-up" }),
                &installer_error
            ),
            "installing"
        );
        assert_eq!(
            failure_stage(
                &json!({ "status": "failed", "stage": "preflight", "failedStage": "preflight" }),
                &installer_error
            ),
            "preflight"
        );
    }

    #[test]
    fn mutex_root_normalization_handles_verbatim_and_unc_paths() {
        assert_eq!(
            normalize_mutex_root(r"\\?\C:\NGT\Install\"),
            r"c:\ngt\install"
        );
        assert_eq!(
            normalize_mutex_root(r"\\?\UNC\server\share\NGT\"),
            r"\\server\share\ngt"
        );
    }

    #[test]
    fn completed_update_state_is_not_downgraded_by_late_failure() {
        let root = env::temp_dir().join(format!(
            "ngt-updater-complete-state-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(root.join("state")).unwrap();
        let update_id = "00000000-0000-4000-8000-000000000001";
        let state = root.join("state").join("update-status.json");
        fs::write(
            &state,
            json!({"status":"complete", "updateId":update_id, "stage":"complete"}).to_string(),
        )
        .unwrap();
        let args = Args {
            install_root: root.clone(),
            release_root: root.clone(),
            update_id: update_id.to_owned(),
            target_version: "2.1.0".to_owned(),
            repository: "JayWangsj/ngt1".to_owned(),
        };
        finish_failed(&args, &UpdateError::new("running", "late log failure")).unwrap();
        let saved: Value = read_json(&state).unwrap();
        assert_eq!(saved["status"], "complete");
        assert_eq!(saved["stage"], "complete");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_update_cleanup_removes_only_current_downloads() {
        let root = env::temp_dir().join(format!(
            "ngt-updater-owned-downloads-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let updates = root.join("state").join("updates");
        fs::create_dir_all(&updates).unwrap();
        let update_id = "00000000-0000-4000-8000-000000000001";
        fs::write(
            updates.join(format!("{}-setup.exe", update_id)),
            b"installer",
        )
        .unwrap();
        fs::write(
            updates.join(format!("{}-setup.exe.sha256", update_id)),
            b"checksum",
        )
        .unwrap();
        fs::write(
            updates.join("00000000-0000-4000-8000-000000000002-setup.exe"),
            b"other",
        )
        .unwrap();
        fs::write(updates.join(format!("{}-backup.zip", update_id)), b"backup").unwrap();
        remove_owned_downloads(&root, update_id).unwrap();
        assert!(!updates.join(format!("{}-setup.exe", update_id)).exists());
        assert!(!updates
            .join(format!("{}-setup.exe.sha256", update_id))
            .exists());
        assert!(updates
            .join("00000000-0000-4000-8000-000000000002-setup.exe")
            .exists());
        assert!(updates.join(format!("{}-backup.zip", update_id)).exists());
        fs::remove_dir_all(root).unwrap();
    }
}
