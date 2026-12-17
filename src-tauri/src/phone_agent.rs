//! Native owner of PhoneAgent secrets, task identity and worker lifetimes.
use crate::{adb, error::AppError, error_codes as codes};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};

pub const BASE_URL: &str = "https://open.bigmodel.cn/api/paas/v4";
pub const MODEL: &str = "autoglm-phone";
const MAX_LINE: usize = 65_536;
const MAX_STEPS: usize = 500;
const EVENT: &str = "phone-agent-updated";

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskLimits {
    pub max_steps: usize,
    pub timeout_seconds: u64,
}
impl Default for TaskLimits {
    fn default() -> Self {
        Self {
            max_steps: 30,
            timeout_seconds: 600,
        }
    }
}
impl TaskLimits {
    fn validate(self) -> Result<Self, AppError> {
        if !(1..=MAX_STEPS).contains(&self.max_steps)
            || !(60..=7200).contains(&self.timeout_seconds)
            || !self.timeout_seconds.is_multiple_of(60)
        {
            return Err(failure(codes::PHONE_LIMITS));
        }
        Ok(self)
    }
}

#[derive(Clone, Serialize)]
pub struct Config {
    pub configured: bool,
    pub remembered: bool,
    pub credential_available: bool,
}
#[derive(Clone, Serialize)]
pub struct Step {
    pub index: usize,
    pub action: String,
    pub status: String,
    pub message: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Intervention {
    pub id: String,
    pub kind: String,
    pub message: String,
}
#[derive(Clone, Serialize)]
pub struct TaskSnapshot {
    pub limits: TaskLimits,
    pub task_id: String,
    pub request_id: String,
    pub serial: String,
    pub task: String,
    pub status: String,
    pub phase: String,
    pub seq: u64,
    pub started_at: u64,
    pub ended_at: Option<u64>,
    pub steps: Vec<Step>,
    pub result: Option<String>,
    pub error: Option<AppError>,
    pub intervention: Option<Intervention>,
}
impl TaskSnapshot {
    fn active(&self) -> bool {
        !matches!(
            self.status.as_str(),
            "completed" | "failed" | "stopped" | "limit_reached"
        )
    }
}
struct ManagerState {
    key: Option<String>,
    remembered: bool,
    loaded: bool,
    key_revision: u64,
    task: Option<TaskSnapshot>,
    control: Option<mpsc::SyncSender<Value>>,
    pid: Option<u32>,
    counter: u64,
    requests: VecDeque<String>,
    shutting_down: bool,
}
static STATE: OnceLock<Mutex<ManagerState>> = OnceLock::new();
fn state() -> &'static Mutex<ManagerState> {
    STATE.get_or_init(|| {
        Mutex::new(ManagerState {
            key: None,
            remembered: false,
            loaded: false,
            key_revision: 0,
            task: None,
            control: None,
            pid: None,
            counter: 0,
            requests: VecDeque::new(),
            shutting_down: false,
        })
    })
}
static CREDENTIAL_LOCK: Mutex<()> = Mutex::new(());
fn failure(code: &'static str) -> AppError {
    AppError::new(code)
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
fn publish(app: &AppHandle, s: &mut ManagerState) {
    if let Some(t) = s.task.as_mut() {
        t.seq += 1;
        let _ = app.emit(EVENT, t.clone());
    }
}
fn worker_error(code: &str) -> AppError {
    failure(match code {
        "runtime_missing" | "dependency_missing" => codes::PHONE_RUNTIME,
        "device_unavailable" => codes::PHONE_DEVICE,
        "keyboard_missing" => codes::PHONE_KEYBOARD,
        "model_auth" => codes::PHONE_AUTH,
        "model_timeout" => codes::PHONE_TIMEOUT,
        "model_rate_limit" => codes::PHONE_RATE,
        "model_failed" => codes::PHONE_MODEL,
        "action_failed" => codes::PHONE_ACTION,
        "parse_failed" | "protocol_error" => codes::PHONE_PROTOCOL,
        _ => codes::PHONE_FAILED,
    })
}

#[tauri::command]
pub fn phone_agent_config() -> Config {
    let pending = {
        let mut s = state().lock().unwrap();
        if s.loaded {
            None
        } else {
            s.loaded = true;
            Some(s.key_revision)
        }
    };
    if let Some(revision) = pending {
        let _guard = CREDENTIAL_LOCK.lock().unwrap();
        let stored = credentials::read();
        let mut s = state().lock().unwrap();
        if s.key_revision == revision {
            if let Ok(Some(key)) = stored {
                s.key = Some(key);
                s.remembered = true;
            }
        }
    }
    let s = state().lock().unwrap();
    Config {
        configured: s.key.is_some(),
        remembered: s.remembered,
        credential_available: cfg!(windows),
    }
}
#[tauri::command]
pub fn phone_agent_save_config(api_key: String, remember: bool) -> Result<Config, AppError> {
    let key = api_key.trim();
    if key.is_empty() || key.len() > 4096 || key.chars().any(char::is_control) {
        return Err(failure(codes::PHONE_KEY));
    }
    let _guard = CREDENTIAL_LOCK.lock().unwrap();
    if remember {
        credentials::write(key)?;
    } else {
        credentials::delete()?;
    }
    let mut s = state().lock().unwrap();
    s.key_revision += 1;
    s.key = Some(key.to_owned());
    s.remembered = remember;
    s.loaded = true;
    Ok(Config {
        configured: true,
        remembered: remember,
        credential_available: cfg!(windows),
    })
}
#[tauri::command]
pub fn phone_agent_clear_config() -> Result<Config, AppError> {
    let _guard = CREDENTIAL_LOCK.lock().unwrap();
    credentials::delete()?;
    let mut s = state().lock().unwrap();
    s.key_revision += 1;
    s.key = None;
    s.remembered = false;
    s.loaded = true;
    Ok(Config {
        configured: false,
        remembered: false,
        credential_available: cfg!(windows),
    })
}
#[tauri::command]
pub fn phone_agent_snapshot() -> Option<TaskSnapshot> {
    state().lock().unwrap().task.clone()
}

fn worker_command(app: &AppHandle, preflight: bool) -> Result<Command, AppError> {
    let resources = app
        .path()
        .resource_dir()
        .map_err(|_| failure(codes::PHONE_RUNTIME))?;
    let development = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    let worker = if cfg!(debug_assertions) {
        development.join("phone-agent-worker").join("worker.py")
    } else {
        resources.join("phone-agent-worker").join("worker.py")
    };
    let runtime = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("phone-agent-runtime")
    } else {
        resources.join("phone-agent-runtime")
    };
    let override_python = if cfg!(debug_assertions) {
        std::env::var_os("ADB_GUI_PHONE_AGENT_PYTHON").map(PathBuf::from)
    } else {
        None
    };
    let python = override_python.clone().unwrap_or_else(|| {
        runtime.join(if cfg!(windows) {
            "python.exe"
        } else {
            "bin/python3"
        })
    });
    if override_python.is_none() && !runtime.join(".ready").is_file() {
        return Err(failure(codes::PHONE_RUNTIME));
    }
    if !worker.is_file() || !python.is_file() {
        return Err(failure(codes::PHONE_RUNTIME));
    }
    let adb_path = adb::resolve_adb_path(app)?;
    // Reuse the exact ADB environment, including the bundled Linux library path.
    let adb_command = adb::prepare_command(app, &adb_path);
    let mut command = Command::new(python);
    for (name, value) in adb_command.get_envs() {
        if let Some(value) = value {
            command.env(name, value);
        } else {
            command.env_remove(name);
        }
    }
    command
        // The embedded interpreter ignores PYTHON* environment variables via
        // its ._pth isolation. Use -B so imports cannot write into watched resources.
        .arg("-B")
        .arg("-u")
        .arg(worker)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1");
    if preflight {
        command.arg("--preflight");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    Ok(command)
}
fn write_message(writer: &mut impl Write, message: &Value) -> Result<(), AppError> {
    serde_json::to_writer(&mut *writer, message).map_err(|_| failure(codes::PHONE_PROTOCOL))?;
    writer
        .write_all(b"\n")
        .and_then(|_| writer.flush())
        .map_err(|_| failure(codes::PHONE_PROTOCOL))
}
fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x08000000)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .args(["-KILL", "--", &format!("-{pid}")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}
fn discard_stderr(child: &mut Child) {
    if let Some(mut stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut buffer = [0; 4096];
            while let Ok(n) = stderr.read(&mut buffer) {
                if n == 0 {
                    break;
                }
            }
        });
    }
}
fn read_record(reader: &mut impl BufRead) -> Result<Option<Value>, AppError> {
    let mut bytes = Vec::new();
    let n = reader
        .take((MAX_LINE + 1) as u64)
        .read_until(b'\n', &mut bytes)
        .map_err(|_| failure(codes::PHONE_PROTOCOL))?;
    if n == 0 {
        return Ok(None);
    }
    if n > MAX_LINE || bytes.last() != Some(&b'\n') {
        return Err(failure(codes::PHONE_PROTOCOL));
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| failure(codes::PHONE_PROTOCOL))
}

