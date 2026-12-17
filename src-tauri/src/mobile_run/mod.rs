//! Local MobileRun worker. Admission and termination remain owned by Tauri.
pub(crate) mod config;
mod job;
pub(crate) mod requests;
pub(crate) mod setup;
pub(crate) mod trace;

use crate::{adb, device_task_coordinator, error::AppError, error_codes as codes};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::oneshot;
use tokio::time::{sleep_until, timeout, Instant};

const ENGINE: &str = "MobileRunAgent";
const EVENT: &str = "mobile-run-updated";
const PORTAL_IME: &str = "com.mobilerun.portal/.input.MobilerunKeyboardIME";

pub(super) fn error(code: &'static str) -> AppError {
    AppError::new(code)
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Status {
    Submitting,
    Queued,
    Running,
    Stopping,
    Completed,
    Failed,
    Stopped,
    TimedOut,
}

#[derive(Clone, Serialize)]
struct Step {
    number: usize,
    actions: [String; 1],
    #[serde(rename = "callId", skip_serializing_if = "Option::is_none")]
    call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<trace::CallState>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    id: String,
    serial: String,
    goal: String,
    started_at: u64,
    ended_at: Option<u64>,
    timeout_seconds: u64,
    max_steps: u16,
    seq: u64,
    status: Status,
    phase: Phase,
    phase_started_at: u64,
    steps: Vec<Step>,
    result: Option<String>,
    error: Option<AppError>,
}

struct Active {
    stop: Option<oneshot::Sender<()>>,
    job: Option<job::Job>,
}

struct State {
    task: Option<Task>,
    active: Option<Active>,
    setup_job: Option<job::Job>,
    recent: VecDeque<String>,
    shutdown: bool,
}

static STATE: Mutex<State> = Mutex::new(State {
    task: None,
    active: None,
    setup_job: None,
    recent: VecDeque::new(),
    shutdown: false,
});

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn publish(app: &AppHandle, task: &mut Task) -> Task {
    task.seq += 1;
    let snapshot = task.clone();
    let _ = app.emit(EVENT, &snapshot);
    snapshot
}

fn update(app: &AppHandle, id: &str, change: impl FnOnce(&mut Task)) {
    let mut state = STATE.lock().unwrap();
    if let Some(task) = state
        .task
        .as_mut()
        .filter(|task| task.id == id && task.status != Status::Stopping)
    {
        change(task);
        publish(app, task);
    }
}

fn checkout() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn runtime(app: &AppHandle) -> Option<(PathBuf, PathBuf, PathBuf)> {
    if !cfg!(windows) {
        return None;
    }
    let root = if cfg!(debug_assertions) {
        checkout().join(".local").join("mobilerun")
    } else {
        app.path().app_local_data_dir().ok()?.join("mobilerun")
    };
    if !root.join("ready-0.7.4").is_file() {
        return None;
    }
    // Run the base interpreter with the isolated venv packages. On Windows the
    // venv executable is a redirector that can spawn before job assignment.
    let venv = root.join("venv");
    let descriptor = std::fs::read_to_string(venv.join("pyvenv.cfg")).ok()?;
    let setting = |key: &str| descriptor.lines().find_map(|line| line.strip_prefix(key));
    let python = match setting("executable = ") {
        Some(path) => PathBuf::from(path),
        None => PathBuf::from(setting("home = ")?).join("python.exe"),
    };
    let packages = venv.join("Lib").join("site-packages");
    (python.is_absolute() && python.is_file() && packages.is_dir())
        .then_some((root, python, packages))
}

fn command(app: &AppHandle, adb_path: &str) -> Result<Command, AppError> {
    let (root, python, packages) = runtime(app).ok_or_else(|| error(codes::MOBILE_RUN_RUNTIME))?;
    let resources = if cfg!(debug_assertions) {
        checkout()
    } else {
        app.path()
            .resource_dir()
            .map_err(|_| error(codes::MOBILE_RUN_RUNTIME))?
    };
    let worker = resources.join("mobile-run-worker").join("worker.py");
    if !worker.is_file() {
        return Err(error(codes::MOBILE_RUN_RUNTIME));
    }
    let mut worker_command = Command::new(python);
    #[cfg(windows)]
    worker_command.creation_flags(0x08000000);
    worker_command
        .args(["-I", "-S", "-B", "-u", "-c",
            "import runpy,site,sys; site.addsitedir(sys.argv.pop(1)); runpy.run_path(sys.argv.pop(1), run_name='__main__')"])
        .arg(packages)
        .arg(worker)
        .current_dir(root)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for (key, _) in std::env::vars_os() {
        let upper = key.to_string_lossy().to_ascii_uppercase();
        if upper.starts_with("MOBILERUN_") || upper.starts_with("DROIDRUN_") {
            worker_command.env_remove(key);
        }
    }
    // The SDK uses an ADB socket and may use a binary for helper operations.
    if let Some(parent) = std::path::Path::new(adb_path)
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
    {
        let existing = std::env::var_os("PATH").unwrap_or_default();
        let path = std::env::join_paths(
            std::iter::once(parent.to_owned()).chain(std::env::split_paths(&existing)),
        )
        .map_err(|_| error(codes::MOBILE_RUN_RUNTIME))?;
        worker_command.env("PATH", path);
    }
    worker_command.env("ADBUTILS_ADB_PATH", adb_path);
    // async-adbutils opens its own socket. Translate the ADB CLI's endpoint
    // overrides so selecting a serial always refers to the same ADB server.
    if let Ok(socket) = std::env::var("ADB_SERVER_SOCKET") {
        let endpoint = socket
            .strip_prefix("tcp:")
            .ok_or_else(|| error(codes::MOBILE_RUN_DEVICE))?;
        let (host, port) = endpoint.rsplit_once(':').unwrap_or(("127.0.0.1", endpoint));
        let port = port
            .parse::<u16>()
            .ok()
            .filter(|port| *port != 0)
            .ok_or_else(|| error(codes::MOBILE_RUN_DEVICE))?;
        worker_command.env("ANDROID_ADB_SERVER_HOST", host.trim_matches(['[', ']']));
        worker_command.env("ANDROID_ADB_SERVER_PORT", port.to_string());
    } else {
        worker_command.env(
            "ANDROID_ADB_SERVER_HOST",
            std::env::var_os("ANDROID_ADB_SERVER_ADDRESS").unwrap_or_else(|| "127.0.0.1".into()),
        );
    }
    Ok(worker_command)
}

fn valid_serial(serial: &str) -> bool {
    !serial.is_empty()
        && serial.len() <= 256
        && serial
            .bytes()
            .all(|value| value.is_ascii_alphanumeric() || b"_.:[]-".contains(&value))
}

fn spawn_worker(command: &mut Command) -> std::io::Result<(job::Job, Child)> {
    let job = job::Job::new()?;
    let mut child = command.spawn()?;
    if let Err(error) = job.attach(&child) {
        let _ = child.start_kill();
        return Err(error);
    }
    Ok((job, child))
}

#[tauri::command]
pub async fn mobile_run_start(
    app: AppHandle,
    request_id: String,
    serial: String,
    goal: String,
) -> Result<Task, AppError> {
    start(app, request_id, serial, goal)
}

fn start(
    app: AppHandle,
    request_id: String,
    serial: String,
    goal: String,
) -> Result<Task, AppError> {
    if uuid::Uuid::parse_str(&request_id).is_err()
        || !valid_serial(&serial)
        || goal.trim().is_empty()
        || goal.chars().count() > 8000
    {
        return Err(error(codes::MOBILE_RUN_INPUT));
    }
    let config = config::load()?;
    if config.key.is_empty() {
        return Err(error(codes::MOBILE_RUN_KEY));
    }
    let adb_path = adb::resolve_adb_path(&app)?;
    let mut command = command(&app, &adb_path)?;
    let mut state = STATE.lock().unwrap();
    if state.shutdown {
        return Err(error(codes::MOBILE_RUN_STALE));
    }
    if let Some(task) = state.task.as_ref().filter(|task| task.id == request_id) {
        return if task.serial == serial && task.goal == goal {
            Ok(task.clone())
        } else {
            Err(error(codes::MOBILE_RUN_INPUT))
        };
    }
    if state.recent.contains(&request_id) {
        return Err(error(codes::MOBILE_RUN_STALE));
    }
    device_task_coordinator::acquire(ENGINE, &request_id, &serial)
        .map_err(|_| error(codes::MOBILE_RUN_BUSY))?;
    let (job, child) = match spawn_worker(&mut command) {
        Ok(process) => process,
        Err(_) => {
            device_task_coordinator::release(ENGINE, &request_id);
            return Err(error(codes::MOBILE_RUN_RUNTIME));
        }
    };
    let (stop, receiver) = oneshot::channel();
    state.active = Some(Active {
        stop: Some(stop),
        job: Some(job),
    });
    state.recent.push_back(request_id.clone());
    if state.recent.len() > 128 {
        state.recent.pop_front();
    }
    let mut task = Task {
        id: request_id,
        serial,
        goal,
        started_at: now(),
        ended_at: None,
        timeout_seconds: config.timeout_seconds,
        max_steps: config.max_steps,
        seq: 0,
        status: Status::Submitting,
        phase: Phase::Starting,
        phase_started_at: now(),
        steps: Vec::new(),
        result: None,
        error: None,
    };
    let deadline = Instant::now() + Duration::from_secs(config.timeout_seconds);
    let initial = publish(&app, &mut task);
    trace::begin(&task.id);
    state.task = Some(task.clone());
    tauri::async_runtime::spawn(supervise(
        app, task, config, child, receiver, deadline, adb_path,
    ));
    Ok(initial)
}

#[tauri::command]
pub fn mobile_run_snapshot() -> Option<Task> {
    STATE.lock().unwrap().task.clone()
}

#[tauri::command]
pub fn mobile_run_stop(app: AppHandle, task_id: String) -> Result<Task, AppError> {
    stop(app, task_id)
}

fn stop(app: AppHandle, task_id: String) -> Result<Task, AppError> {
    let mut state = STATE.lock().unwrap();
    if state.task.as_ref().is_none_or(|task| task.id != task_id) {
        return Err(error(codes::MOBILE_RUN_STALE));
    }
    let stop = state.active.as_mut().and_then(|active| active.stop.take());
    let task = state
        .task
        .as_mut()
        .ok_or_else(|| error(codes::MOBILE_RUN_STALE))?;
    if let Some(stop) = stop {
        let _ = stop.send(());
        task.status = Status::Stopping;
        return Ok(publish(&app, task));
    }
    Ok(task.clone())
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Record {
    Trace {
        event: Box<trace::Detail>,
    },
    Phase {
        phase: Phase,
    },
    Step {
        action: Action,
        success: bool,
    },
    Result {
        success: bool,
        message: String,
    },
    Failed {
        code: Failure,
        #[serde(rename = "httpStatus")]
        http_status: Option<u16>,
        exception: Option<String>,
        reason: Option<String>,
        attempts: Option<u8>,
        #[serde(rename = "elapsedMs")]
        elapsed_ms: Option<u32>,
        recovered: Option<bool>,
    },
}

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Starting,
    Loading,
    Device,
    Retrying,
    Recovering,
    Connecting,
    Observing,
    Model,
    Action,
    Finishing,
}

impl Phase {
    fn watchdog(self) -> Option<(Duration, &'static str)> {
        let (seconds, code) = match self {
            Self::Starting | Self::Loading => (30, codes::MOBILE_RUN_STARTUP_TIMEOUT),
            Self::Device
            | Self::Retrying
            | Self::Recovering
            | Self::Connecting
            | Self::Observing => (45, codes::MOBILE_RUN_DEVICE_TIMEOUT),
            _ => return None,
        };
        Some((Duration::from_secs(seconds), code))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Click,
    LongPress,
    OpenApp,
    Swipe,
    SystemButton,
    TypeText,
    Wait,
    Other,
}

impl Action {
    fn name(self) -> &'static str {
        match self {
            Self::Click => "click",
            Self::LongPress => "long_press",
            Self::OpenApp => "open_app",
            Self::Swipe => "swipe",
            Self::SystemButton => "system_button",
            Self::TypeText => "type_text",
            Self::Wait => "wait",
            Self::Other => "other",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Failure {
    Runtime,
    Device,
    Portal,
    PortalUnavailable,
    SetupDownload,
    SetupInstall,
    Accessibility,
    Keyboard,
    Model,
    Execution,
}

impl Failure {
    fn code(self) -> &'static str {
        match self {
            Self::Runtime => codes::MOBILE_RUN_RUNTIME,
            Self::Device => codes::MOBILE_RUN_DEVICE,
            Self::Portal => codes::MOBILE_RUN_PORTAL,
            Self::PortalUnavailable => codes::MOBILE_RUN_PORTAL_UNAVAILABLE,
            Self::SetupDownload => codes::MOBILE_RUN_SETUP_DOWNLOAD,
            Self::SetupInstall => codes::MOBILE_RUN_SETUP_INSTALL,
            Self::Accessibility => codes::MOBILE_RUN_ACCESSIBILITY,
            Self::Keyboard => codes::MOBILE_RUN_KEYBOARD,
            Self::Model => codes::MOBILE_RUN_MODEL,
            Self::Execution => codes::MOBILE_RUN_FAILED,
        }
    }
}

struct Outcome {
    status: Status,
    result: Option<String>,
    error: Option<AppError>,
}

impl Outcome {
    fn failed(error: AppError) -> Self {
        Self {
            status: Status::Failed,
            result: None,
            error: Some(error),
        }
    }
}

async fn receive(
    app: &AppHandle,
    task: &Task,
    key: &str,
    stdout: tokio::process::ChildStdout,
) -> Outcome {
    let protocol = || error(codes::MOBILE_RUN_PROTOCOL);
    let mut reader = BufReader::new(stdout);
    let mut line = Vec::new();
    let mut phase = task.phase;
    let mut entered_at = Instant::now();
    loop {
        line.clear();
        let mut bounded = (&mut reader).take(32_769);
        let record = bounded.read_until(b'\n', &mut line);
        let read = if let Some((duration, code)) = phase.watchdog() {
            match tokio::time::timeout_at(entered_at + duration, record).await {
                Ok(read) => read,
                Err(_) => return Outcome::failed(error(code)),
            }
        } else {
            record.await
        };
        match read {
            Ok(length) if (1..=32_768).contains(&length) && line.last() == Some(&b'\n') => (),
            _ => return Outcome::failed(protocol()),
        }
        match serde_json::from_slice(&line) {
            Ok(Record::Trace { mut event }) => {
                if trace::record(app, &task.id, &mut event, key) {
                    update(app, &task.id, |task| {
                        let action = match event.tool.as_str() {
                            "click" | "click_at" | "click_area" => "click",
                            "long_press" | "long_press_at" => "long_press",
                            "type_text" | "type_text_direct" => "type_text",
                            "open_app" => "open_app",
                            "swipe" => "swipe",
                            "system_button" => "system_button",
                            "wait" => "wait",
                            _ => "other",
                        };
                        let result = if event.state == trace::CallState::Succeeded {
                            "ok"
                        } else {
                            "failed"
                        };
                        if let Some(step) = task
                            .steps
                            .iter_mut()
                            .find(|step| step.call_id.as_ref() == Some(&event.call_id))
                        {
                            step.actions = [format!("{action}:{result}")];
                            step.state = Some(event.state);
                        } else if task.steps.len() < 500 {
                            task.steps.push(Step {
                                number: task.steps.len() + 1,
                                actions: [format!("{action}:{result}")],
                                call_id: Some(event.call_id.clone()),
                                state: Some(event.state),
                            });
                        }
                    });
                }
            }
            Ok(Record::Phase { phase: next }) => {
                if phase != next {
                    phase = next;
                    entered_at = Instant::now();
                    update(app, &task.id, |task| {
                        task.phase = next;
                        task.phase_started_at = now();
                        task.status = match next {
                            Phase::Starting | Phase::Loading => Status::Submitting,
                            Phase::Device | Phase::Retrying | Phase::Recovering => Status::Queued,
                            _ => Status::Running,
                        };
                    });
                }
            }
            Ok(Record::Step { action, success }) => update(app, &task.id, |task| {
                if task.steps.len() < 500 {
                    let result = if success { "ok" } else { "failed" };
                    task.steps.push(Step {
                        number: task.steps.len() + 1,
                        actions: [format!("{}:{result}", action.name())],
                        call_id: None,
                        state: None,
                    });
                }
            }),
            Ok(Record::Result { success, message }) => {
                let result = message
                    .replace(key, "[redacted]")
                    .chars()
                    .take(2000)
                    .collect::<String>();
                return Outcome {
                    status: if success {
                        Status::Completed
                    } else {
                        Status::Failed
                    },
                    result: (!result.is_empty()).then_some(result),
                    error: (!success).then(|| error(codes::MOBILE_RUN_FAILED)),
                };
            }
            Ok(Record::Failed {
                code,
                http_status,
                exception,
                reason,
                attempts,
                elapsed_ms,
                recovered,
            }) => {
                let mut err = error(code.code());
                if let Some(reason) = reason.filter(|value| {
                    matches!(
                        value.as_str(),
                        "timeout"
                            | "connection_failed"
                            | "invalid_state"
                            | "restore_failed"
                            | "settings_write_failed"
                            | "accessibility_disabled"
                    )
                }) {
                    err = err.param("reason", reason);
                }
                if let Some(attempts) = attempts.filter(|value| *value <= 4) {
                    err = err.param("attempts", attempts);
                }
                if let Some(elapsed_ms) = elapsed_ms {
                    err = err.param("elapsedMs", elapsed_ms);
                }
                if let Some(recovered) = recovered {
                    err = err.param("recoveryAttempted", u8::from(recovered));
                }
                if let Some(status) = http_status.filter(|status| (300..=599).contains(status)) {
                    err = err.param("httpStatus", status);
                }
                if let Some(kind) = exception.filter(|kind| {
                    kind.len() <= 80
                        && !kind.contains(key)
                        && kind
                            .bytes()
                            .all(|value| value.is_ascii_alphanumeric() || value == b'_')
                }) {
                    err = err.param("exception", kind);
                }
                return Outcome::failed(err);
            }
            Err(_) => return Outcome::failed(protocol()),
        }
    }
}

async fn supervise(
    app: AppHandle,
    task: Task,
    config: config::Config,
    mut child: Child,
    mut stop: oneshot::Receiver<()>,
    deadline: Instant,
    adb_path: String,
) {
    let capture_dir = requests::begin(&task.id).ok();
    let request = json!({
        "version": 2, "serial": task.serial, "goal": task.goal, "url": config.url, "adbPath": adb_path,
        "model": config.model, "key": config.key, "maxSteps": task.max_steps,
        "timeoutSeconds": task.timeout_seconds, "vision": config.vision, "reasoning": config.reasoning,
        "captureDir": capture_dir,
    });
    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let mut previous_ime = None;
    let work = async {
        if let (Some(input), Some(output)) = (&mut stdin, stdout) {
            previous_ime = active_ime(&app, &adb_path, &task.serial).await;
            if previous_ime.is_none() {
                return Outcome::failed(error(codes::MOBILE_RUN_DEVICE));
            }
            let message = format!("{request}\n");
            match timeout(Duration::from_secs(5), input.write_all(message.as_bytes())).await {
                Ok(Ok(())) => return receive(&app, &task, &config.key, output).await,
                Err(_) => return Outcome::failed(error(codes::MOBILE_RUN_STARTUP_TIMEOUT)),
                Ok(Err(_)) => {}
            }
        }
        Outcome::failed(error(codes::MOBILE_RUN_PROTOCOL))
    };
    let mut outcome = tokio::select! {
        biased;
        _ = &mut stop => Outcome { status: Status::Stopped, result: None, error: None },
        _ = sleep_until(deadline) => Outcome { status: Status::TimedOut, result: None, error: None },
        result = work => result,
    };
    // EOF requests cooperative cancellation. The job also contains any SDK
    // subprocesses, so a wedged SDK cannot retain the device after forced stop.
    drop(stdin);
    let exited = timeout(Duration::from_secs(3), child.wait()).await;
    let job = STATE
        .lock()
        .unwrap()
        .active
        .as_mut()
        .and_then(|active| active.job.take());
    drop(job);
    if exited.is_err() {
        let _ = child.kill().await;
        if outcome.status == Status::Completed {
            outcome = Outcome::failed(error(codes::MOBILE_RUN_PROTOCOL));
        }
    } else if outcome.status == Status::Completed
        && !matches!(exited, Ok(Ok(status)) if status.success())
    {
        outcome = Outcome::failed(error(codes::MOBILE_RUN_PROTOCOL));
    }
    if let Some(ime) = previous_ime.filter(|ime| !ime.is_empty() && !is_owned_ime(ime)) {
        if active_ime(&app, &adb_path, &task.serial)
            .await
            .as_deref()
            .is_some_and(is_owned_ime)
        {
            adb_shell(&app, &adb_path, &task.serial, &["ime", "set", &ime]).await;
        }
    }
    let mut state = STATE.lock().unwrap();
    state.active = None;
    device_task_coordinator::release(ENGINE, &task.id);
    if let Some(task) = state.task.as_mut().filter(|current| current.id == task.id) {
        task.ended_at = Some(now());
        trace::interrupt(&app, &task.id, task.ended_at.unwrap_or(task.started_at));
        for step in &mut task.steps {
            if step.state == Some(trace::CallState::Running) {
                step.state = Some(trace::CallState::Interrupted);
            }
        }
        if task.status == Status::Stopping {
            task.status = Status::Stopped;
        } else {
            task.status = outcome.status;
            task.result = outcome.result;
            task.error = outcome.error;
        }
        publish(&app, task);
    }
}

fn is_owned_ime(ime: &str) -> bool {
    ime == PORTAL_IME
        || ime == "com.mobilerun.portal/com.mobilerun.portal.input.MobilerunKeyboardIME"
}

async fn active_ime(app: &AppHandle, adb_path: &str, serial: &str) -> Option<String> {
    let output = adb_shell(
        app,
        adb_path,
        serial,
        &["settings", "get", "secure", "default_input_method"],
    )
    .await?;
    let ime = output.trim();
    if ime == "null" {
        return Some(String::new());
    }
    let (package, class) = ime.split_once('/')?;
    if ime.len() > 255
        || package.is_empty()
        || class.is_empty()
        || !package
            .bytes()
            .chain(class.bytes())
            .all(|byte| byte.is_ascii_alphanumeric() || b"._$".contains(&byte))
    {
        return None;
    }
    Some(ime.to_owned())
}

async fn adb_shell(app: &AppHandle, adb_path: &str, serial: &str, args: &[&str]) -> Option<String> {
    let mut adb = adb::prepare_async_command(app, adb_path);
    let output = timeout(
        Duration::from_secs(3),
        adb.args(["-s", serial, "shell"])
            .args(args)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

pub async fn shutdown() {
    {
        let mut state = STATE.lock().unwrap();
        state.shutdown = true;
        drop(state.setup_job.take());
        if let Some(stop) = state.active.as_mut().and_then(|active| active.stop.take()) {
            let _ = stop.send(());
        }
    }
    let _ = timeout(Duration::from_secs(10), async {
        while STATE.lock().unwrap().active.is_some() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
    drop(STATE.lock().unwrap().active.take());
    requests::clear();
}

#[cfg(test)]
mod portal_protocol_tests {
    use super::*;

    #[test]
    fn accepts_recovery_progress_and_bounded_failure_diagnostics() {
        for phase in ["retrying", "recovering"] {
            let record: Record =
                serde_json::from_value(json!({"type": "phase", "phase": phase})).unwrap();
            assert!(matches!(record, Record::Phase { .. }));
        }
        let record: Record = serde_json::from_value(json!({
            "type": "failed", "code": "portal_unavailable", "reason": "timeout",
            "attempts": 4, "elapsedMs": 28000, "recovered": true,
            "exception": "TimeoutError"
        }))
        .unwrap();
        assert!(matches!(
            record,
            Record::Failed {
                attempts: Some(4),
                elapsed_ms: Some(28000),
                ..
            }
        ));
        let legacy: Record =
            serde_json::from_value(json!({"type": "failed", "code": "device"})).unwrap();
        assert!(matches!(legacy, Record::Failed { attempts: None, .. }));
    }
}