#[tauri::command]
pub async fn phone_agent_preflight(app: AppHandle, serial: String) -> Result<Value, AppError> {
    tauri::async_runtime::spawn_blocking(move||{
        if serial.is_empty()||serial.contains('\0'){return Err(failure(codes::PHONE_DEVICE));}
        let adb_path=adb::resolve_adb_path(&app)?;
        let mut child=worker_command(&app,true)?.spawn().map_err(|_|failure(codes::PHONE_RUNTIME))?;
        let pid=child.id();discard_stderr(&mut child);
        let mut stdin=child.stdin.take().ok_or_else(||failure(codes::PHONE_PROTOCOL))?;
        let start=json!({"version":1,"type":"start","task_id":"preflight","serial":serial,"adb_path":adb_path,"base_url":BASE_URL,"model":MODEL,"max_steps":TaskLimits::default().max_steps});
        if let Err(e)=write_message(&mut stdin,&start){kill_tree(pid);let _=child.wait();return Err(e);}drop(stdin);
        let stdout=child.stdout.take().ok_or_else(||failure(codes::PHONE_PROTOCOL))?;
        let(tx,rx)=mpsc::channel();std::thread::spawn(move||{let _=tx.send(read_record(&mut BufReader::new(stdout)));});
        let record=rx.recv_timeout(Duration::from_secs(30));
        if child.try_wait().ok().flatten().is_none(){kill_tree(pid);}let _=child.wait();
        let record=record.map_err(|_|failure(codes::PHONE_TIMEOUT))??.ok_or_else(||failure(codes::PHONE_PROTOCOL))?;
        if record["version"]!=1||record["type"]!="preflight"{return Err(failure(codes::PHONE_PROTOCOL));}
        Ok(record["payload"].clone())
    }).await.map_err(|_|failure(codes::PHONE_FAILED))?
}

#[tauri::command]
pub fn phone_agent_start(
    app: AppHandle,
    request_id: String,
    serial: String,
    task: String,
    limits: Option<TaskLimits>,
) -> Result<TaskSnapshot, AppError> {
    let limits = limits.unwrap_or_default().validate()?;
    if request_id.is_empty()
        || request_id.len() > 128
        || serial.is_empty()
        || serial.len() > 1024
        || serial.contains('\0')
        || task.trim().is_empty()
        || task.chars().count() > 8000
    {
        return Err(failure(codes::PHONE_INPUT));
    }
    phone_agent_config();
    let adb_path = adb::resolve_adb_path(&app)?;
    let mut command = worker_command(&app, false)?;
    let mut s = state().lock().unwrap();
    if s.shutting_down {
        return Err(failure(codes::PHONE_STALE));
    }
    if let Some(t) = &s.task {
        if t.request_id == request_id {
            if t.serial == serial && t.task == task {
                return Ok(t.clone());
            }
            return Err(failure(codes::PHONE_INPUT));
        }
        if t.active() {
            return Err(failure(codes::PHONE_BUSY));
        }
    }
    if s.requests.contains(&request_id) {
        return Err(failure(codes::PHONE_STALE));
    }
    let key = s.key.clone().ok_or_else(|| failure(codes::PHONE_KEY))?;
    s.counter += 1;
    let task_id = format!("phone-{}-{}", now(), s.counter);
    crate::device_task_coordinator::acquire("PhoneAgent", &task_id, &serial)
        .map_err(|engine| failure(codes::PHONE_BUSY).param("owner", engine))?;
    let snapshot = TaskSnapshot {
        limits,
        task_id: task_id.clone(),
        request_id,
        serial: serial.clone(),
        task: task.clone(),
        status: "preparing".into(),
        phase: "preparing".into(),
        seq: 0,
        started_at: now(),
        ended_at: None,
        steps: vec![],
        result: None,
        error: None,
        intervention: None,
    };
    s.requests.push_back(snapshot.request_id.clone());
    if s.requests.len() > 128 {
        s.requests.pop_front();
    }
    let (tx, rx) = mpsc::sync_channel(16);
    s.control = Some(tx);
    s.task = Some(snapshot);
    publish(&app, &mut s);
    let initial = s.task.clone().ok_or_else(|| failure(codes::PHONE_FAILED))?;
    drop(s);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(_) => {
            finish(
                &app,
                &task_id,
                "failed",
                Some(failure(codes::PHONE_RUNTIME)),
            );
            return Err(failure(codes::PHONE_RUNTIME));
        }
    };
    {
        let mut s = state().lock().unwrap();
        if s.shutting_down {
            kill_tree(child.id());
            let _ = child.wait();
            drop(s);
            finish(&app, &task_id, "stopped", None);
            return Err(failure(codes::PHONE_STALE));
        }
        s.pid = Some(child.id());
    }
    std::thread::spawn(move || {
        let start = json!({"version":1,"type":"start","task_id":task_id,"serial":serial,"task":task,"api_key":key,"adb_path":adb_path,"base_url":BASE_URL,"model":MODEL,"max_steps":limits.max_steps,"timeout_seconds":limits.timeout_seconds});
        supervise(&app, &task_id, &mut child, rx, start, &key, limits);
    });
    Ok(initial)
}

#[tauri::command]
pub fn phone_agent_stop(app: AppHandle, task_id: String) -> Result<TaskSnapshot, AppError> {
    let mut s = state().lock().unwrap();
    let t = s
        .task
        .as_ref()
        .filter(|t| t.task_id == task_id)
        .ok_or_else(|| failure(codes::PHONE_STALE))?;
    if !t.active() || t.status == "stopping" {
        return Ok(t.clone());
    }
    s.control
        .as_ref()
        .ok_or_else(|| failure(codes::PHONE_STALE))?
        .send(json!({"version":1,"type":"stop","task_id":task_id}))
        .map_err(|_| failure(codes::PHONE_STALE))?;
    if let Some(t) = s.task.as_mut() {
        t.status = "stopping".into();
        t.intervention = None;
    }
    publish(&app, &mut s);
    s.task.clone().ok_or_else(|| failure(codes::PHONE_STALE))
}
#[tauri::command]
pub fn phone_agent_respond(
    app: AppHandle,
    task_id: String,
    intervention_id: String,
    decision: bool,
) -> Result<TaskSnapshot, AppError> {
    let mut s = state().lock().unwrap();
    let t = s
        .task
        .as_ref()
        .filter(|t| t.task_id == task_id && t.active() && t.status != "stopping")
        .ok_or_else(|| failure(codes::PHONE_STALE))?;
    if t.intervention.as_ref().map(|i| i.id.as_str()) != Some(intervention_id.as_str()) {
        return Err(failure(codes::PHONE_STALE));
    }
    s.control.as_ref().ok_or_else(||failure(codes::PHONE_STALE))?.send(json!({"version":1,"type":"respond","task_id":task_id,"intervention_id":intervention_id,"decision":decision})).map_err(|_|failure(codes::PHONE_STALE))?;
    if let Some(t) = s.task.as_mut() {
        t.intervention = None;
        t.status = if decision { "running" } else { "stopping" }.into();
    }
    publish(&app, &mut s);
    s.task.clone().ok_or_else(|| failure(codes::PHONE_STALE))
}

#[derive(Deserialize)]
struct Record {
    version: u8,
    task_id: String,
    seq: u64,
    #[serde(rename = "type")]
    kind: String,
    payload: Value,
}
fn text(v: &Value, key: &str) -> Result<String, AppError> {
    let s = v[key]
        .as_str()
        .ok_or_else(|| failure(codes::PHONE_PROTOCOL))?;
    if s.len() > 16000 {
        return Err(failure(codes::PHONE_PROTOCOL));
    }
    Ok(s.to_owned())
}
fn reduce(t: &mut TaskSnapshot, record: Record, key: &str) -> Result<Option<String>, AppError> {
    if record.version != 1 || record.task_id != t.task_id {
        return Err(failure(codes::PHONE_PROTOCOL));
    }
    let p = &record.payload;
    let stopping = t.status == "stopping";
    match record.kind.as_str() {
        "task_started" => {
            if !stopping {
                t.status = "running".into();
            }
        }
        "phase_changed" => {
            let phase = text(p, "phase")?;
            if !matches!(
                phase.as_str(),
                "preparing"
                    | "observing"
                    | "capture_retrying"
                    | "model"
                    | "retrying"
                    | "protocol_retrying"
                    | "parsing"
                    | "executing"
                    | "waiting"
            ) {
                return Err(failure(codes::PHONE_PROTOCOL));
            }
            t.phase = phase;
        }
        "action_proposed" | "action_finished" => {
            let index = p["index"]
                .as_u64()
                .filter(|i| *i > 0 && *i <= t.limits.max_steps as u64)
                .ok_or_else(|| failure(codes::PHONE_PROTOCOL))? as usize;
            let action = text(p, "action")?;
            if !t.steps.iter().any(|s| s.index == index) {
                if index != t.steps.len() + 1 {
                    return Err(failure(codes::PHONE_PROTOCOL));
                }
                t.steps.push(Step {
                    index,
                    action: action.clone(),
                    status: "running".into(),
                    message: None,
                });
            }
            if let Some(step) = t.steps.iter_mut().find(|s| s.index == index) {
                if step.action != action {
                    return Err(failure(codes::PHONE_PROTOCOL));
                }
                if record.kind == "action_finished" {
                    let success = p["success"]
                        .as_bool()
                        .ok_or_else(|| failure(codes::PHONE_PROTOCOL))?;
                    step.status = if success { "completed" } else { "failed" }.into();
                    step.message = p["message"]
                        .as_str()
                        .map(|s| s.replace(key, "[redacted]").chars().take(8000).collect());
                    if !success {
                        t.error = Some(failure(codes::PHONE_ACTION));
                        return Ok(Some("failed".into()));
                    }
                }
            }
        }
        "intervention_required" => {
            if !stopping {
                let i: Intervention = serde_json::from_value(p.clone())
                    .map_err(|_| failure(codes::PHONE_PROTOCOL))?;
                if !matches!(i.kind.as_str(), "confirmation" | "takeover")
                    || i.id.len() > 128
                    || i.message.len() > 16000
                {
                    return Err(failure(codes::PHONE_PROTOCOL));
                }
                t.status = format!("awaiting_{}", i.kind);
                t.intervention = Some(Intervention {
                    message: i.message.replace(key, "[redacted]"),
                    ..i
                });
            }
        }
        "task_finished" => {
            let outcome = text(p, "outcome")?;
            if !matches!(outcome.as_str(), "completed" | "failed" | "limit_reached") {
                return Err(failure(codes::PHONE_PROTOCOL));
            }
            t.result = Some(text(p, "message")?.replace(key, "[redacted]"));
            if outcome == "failed" && t.error.is_none() {
                t.error = Some(failure(codes::PHONE_FAILED));
            }
            return Ok(Some(if stopping {
                "stopped".into()
            } else if t.error.is_some() {
                "failed".into()
            } else {
                outcome
            }));
        }
        "task_failed" => {
            let code = text(p, "code")?;
            let mut error =
                worker_error(&code).param("workerCode", code.replace(key, "[redacted]"));
            // A bounded allowlist, never a raw model body, command or traceback.
            for name in [
                "reason",
                "exception",
                "httpStatus",
                "serviceCode",
                "operation",
                "exitCode",
                "attempt",
                "networkCause",
                "causeException",
                "osCode",
                "appName",
                "package",
                "actionName",
                "parameter",
                "captureMethod",
                "imageBytes",
                "payloadKind",
            ] {
                if let Some(value) = p["diagnostic"][name].as_str() {
                    error = error.param(
                        name,
                        value
                            .replace(key, "[redacted]")
                            .chars()
                            .take(80)
                            .collect::<String>(),
                    );
                } else if let Some(value) = p["diagnostic"][name].as_i64() {
                    error = error.param(name, value);
                }
            }
            for step in t.steps.iter_mut().filter(|step| step.status == "running") {
                step.status = "failed".into();
            }
            t.error = Some(error);
            return Ok(Some(if stopping { "stopped" } else { "failed" }.into()));
        }
        "task_stopped" => return Ok(Some("stopped".into())),
        _ => return Err(failure(codes::PHONE_PROTOCOL)),
    }
    Ok(None)
}
fn supervise(
    app: &AppHandle,
    id: &str,
    child: &mut Child,
    controls: mpsc::Receiver<Value>,
    start: Value,
    key: &str,
    limits: TaskLimits,
) {
    discard_stderr(child);
    let pid = child.id();
    let Some(mut stdin) = child.stdin.take() else {
        kill_tree(pid);
        let _ = child.wait();
        finish(app, id, "failed", Some(failure(codes::PHONE_PROTOCOL)));
        return;
    };
    let Some(stdout) = child.stdout.take() else {
        kill_tree(pid);
        let _ = child.wait();
        finish(app, id, "failed", Some(failure(codes::PHONE_PROTOCOL)));
        return;
    };
    let (tx, rx) = mpsc::sync_channel(32);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let result = read_record(&mut reader);
            let ended = !matches!(result, Ok(Some(_)));
            if tx.send(result).is_err() || ended {
                break;
            }
        }
    });
    let mut error = write_message(&mut stdin, &start).err();
    let began = Instant::now();
    let task_timeout = Duration::from_secs(limits.timeout_seconds);
    let mut stopping = None;
    let mut terminal: Option<String> = None;
    let mut timed_out = false;
    let mut worker_seq = 0;
    let mut exited = None;
    let mut exit_observed = None;
    let mut eof = false;
    loop {
        while let Ok(control) = controls.try_recv() {
            if control["type"] == "stop" || control["decision"] == false {
                stopping.get_or_insert_with(Instant::now);
            }
            if let Err(e) = write_message(&mut stdin, &control) {
                error = Some(e);
            }
        }
        if began.elapsed() > task_timeout && terminal.is_none() {
            timed_out = true;
            terminal = Some("limit_reached".into());
            stopping.get_or_insert_with(Instant::now);
            let _ = write_message(&mut stdin, &json!({"version":1,"type":"stop","task_id":id}));
        }
        if error.is_some() || stopping.is_some_and(|at| at.elapsed() > Duration::from_secs(3)) {
            kill_tree(pid);
        }
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(Ok(Some(value))) => {
                let record = serde_json::from_value::<Record>(value);
                match record {
                    Ok(record) if record.seq > worker_seq => {
                        worker_seq = record.seq;
                        let mut s = state().lock().unwrap();
                        if let Some(t) = s.task.as_mut().filter(|t| t.task_id == id) {
                            match reduce(t, record, key) {
                                Ok(Some(outcome)) => {
                                    if !timed_out || outcome == "failed" {
                                        terminal = Some(outcome);
                                    }
                                    stopping.get_or_insert_with(Instant::now);
                                }
                                Ok(None) => {}
                                Err(e) => error = Some(e),
                            }
                            publish(app, &mut s);
                        }
                    }
                    _ => error = Some(failure(codes::PHONE_PROTOCOL)),
                }
            }
            Ok(Err(e)) => {
                error = Some(e);
                eof = true;
            }
            Ok(Ok(None)) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                eof = true;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if eof && terminal.is_none() {
            error.get_or_insert_with(|| failure(codes::PHONE_FAILED));
        }
        if exited.is_none() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    exited = Some(status);
                    exit_observed = Some(Instant::now());
                }
                Ok(None) => {}
                Err(_) => {
                    error = Some(failure(codes::PHONE_FAILED));
                    kill_tree(pid);
                    break;
                }
            }
        }
        // The reader may still have queued terminal records after the OS reports exit.
        if exited.is_some() && eof {
            break;
        }
        if exit_observed.is_some_and(|at: Instant| at.elapsed() > Duration::from_secs(3)) {
            kill_tree(pid);
            error.get_or_insert_with(|| failure(codes::PHONE_PROTOCOL));
            break;
        }
        if eof {
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    let _ = child.wait();
    if terminal.is_none() && error.is_none() {
        error = Some(failure(codes::PHONE_FAILED));
    }
    if exited.is_some_and(|status| !status.success())
        && terminal.as_deref() != Some("stopped")
        && terminal.as_deref() != Some("limit_reached")
    {
        error.get_or_insert_with(|| failure(codes::PHONE_FAILED));
    }
    let cancelled = state()
        .lock()
        .unwrap()
        .task
        .as_ref()
        .is_some_and(|t| t.task_id == id && t.status == "stopping");
    let outcome = if cancelled {
        "stopped"
    } else if error.is_some() {
        "failed"
    } else {
        terminal.as_deref().unwrap_or("failed")
    };
    finish(app, id, outcome, error);
}
fn finish(app: &AppHandle, id: &str, outcome: &str, error: Option<AppError>) {
    crate::device_task_coordinator::release("PhoneAgent", id);
    let mut s = state().lock().unwrap();
    if let Some(t) = s.task.as_mut().filter(|t| t.task_id == id) {
        t.status = outcome.into();
        t.ended_at = Some(now());
        t.intervention = None;
        for step in t.steps.iter_mut().filter(|step| step.status == "running") {
            step.status = "interrupted".into();
        }
        if error.is_some() {
            t.error = error;
        }
        s.control = None;
        s.pid = None;
        publish(app, &mut s);
    }
}
pub fn shutdown() {
    let mut s = state().lock().unwrap();
    s.shutting_down = true;
    if let Some(tx) = &s.control {
        let _ = tx
            .send(json!({"version":1,"type":"stop","task_id":s.task.as_ref().map(|t|&t.task_id)}));
    }
    let pid = s.pid;
    drop(s);
    if let Some(pid) = pid {
        kill_tree(pid);
    }
}
pub fn check_device_operation(serial: &str, args: &[&str]) -> Result<(), AppError> {
    if is_mutating(args) {
        if let Some(engine) = crate::device_task_coordinator::busy(serial) {
            return Err(failure(codes::PHONE_BUSY).param("owner", engine));
        }
    }
    let s = state().lock().unwrap();
    if s.task
        .as_ref()
        .is_some_and(|t| t.active() && t.serial == serial)
        && is_mutating(args)
    {
        return Err(failure(codes::PHONE_BUSY));
    }
    Ok(())
}
fn is_mutating(args: &[&str]) -> bool {
    if matches!(
        args.first().copied(),
        Some("install" | "uninstall" | "push" | "reboot" | "root" | "remount" | "tcpip" | "usb")
    ) {
        return true;
    }
    if args.first() != Some(&"shell") {
        return false;
    }
    match args.get(1).copied() {
        Some(
            "getprop" | "dumpsys" | "wm" | "cat" | "ls" | "stat" | "df" | "du" | "ps" | "pidof"
            | "top",
        ) => false,
        Some("settings") => args.get(2) != Some(&"get"),
        Some("pm") => !matches!(args.get(2).copied(), Some("list" | "path")),
        Some("cmd") => {
            !(args.get(2) == Some(&"package")
                && matches!(
                    args.get(3).copied(),
                    Some("resolve-activity" | "query-activities")
                ))
        }
        Some("ime") => args.get(2) != Some(&"list"),
        // Unknown shell programs may alter the current screen or app state.
        _ => true,
    }
}

#[cfg(not(windows))]
mod credentials {
    use super::*;
    pub fn read() -> Result<Option<String>, AppError> {
        Ok(None)
    }
    pub fn write(_: &str) -> Result<(), AppError> {
        Err(failure(codes::PHONE_CREDENTIAL))
    }
    pub fn delete() -> Result<(), AppError> {
        Ok(())
    }
}
#[cfg(windows)]
mod credentials {
    use super::*;
    use std::ffi::c_void;
    #[repr(C)]
    struct Credential {
        flags: u32,
        kind: u32,
        target: *mut u16,
        comment: *mut u16,
        written: [u32; 2],
        size: u32,
        blob: *mut u8,
        persist: u32,
        count: u32,
        attributes: *mut c_void,
        alias: *mut u16,
        user: *mut u16,
    }
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn CredReadW(target: *const u16, kind: u32, flags: u32, out: *mut *mut Credential) -> i32;
        fn CredWriteW(credential: *const Credential, flags: u32) -> i32;
        fn CredDeleteW(target: *const u16, kind: u32, flags: u32) -> i32;
        fn CredFree(buffer: *mut c_void);
    }
    fn target() -> Vec<u16> {
        "com.qi.adb-gui/phoneagent/zhipu\0".encode_utf16().collect()
    }
    pub fn read() -> Result<Option<String>, AppError> {
        let mut ptr = std::ptr::null_mut();
        let target = target();
        // SAFETY: target is NUL-terminated and the returned allocation is freed with CredFree.
        unsafe {
            if CredReadW(target.as_ptr(), 1, 0, &mut ptr) == 0 {
                if std::io::Error::last_os_error().raw_os_error() == Some(1168) {
                    return Ok(None);
                }
                return Err(failure(codes::PHONE_CREDENTIAL));
            }
            let c = &*ptr;
            let result = if c.size <= 4096 && !c.blob.is_null() {
                String::from_utf8(std::slice::from_raw_parts(c.blob, c.size as usize).to_vec()).ok()
            } else {
                None
            };
            CredFree(ptr.cast());
            Ok(result)
        }
    }
    pub fn write(key: &str) -> Result<(), AppError> {
        let mut target = target();
        let mut bytes = key.as_bytes().to_vec();
        let credential = Credential {
            flags: 0,
            kind: 1,
            target: target.as_mut_ptr(),
            comment: std::ptr::null_mut(),
            written: [0; 2],
            size: bytes.len() as u32,
            blob: bytes.as_mut_ptr(),
            persist: 2,
            count: 0,
            attributes: std::ptr::null_mut(),
            alias: std::ptr::null_mut(),
            user: std::ptr::null_mut(),
        };
        // SAFETY: all credential fields point to live buffers for the duration of the call.
        let success = unsafe { CredWriteW(&credential, 0) } != 0;
        bytes.fill(0);
        if success {
            Ok(())
        } else {
            Err(failure(codes::PHONE_CREDENTIAL))
        }
    }
    pub fn delete() -> Result<(), AppError> {
        let target = target();
        // SAFETY: target is a live NUL-terminated UTF-16 buffer.
        if unsafe { CredDeleteW(target.as_ptr(), 1, 0) } != 0
            || std::io::Error::last_os_error().raw_os_error() == Some(1168)
        {
            Ok(())
        } else {
            Err(failure(codes::PHONE_CREDENTIAL))
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn task_limits_validate_defaults_and_bounds() {
        assert_eq!(
            TaskLimits::default(),
            TaskLimits {
                max_steps: 30,
                timeout_seconds: 600
            }
        );
        for limits in [
            TaskLimits {
                max_steps: 0,
                timeout_seconds: 600,
            },
            TaskLimits {
                max_steps: 501,
                timeout_seconds: 600,
            },
            TaskLimits {
                max_steps: 30,
                timeout_seconds: 59,
            },
            TaskLimits {
                max_steps: 30,
                timeout_seconds: 7201,
            },
            TaskLimits {
                max_steps: 30,
                timeout_seconds: 61,
            },
        ] {
            assert_eq!(limits.validate().unwrap_err().code, codes::PHONE_LIMITS);
        }
        assert!(TaskLimits {
            max_steps: 500,
            timeout_seconds: 7200
        }
        .validate()
        .is_ok());
        assert!(TaskLimits {
            max_steps: 1,
            timeout_seconds: 60
        }
        .validate()
        .is_ok());
    }
    #[test]
    fn step_records_use_captured_limit_instead_of_old_thirty() {
        let mut t = task();
        t.limits = TaskLimits {
            max_steps: 31,
            timeout_seconds: 1200,
        };
        for index in 1..=31 {
            reduce(
                &mut t,
                event("action_proposed", json!({"index":index,"action":"Wait"})),
                "secret",
            )
            .unwrap();
            reduce(
                &mut t,
                event(
                    "action_finished",
                    json!({"index":index,"action":"Wait","success":true}),
                ),
                "secret",
            )
            .unwrap();
        }
        assert!(reduce(
            &mut t,
            event("action_proposed", json!({"index":32,"action":"Wait"})),
            "secret"
        )
        .is_err());
        assert_eq!(t.limits.timeout_seconds, 1200);
        let encoded = serde_json::to_value(t).unwrap();
        assert_eq!(encoded["limits"]["maxSteps"], 31);
        assert_eq!(encoded["limits"]["timeoutSeconds"], 1200);
    }
    use super::*;
    #[test]
    fn bounded_protocol() {
        assert!(read_record(&mut &b"{}\n"[..]).is_ok());
        assert!(read_record(&mut &b"{}"[..]).is_err());
        assert!(read_record(&mut &vec![b'x'; MAX_LINE + 1][..]).is_err());
    }
    #[test]
    fn mutation_lease_classification() {
        assert!(is_mutating(&["shell", "input", "tap", "1", "2"]));
        assert!(is_mutating(&["shell", "pm", "clear", "x"]));
        assert!(!is_mutating(&["shell", "getprop"]));
        assert!(!is_mutating(&["logcat", "-v", "threadtime"]));
    }
    #[test]
    fn failure_distinguishes_completed_action_from_next_model_request() {
        let mut t = task();
        reduce(
            &mut t,
            event("action_proposed", json!({"index":1,"action":"Swipe"})),
            "secret",
        )
        .unwrap();
        reduce(
            &mut t,
            event(
                "action_finished",
                json!({"index":1,"action":"Swipe","success":true}),
            ),
            "secret",
        )
        .unwrap();
        reduce(
            &mut t,
            event("phase_changed", json!({"phase":"model"})),
            "secret",
        )
        .unwrap();
        let outcome = reduce(&mut t, event("task_failed", json!({"code":"model_failed","diagnostic":{"httpStatus":400,"exception":"secret","request":"private image","serviceCode":"invalid_image"}})), "secret").unwrap();
        assert_eq!(outcome.as_deref(), Some("failed"));
        assert_eq!(t.phase, "model");
        assert_eq!(t.steps[0].status, "completed");
        let error = t.error.unwrap();
        assert_eq!(error.code, codes::PHONE_MODEL);
        let encoded = serde_json::to_string(&error).unwrap();
        assert!(encoded.contains("400"));
        assert!(encoded.contains("invalid_image"));
        assert!(!encoded.contains("secret"));
        assert!(!encoded.contains("private image"));
    }
    #[test]
    fn failed_action_closes_running_step() {
        let mut t = task();
        reduce(
            &mut t,
            event("action_proposed", json!({"index":1,"action":"Swipe"})),
            "key",
        )
        .unwrap();
        reduce(&mut t, event("task_failed", json!({"code":"action_failed","diagnostic":{"reason":"adb_nonzero","operation":"input/swipe","exitCode":1}})), "key").unwrap();
        assert_eq!(t.steps[0].status, "failed");
        assert_eq!(t.error.as_ref().unwrap().code, codes::PHONE_ACTION);
    }
    #[test]
    fn retains_network_diagnostics_after_retry_phase() {
        let mut t = task();
        reduce(
            &mut t,
            event("phase_changed", json!({"phase":"retrying"})),
            "secret",
        )
        .unwrap();
        assert_eq!(t.phase, "retrying");
        reduce(&mut t, event("task_failed", json!({"code":"model_failed","diagnostic":{"attempt":3,"networkCause":"connection_reset","causeException":"ConnectionResetError","osCode":10054,"request":"secret"}})), "secret").unwrap();
        let encoded = serde_json::to_string(&t.error.unwrap()).unwrap();
        assert!(encoded.contains("connection_reset"));
        assert!(encoded.contains("10054"));
        assert!(encoded.contains("\"attempt\":3"));
        assert!(!encoded.contains("request"));
        assert!(!encoded.contains("secret"));
    }
    #[test]
    fn retains_launch_target_diagnostics_and_redacts_key() {
        let mut t = task();
        reduce(
            &mut t,
            event("action_proposed", json!({"index":1,"action":"Launch"})),
            "secret",
        )
        .unwrap();
        reduce(&mut t, event("task_failed", json!({"code":"action_failed","diagnostic":{"reason":"app_not_installed","appName":"Duolingo secret","package":"com.duolingo"}})), "secret").unwrap();
        assert_eq!(t.steps[0].status, "failed");
        let encoded = serde_json::to_string(&t.error.unwrap()).unwrap();
        assert!(encoded.contains("app_not_installed"));
        assert!(encoded.contains("com.duolingo"));
        assert!(!encoded.contains("secret"));
    }
    #[test]
    fn retains_safe_parse_diagnostics_without_raw_response() {
        let mut t = task();
        reduce(
            &mut t,
            event("phase_changed", json!({"phase":"parsing"})),
            "secret",
        )
        .unwrap();
        reduce(&mut t, event("task_failed", json!({"code":"parse_failed","diagnostic":{"reason":"action_parameter_invalid","actionName":"Tap","parameter":"element","rawResponse":"private secret"}})), "secret").unwrap();
        let encoded = serde_json::to_string(&t.error.unwrap()).unwrap();
        assert!(encoded.contains("action_parameter_invalid"));
        assert!(encoded.contains("element"));
        assert!(encoded.contains("Tap"));
        assert!(!encoded.contains("private"));
        assert!(!encoded.contains("secret"));
    }
    #[test]
    fn format_retry_keeps_completed_steps_and_recognizes_finish_diagnostics() {
        let mut t = task();
        reduce(
            &mut t,
            event("action_proposed", json!({"index":1,"action":"Tap"})),
            "secret",
        )
        .unwrap();
        reduce(
            &mut t,
            event(
                "action_finished",
                json!({"index":1,"action":"Tap","success":true}),
            ),
            "secret",
        )
        .unwrap();
        reduce(
            &mut t,
            event("phase_changed", json!({"phase":"protocol_retrying"})),
            "secret",
        )
        .unwrap();
        assert_eq!(t.phase, "protocol_retrying");
        assert_eq!(t.steps.len(), 1);
        assert_eq!(t.steps[0].status, "completed");
        reduce(
            &mut t,
            event("phase_changed", json!({"phase":"parsing"})),
            "secret",
        )
        .unwrap();
        reduce(&mut t, event("task_failed", json!({"code":"parse_failed","diagnostic":{"reason":"response_syntax","actionName":"Finish","exception":"SyntaxError","rawResponse":"private secret"}})), "secret").unwrap();
        let encoded = serde_json::to_string(&t.error.unwrap()).unwrap();
        assert!(encoded.contains("Finish"));
        assert!(!encoded.contains("private"));
        assert_eq!(t.steps[0].status, "completed");
    }
    #[test]
    fn screenshot_failure_keeps_completed_steps_and_only_capture_metadata() {
        let mut t = task();
        reduce(
            &mut t,
            event("action_proposed", json!({"index":1,"action":"Tap"})),
            "secret",
        )
        .unwrap();
        reduce(
            &mut t,
            event(
                "action_finished",
                json!({"index":1,"action":"Tap","success":true}),
            ),
            "secret",
        )
        .unwrap();
        reduce(
            &mut t,
            event("phase_changed", json!({"phase":"capture_retrying"})),
            "secret",
        )
        .unwrap();
        reduce(
            &mut t,
            event("phase_changed", json!({"phase":"observing"})),
            "secret",
        )
        .unwrap();
        reduce(&mut t, event("task_failed", json!({"code":"action_failed","diagnostic":{"reason":"screenshot_empty","attempt":3,"captureMethod":"shell-T","imageBytes":0,"payloadKind":"empty","rawImage":"private secret"}})), "secret").unwrap();
        assert_eq!(t.steps[0].status, "completed");
        assert_eq!(t.phase, "observing");
        let encoded = serde_json::to_value(t.error.unwrap()).unwrap();
        assert_eq!(encoded["params"]["imageBytes"], 0);
        assert_eq!(encoded["params"]["captureMethod"], "shell-T");
        assert!(encoded["params"].get("rawImage").is_none());
    }
    fn task() -> TaskSnapshot {
        TaskSnapshot {
            limits: TaskLimits::default(),
            task_id: "one".into(),
            request_id: "req".into(),
            serial: "device-b".into(),
            task: "task".into(),
            status: "running".into(),
            phase: "observing".into(),
            seq: 1,
            started_at: 1,
            ended_at: None,
            steps: vec![],
            result: None,
            error: None,
            intervention: None,
        }
    }
    fn event(kind: &str, payload: Value) -> Record {
        Record {
            version: 1,
            task_id: "one".into(),
            seq: 1,
            kind: kind.into(),
            payload,
        }
    }
    #[test]
    fn rejects_foreign_identity_and_invalid_phase() {
        let mut t = task();
        let mut r = event("task_started", json!({}));
        r.task_id = "two".into();
        assert!(reduce(&mut t, r, "secret").is_err());
        assert!(reduce(
            &mut t,
            event("phase_changed", json!({"phase":"anything"})),
            "secret"
        )
        .is_err());
    }
    #[test]
    fn action_failure_cannot_finish_successfully() {
        let mut t = task();
        let outcome = reduce(
            &mut t,
            event(
                "action_finished",
                json!({"index":1,"action":"Tap","success":false,"message":null}),
            ),
            "secret",
        )
        .unwrap();
        assert_eq!(outcome.as_deref(), Some("failed"));
        assert_eq!(t.error.as_ref().map(|e| e.code), Some(codes::PHONE_ACTION));
    }
    #[test]
    fn stopping_cannot_resume_for_intervention() {
        let mut t = task();
        t.status = "stopping".into();
        reduce(
            &mut t,
            event(
                "intervention_required",
                json!({"id":"i","kind":"takeover","message":"login"}),
            ),
            "secret",
        )
        .unwrap();
        assert!(t.intervention.is_none());
        assert_eq!(t.status, "stopping");
    }
    #[test]
    fn redacts_secret_before_snapshot() {
        let mut t = task();
        let outcome = reduce(
            &mut t,
            event(
                "task_finished",
                json!({"outcome":"completed","message":"secret output"}),
            ),
            "secret",
        )
        .unwrap();
        assert_eq!(outcome.as_deref(), Some("completed"));
        assert_eq!(t.result.as_deref(), Some("[redacted] output"));
    }
    #[test]
    fn strict_step_order() {
        let mut t = task();
        assert!(reduce(
            &mut t,
            event("action_proposed", json!({"index":2,"action":"Tap"})),
            "secret"
        )
        .is_err());
    }
}
