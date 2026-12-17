use std::{
    path::{Path, PathBuf},
    sync::LazyLock,
    time::Duration,
};

use reqwest::{Client, Method, Response, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::{io::AsyncWriteExt, sync::Mutex};
use uuid::Uuid;

use crate::{adb, device_task_coordinator as coordinator, error::AppError, error_codes::*};

const ENGINE: &str = "Maestro";
pub mod model;
const DEFAULT_URL: &str = "http://127.0.0.1:8000";
const LIMIT: usize = 20 * 1024 * 1024;
static SESSION: LazyLock<Mutex<Option<Session>>> = LazyLock::new(|| Mutex::new(None));

#[cfg(windows)]
static DESKTOP_PROCESS: LazyLock<Mutex<Option<DesktopProcess>>> =
    LazyLock::new(|| Mutex::new(None));

#[cfg(windows)]
struct DesktopProcess {
    url: String,
    child: std::process::Child,
}

pub fn uses_adb() -> bool {
    coordinator::engine_active(ENGINE)
}

#[derive(Clone, Serialize, Deserialize)]
struct Session {
    request: String,
    url: String,
    serial: String,
    app_id: String,
    released: bool,
    run: Option<Value>,
}

type Result<T> = std::result::Result<T, AppError>;

fn error(code: &'static str) -> AppError {
    AppError::new(code)
}

fn local_dir() -> Result<PathBuf> {
    dirs::data_local_dir()
        .map(|dir| dir.join("adb-gui"))
        .ok_or_else(|| error(MAESTRO_STORAGE))
}

fn write_local(name: &str, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    let dir = local_dir()?;
    std::fs::create_dir_all(&dir).map_err(|_| error(MAESTRO_STORAGE))?;
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(|_| error(MAESTRO_STORAGE))?;
    file.write_all(bytes)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|_| error(MAESTRO_STORAGE))?;
    file.persist(dir.join(name))
        .map_err(|_| error(MAESTRO_STORAGE))?;
    Ok(())
}

fn save_session(session: &Session) -> Result<()> {
    let bytes = serde_json::to_vec(session).map_err(|_| error(MAESTRO_STORAGE))?;
    write_local("maestro-session.json", &bytes)
}

fn read_local(name: &str) -> Result<Option<String>> {
    match std::fs::read_to_string(local_dir()?.join(name)) {
        Ok(text) => Ok(Some(text)),
        Err(failure) if failure.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(error(MAESTRO_STORAGE)),
    }
}

fn endpoint(raw: &str) -> Result<String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| error(MAESTRO_ADDRESS))?;
    if parsed.scheme() != "http"
        || !matches!(parsed.host_str(), Some("127.0.0.1" | "[::1]"))
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(error(MAESTRO_ADDRESS));
    }
    Ok(parsed.origin().ascii_serialization())
}

fn configured_url() -> Result<String> {
    endpoint(read_local("maestro-url")?.as_deref().unwrap_or(DEFAULT_URL))
}

fn token() -> Result<String> {
    read_local("maestro-token")?
        .filter(|value| value.len() == 64 && value.bytes().all(|part| part.is_ascii_hexdigit()))
        .ok_or_else(|| error(MAESTRO_AUTH))
}

fn client() -> Result<Client> {
    static CLIENT: LazyLock<Result<Client>> = LazyLock::new(build_client);
    CLIENT.clone()
}

fn build_client() -> Result<Client> {
    // Tauri enables reqwest's rustls backend without selecting a provider.
    // The local bridge uses HTTP and owns its connector configuration.
    let transport = rustls::ClientConfig::builder_with_provider(std::sync::Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|_| error(MAESTRO_CONNECTION))?
    .with_root_certificates(rustls::RootCertStore::empty())
    .with_no_client_auth();
    Client::builder()
        .tls_backend_preconfigured(transport)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .build()
        .map_err(|_| error(MAESTRO_CONNECTION))
}

async fn desktop_ready(url: &str) -> Result<bool> {
    let response = match client()?
        .get(format!("{url}/api/v1/health"))
        .timeout(Duration::from_secs(2))
        .send()
        .await
    {
        Ok(response) => response,
        Err(failure) if failure.is_connect() || failure.is_timeout() => return Ok(false),
        Err(_) => return Err(error(MAESTRO_PORT)),
    };
    if !response.status().is_success() {
        return Err(error(MAESTRO_PORT));
    }
    let health: Value = response.json().await.map_err(|_| error(MAESTRO_PORT))?;
    if health["service"] != "maestro-llm-test-platform" {
        return Err(error(MAESTRO_PORT));
    }
    if health["api_version"] != "v1" || health["desktop_mode"] != true {
        return Err(error(MAESTRO_MODE));
    }
    Ok(true)
}

#[cfg(windows)]
fn desktop_project() -> Result<PathBuf> {
    let has_launcher = |root: &Path| {
        root.join("pyproject.toml").is_file() && root.join("scripts/start-windows.ps1").is_file()
    };
    if let Some(override_root) = std::env::var_os("ADB_GUI_MAESTRO_ROOT").map(PathBuf::from) {
        return has_launcher(&override_root)
            .then_some(override_root)
            .ok_or_else(|| error(MAESTRO_PROJECT));
    }
    let executable = std::env::current_exe().map_err(|_| error(MAESTRO_PROJECT))?;
    let mut candidates = executable
        .ancestors()
        .map(|directory| directory.join("maestro-llm-test-platform"));
    if let Some(root) = candidates.find(|candidate| has_launcher(candidate)) {
        return Ok(root);
    }
    #[cfg(debug_assertions)]
    if let Some(workspace) = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2) {
        let candidate = workspace.join("maestro-llm-test-platform");
        if has_launcher(&candidate) {
            return Ok(candidate);
        }
    }
    Err(error(MAESTRO_PROJECT))
}

#[cfg(windows)]
fn service_log() -> Result<PathBuf> {
    Ok(local_dir()?.join("maestro-service.log"))
}

#[cfg(windows)]
fn startup_error() -> AppError {
    match service_log() {
        Ok(log) => error(MAESTRO_STARTUP).detail(log.display().to_string()),
        Err(_) => error(MAESTRO_STARTUP),
    }
}

#[cfg(windows)]
fn launch_desktop(host: &str, port: u16) -> Result<std::process::Child> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    let root = std::path::absolute(desktop_project()?).map_err(|_| error(MAESTRO_PROJECT))?;
    if !root.join("runtime/windows-config.json").is_file()
        || !root.join(".venv/Scripts/python.exe").is_file()
    {
        return Err(error(MAESTRO_ENV));
    }
    let log_path = service_log()?;
    if let Some(directory) = log_path.parent() {
        std::fs::create_dir_all(directory).map_err(|_| startup_error())?;
    }
    let stdout = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .map_err(|_| startup_error())?;
    let stderr = stdout.try_clone().map_err(|_| startup_error())?;
    let port = port.to_string();
    let powershell = std::env::var_os("SystemRoot")
        .map(|path| PathBuf::from(path).join("System32/WindowsPowerShell/v1.0/powershell.exe"))
        .unwrap_or_else(|| PathBuf::from("powershell.exe"));
    Command::new(powershell)
        .current_dir(&root)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(root.join("scripts/start-windows.ps1"))
        .args(["-Desktop", "-Port", &port, "-ListenAddress", host])
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(stderr)
        .creation_flags(0x0800_0000)
        .spawn()
        .map_err(|_| startup_error())
}

#[cfg(windows)]
fn reap_desktop(process: &mut Option<DesktopProcess>) -> Result<bool> {
    if let Some(running) = process {
        if running
            .child
            .try_wait()
            .map_err(|_| startup_error())?
            .is_some()
        {
            *process = None;
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(windows)]
async fn ensure_desktop(url: &str) -> Result<()> {
    let mut process = DESKTOP_PROCESS.lock().await;
    if desktop_ready(url).await? {
        return Ok(());
    }
    let target = Url::parse(url).map_err(|_| error(MAESTRO_ADDRESS))?;
    let host = target
        .host_str()
        .ok_or_else(|| error(MAESTRO_ADDRESS))?
        .trim_matches(['[', ']']);
    let port = target
        .port_or_known_default()
        .ok_or_else(|| error(MAESTRO_ADDRESS))?;
    reap_desktop(&mut process)?;
    if let Some(running) = process.as_ref().filter(|running| running.url != url) {
        return Err(error(MAESTRO_PORT).detail(running.url.clone()));
    }
    if process.is_none() {
        if matches!(
            tokio::time::timeout(
                Duration::from_millis(300),
                tokio::net::TcpStream::connect((host, port))
            )
            .await,
            Ok(Ok(_))
        ) {
            return Err(error(MAESTRO_PORT));
        }
        *process = Some(DesktopProcess {
            url: url.to_owned(),
            child: launch_desktop(host, port)?,
        });
    }
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        if desktop_ready(url).await? {
            return Ok(());
        }
        if reap_desktop(&mut process)? {
            return Err(startup_error());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(startup_error());
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

#[cfg(not(windows))]
async fn ensure_desktop(url: &str) -> Result<()> {
    if desktop_ready(url).await? {
        Ok(())
    } else {
        Err(error(MAESTRO_CONNECTION))
    }
}

#[cfg(windows)]
pub fn start_in_background() {
    tauri::async_runtime::spawn(async {
        let url = match configured_url() {
            Ok(url) => url,
            Err(failure) => {
                log::warn!("Maestro service setup: {}", failure.code);
                return;
            }
        };
        if let Err(failure) = ensure_desktop(&url).await {
            log::warn!("Maestro service startup: {}", failure.code);
        }
    });
}

fn request(url: &str, method: Method, route: &str) -> Result<reqwest::RequestBuilder> {
    let url = endpoint(url)?;
    Ok(client()?
        .request(method, format!("{url}/api/v1/{route}"))
        .header("X-Maestro-Desktop-Token", token()?))
}

async fn parse_response(response: Response) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let problem: Value = response.json().await.unwrap_or(Value::Null);
    let code = problem["code"].as_str().unwrap_or("HTTP_ERROR");
    if status.as_u16() == 401 {
        return Err(error(MAESTRO_AUTH));
    }
    let mut failure = error(MAESTRO_REQUEST).param("reason", code);
    if let Some(message) = problem["message"].as_str() {
        let mut message = message.chars().take(300).collect::<String>();
        if code == "MODEL_TEST_FAILED" {
            if let Some(items) = problem["details"].as_array() {
                for item in items {
                    for key in ["exception", "http_status"] {
                        if let Some(value) = item.get(key).filter(|value| !value.is_null()) {
                            message.push_str(&format!(" · {key}: {value}"));
                        }
                    }
                }
            }
        }
        failure = failure.detail(message.chars().take(500).collect::<String>());
    }
    if status.as_u16() == 422 && problem["message"].is_null() {
        if let Some(items) = problem["detail"].as_array() {
            let messages: Vec<&str> = items
                .iter()
                .filter_map(|item| item["msg"].as_str())
                .collect();
            failure = failure.detail(messages.join("; ").chars().take(500).collect::<String>());
        }
    }
    Err(failure)
}

async fn json_response(request: reqwest::RequestBuilder, timeout: u64) -> Result<Value> {
    let response = request
        .timeout(Duration::from_secs(timeout))
        .send()
        .await
        .map_err(|_| error(MAESTRO_CONNECTION))?;
    parse_response(response)
        .await?
        .json()
        .await
        .map_err(|_| error(MAESTRO_PROTOCOL))
}

#[tauri::command]
pub fn maestro_config() -> Result<String> {
    configured_url()
}

#[tauri::command]
pub async fn maestro_connect(url: String, save: bool, serial: Option<String>) -> Result<Value> {
    let url = endpoint(&url)?;
    if save {
        let session = SESSION.lock().await;
        if session
            .as_ref()
            .is_some_and(|session| !session.released && session.url != url)
        {
            return Err(error(MAESTRO_BUSY).param("owner", ENGINE));
        }
    }
    ensure_desktop(&url).await?;
    model::sync(&url).await?;
    let mut capabilities_url = Url::parse(&format!("{url}/api/v1/system/capabilities"))
        .map_err(|_| error(MAESTRO_ADDRESS))?;
    if let Some(serial) = serial {
        capabilities_url
            .query_pairs_mut()
            .append_pair("device_serial", &serial);
    }
    let capabilities = json_response(
        client()?
            .get(capabilities_url)
            .header("X-Maestro-Desktop-Token", token()?),
        40,
    )
    .await?;
    if save {
        let session = SESSION.lock().await;
        if session
            .as_ref()
            .is_some_and(|session| !session.released && session.url != url)
        {
            return Err(error(MAESTRO_BUSY).param("owner", ENGINE));
        }
        write_local("maestro-url", url.as_bytes())?;
    }
    Ok(capabilities)
}

#[tauri::command]
pub async fn maestro_upload(path: PathBuf) -> Result<Value> {
    let file = tokio::fs::File::open(&path)
        .await
        .map_err(|_| error(MAESTRO_STORAGE))?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| {
            name.to_ascii_lowercase().ends_with(".xlsx") && !name.contains(['\r', '\n', '"'])
        })
        .ok_or_else(|| error(MAESTRO_INPUT))?;
    use tokio::io::AsyncReadExt;
    let mut bytes = Vec::new();
    file.take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| error(MAESTRO_STORAGE))?;
    if bytes.is_empty() || bytes.len() > LIMIT {
        return Err(error(MAESTRO_INPUT));
    }
    let boundary = format!("adb-gui-{}", Uuid::new_v4());
    let mut body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"profile\"\r\n\r\ndesktop\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n"
    ).into_bytes();
    body.append(&mut bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    let url = configured_url()?;
    json_response(
        request(&url, Method::POST, "workbooks")?
            .header(
                "Content-Type",
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(body),
        70,
    )
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Query {
    Analytics,
    DeviceInspection,
    Accounts,
    AccountSave,
    AccountDelete,
    WorkbookCompare,
    RepairPreflight,
    RepairDecision,
    WebPlan,
    WebGenerate,
    WebApprove,
    WebDiscover,
    WebDiscovery,
    WebDiscoveryCancel,
    WebDiscoveryApply,
    VisualComparison,
    Assistance,
    Editor,
    EditorAction,
    Revise,
    History,
    Run,
    Generation,
    Workbook,
    Validation,
    Generate,
    Flow,
    Approve,
    Case,
    Events,
}

fn segment(raw: Option<&str>) -> Result<&str> {
    raw.filter(|part| {
        !part.is_empty()
            && part.len() <= 128
            && !matches!(*part, "." | "..")
            && !part.contains(['/', '\\', '\0'])
    })
    .ok_or_else(|| error(MAESTRO_INPUT))
}

fn route(parts: &[&str]) -> String {
    let mut url = Url::parse("http://127.0.0.1").unwrap();
    url.path_segments_mut().unwrap().extend(parts);
    url.path().trim_start_matches('/').to_owned()
}

struct DeviceOperation(String);
impl Drop for DeviceOperation {
    fn drop(&mut self) {
        coordinator::release(ENGINE, &self.0);
    }
}

#[tauri::command]
pub async fn maestro_query(
    app: AppHandle,
    action: Query,
    id: Option<String>,
    item: Option<String>,
    body: Option<Value>,
    offset: Option<u32>,
) -> Result<Value> {
    let url = configured_url()?;
    let id = id.as_deref();
    let item = item.as_deref();
    let device_operation = matches!(&action, Query::DeviceInspection | Query::RepairPreflight);
    let (method, path, timeout) = match action {
        Query::Analytics => (Method::GET, "system/analytics".into(), 90),
        Query::VisualComparison => (
            Method::GET,
            route(&["runs", segment(id)?, "visual-comparison"]),
            15,
        ),
        Query::WebDiscover => (Method::POST, "web/discovery".into(), 15),
        Query::WebDiscovery => (Method::GET, route(&["web", "discovery", segment(id)?]), 15),
        Query::WebDiscoveryCancel => (
            Method::POST,
            route(&["web", "discovery", segment(id)?, "cancel"]),
            15,
        ),
        Query::WebDiscoveryApply => (
            Method::POST,
            route(&["web", "discovery", segment(id)?, "apply"]),
            30,
        ),
        Query::DeviceInspection => (Method::POST, "system/device-inspection".into(), 100),
        Query::Accounts => (Method::GET, "system/accounts".into(), 15),
        Query::AccountSave => (Method::POST, "system/accounts".into(), 15),
        Query::AccountDelete => (
            Method::DELETE,
            route(&["system", "accounts", segment(id)?]),
            15,
        ),
        Query::WorkbookCompare => (
            Method::POST,
            route(&["workbooks", segment(id)?, "compare"]),
            20,
        ),
        Query::RepairPreflight => (Method::POST, "system/repair-preflight".into(), 90),
        Query::RepairDecision => (
            Method::POST,
            route(&[
                "runs",
                segment(id)?,
                "cases",
                segment(item)?,
                "repair-decision",
            ]),
            15,
        ),
        Query::WebPlan => (Method::GET, route(&["web", "plans", segment(id)?]), 15),
        Query::WebGenerate => (Method::POST, "web/plans".to_owned(), 1800),
        Query::WebApprove => (
            Method::POST,
            route(&["web", "plans", segment(id)?, "approve"]),
            15,
        ),
        Query::Editor => (
            Method::GET,
            route(&["workbooks", segment(id)?, "editor"]),
            20,
        ),
        Query::EditorAction => (
            Method::POST,
            route(&["workbooks", segment(id)?, "editor"]),
            30,
        ),
        Query::Assistance => (
            Method::GET,
            route(&["workbooks", segment(id)?, "assistance"]),
            20,
        ),
        Query::Revise => (
            Method::POST,
            route(&["workbooks", segment(id)?, "revise"]),
            30,
        ),
        Query::History => (
            Method::GET,
            format!("runs?limit=50&offset={}", offset.unwrap_or(0)),
            15,
        ),
        Query::Run => (Method::GET, route(&["runs", segment(id)?]), 10),
        Query::Generation => (Method::GET, route(&["generations", segment(id)?]), 10),
        Query::Workbook => (Method::GET, route(&["workbooks", segment(id)?]), 10),
        Query::Validation => (
            Method::GET,
            route(&["workbooks", segment(id)?, "validation"]),
            10,
        ),
        Query::Generate => {
            let target = body
                .as_ref()
                .and_then(|body| body.get("execution_target"))
                .ok_or_else(|| error(MAESTRO_INPUT))?;
            let serial = target["device_serial"]
                .as_str()
                .ok_or_else(|| error(MAESTRO_INPUT))?;
            let package = target["app_id"]
                .as_str()
                .ok_or_else(|| error(MAESTRO_INPUT))?;
            verify_app(&app, serial, package, target["version_code"].as_u64()).await?;
            (Method::POST, "generations".to_owned(), 1800)
        }
        Query::Flow => (
            Method::GET,
            route(&["generations", segment(id)?, "flows", segment(item)?]),
            10,
        ),
        Query::Approve => (
            Method::POST,
            route(&["generations", segment(id)?, "approval"]),
            30,
        ),
        Query::Case => (
            Method::GET,
            route(&["runs", segment(id)?, "cases", segment(item)?]),
            10,
        ),
        Query::Events => (Method::GET, route(&["runs", segment(id)?, "timeline"]), 10),
    };
    let serial = body
        .as_ref()
        .and_then(|value| value["device_serial"].as_str())
        .unwrap_or("")
        .to_owned();
    let mut call = request(&url, method, &path)?;
    if let Some(body) = body {
        call = call.json(&body);
    }
    let task = Uuid::new_v4().to_string();
    if device_operation {
        coordinator::acquire(ENGINE, &task, &serial)
            .map_err(|owner| error(MAESTRO_BUSY).param("owner", owner))?;
    }
    let _claim = device_operation.then(|| DeviceOperation(task));
    let result = json_response(call, timeout).await;
    result
}

async fn adb_output(app: &AppHandle, serial: &str, args: &[&str]) -> Result<String> {
    let adb_path = adb::resolve_adb_path(app)?;
    let mut command = adb::prepare_async_command(app, &adb_path);
    command.kill_on_drop(true).args(["-s", serial]).args(args);
    let output = tokio::time::timeout(Duration::from_secs(8), command.output())
        .await
        .ok()
        .and_then(std::result::Result::ok)
        .filter(|output| output.status.success())
        .ok_or_else(|| error(MAESTRO_DEVICE))?;
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

async fn verify_app(
    app: &AppHandle,
    serial: &str,
    package: &str,
    version: Option<u64>,
) -> Result<()> {
    let serial_valid = regex::Regex::new(r"^[^\x00-\x20\x7f]{1,255}$").unwrap();
    let package_valid =
        regex::Regex::new(r"^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$").unwrap();
    if !serial_valid.is_match(serial)
        || !package_valid.is_match(package)
        || adb_output(app, serial, &["get-state"]).await?.trim() != "device"
    {
        return Err(error(MAESTRO_DEVICE));
    }
    if !adb_output(app, serial, &["shell", "pm", "path", package])
        .await?
        .lines()
        .any(|line| line.starts_with("package:"))
    {
        return Err(error(MAESTRO_DEVICE));
    }
    if let Some(expected) = version.filter(|version| *version > 0) {
        let data = adb_output(app, serial, &["shell", "dumpsys", "package", package]).await?;
        let actual = data
            .lines()
            .find_map(|line| line.trim().strip_prefix("versionCode="))
            .and_then(|value| value.split_whitespace().next())
            .and_then(|value| value.parse::<u64>().ok());
        if actual != Some(expected) {
            return Err(error(MAESTRO_VERSION));
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn maestro_start(
    app: AppHandle,
    generation: String,
    serial: String,
    app_id: String,
    version: Option<u64>,
    case_ids: Option<Vec<String>>,
    visual_trial: Option<Value>,
) -> Result<Value> {
    let url = configured_url()?;
    let generation_info = json_response(
        request(
            &url,
            Method::GET,
            &route(&["generations", segment(Some(&generation))?]),
        )?,
        12,
    )
    .await?;
    let target = &generation_info["execution_target"];
    if generation_info["status"] != "ready"
        || target["device_serial"].as_str() != Some(&serial)
        || target["app_id"].as_str() != Some(&app_id)
    {
        return Err(error(MAESTRO_INPUT));
    }
    let snapshot_version = target["version_code"].as_u64().filter(|value| *value > 0);
    if snapshot_version.is_some() && version.is_some() && snapshot_version != version {
        return Err(error(MAESTRO_VERSION));
    }
    start_session(
        app,
        url,
        serial,
        app_id,
        json!({"generation_id":generation,"case_ids":case_ids,"trial":visual_trial}),
        snapshot_version.or(version),
    )
    .await
}

#[tauri::command]
pub async fn maestro_web_start(app: AppHandle, plan_id: String) -> Result<Value> {
    let url = configured_url()?;
    let plan = json_response(
        request(
            &url,
            Method::GET,
            &route(&["web", "plans", segment(Some(&plan_id))?]),
        )?,
        15,
    )
    .await?;
    let base_url = plan["base_url"]
        .as_str()
        .ok_or_else(|| error(MAESTRO_PROTOCOL))?
        .to_owned();
    start_session(
        app,
        url,
        "browser".into(),
        base_url,
        json!({"plan_id":plan_id}),
        None,
    )
    .await
}

async fn start_session(
    app: AppHandle,
    url: String,
    serial: String,
    app_id: String,
    mut body: Value,
    version: Option<u64>,
) -> Result<Value> {
    let mut state = SESSION.lock().await;
    if state.as_ref().is_some_and(|session| !session.released) {
        return Err(error(MAESTRO_BUSY).param("owner", ENGINE));
    }
    let mut session = Session {
        request: Uuid::new_v4().to_string(),
        url,
        serial,
        app_id,
        released: false,
        run: None,
    };
    let web = body.get("plan_id").is_some();
    let visual = body.get("trial").is_some_and(Value::is_object);
    if !visual {
        body.as_object_mut().unwrap().remove("trial");
    }
    body["client_request_id"] = Value::String(session.request.clone());
    let call = request(
        &session.url,
        Method::POST,
        match (web, visual) {
            (true, _) => "web/runs",
            (_, true) => "visual/runs",
            _ => "runs",
        },
    )?
    .json(&body);
    coordinator::acquire(ENGINE, &session.request, &session.serial)
        .map_err(|owner| error(MAESTRO_BUSY).param("owner", owner))?;
    let verification = if web {
        Ok(())
    } else {
        verify_app(&app, &session.serial, &session.app_id, version).await
    };
    if let Err(failure) = verification.and_then(|_| save_session(&session)) {
        coordinator::release(ENGINE, &session.request);
        return Err(failure);
    }
    *state = Some(session.clone());
    let created = json_response(call, 20).await;
    if let Ok(run) = &created {
        session.run = Some(run.clone());
        *state = Some(session.clone());
    }
    drop(state);
    if matches!(&created, Err(failure) if failure.code == MAESTRO_REQUEST) {
        let _ = cancel_session(&session).await;
    }
    tauri::async_runtime::spawn(monitor(app, session));
    created
}

fn request_path(session: &Session, cancel: bool) -> String {
    let suffix = if cancel { "/cancel" } else { "" };
    format!("run-requests/{}{suffix}", session.request)
}

async fn cancel_session(session: &Session) -> Result<Value> {
    json_response(
        request(&session.url, Method::POST, &request_path(session, true))?,
        12,
    )
    .await
}

#[tauri::command]
pub async fn maestro_cancel() -> Result<()> {
    let session = SESSION
        .lock()
        .await
        .clone()
        .filter(|session| !session.released)
        .ok_or_else(|| error(MAESTRO_INPUT))?;
    cancel_session(&session).await.map(|_| ())
}

#[tauri::command]
pub async fn maestro_snapshot() -> Option<Value> {
    SESSION.lock().await.as_ref().map(|session| json!({
        "run": session.run, "released": session.released, "serial": session.serial, "app_id": session.app_id
    }))
}

pub fn restore(app: &AppHandle) -> Result<()> {
    let Some(saved) = read_local("maestro-session.json")? else {
        return Ok(());
    };
    let session: Session = serde_json::from_str(&saved).map_err(|_| error(MAESTRO_STORAGE))?;
    let mut state = SESSION.try_lock().map_err(|_| error(MAESTRO_STORAGE))?;
    if !session.released {
        coordinator::acquire(ENGINE, &session.request, &session.serial)
            .map_err(|owner| error(MAESTRO_BUSY).param("owner", owner))?;
        tauri::async_runtime::spawn(monitor(app.clone(), session.clone()));
    }
    *state = Some(session);
    Ok(())
}

async fn monitor(app: AppHandle, mut session: Session) {
    let mut streaming = false;
    loop {
        let status = match request(&session.url, Method::GET, &request_path(&session, false)) {
            Ok(call) => json_response(call, 8).await,
            Err(failure) => Err(failure),
        };
        if let Ok(status) = status {
            if let Some(run) = status.get("run").filter(|run| !run.is_null()) {
                session.run = Some(run.clone());
                if !streaming {
                    if let Some(run_id) = run["run_id"].as_str() {
                        streaming = true;
                        tauri::async_runtime::spawn(stream_events(
                            app.clone(),
                            session.url.clone(),
                            run_id.to_owned(),
                        ));
                    }
                }
            }
            if status["device_released"] == true {
                session.released = true;
                if save_session(&session).is_ok() {
                    *SESSION.lock().await = Some(session.clone());
                    coordinator::release(ENGINE, &session.request);
                    let _ = app.emit(
                        "maestro-run-updated",
                        json!({"run":session.run,"released":true}),
                    );
                    break;
                }
                session.released = false;
            }
            *SESSION.lock().await = Some(session.clone());
            let _ = app.emit(
                "maestro-run-updated",
                json!({"run":session.run,"released":false}),
            );
        } else {
            let _ = app.emit(
                "maestro-run-updated",
                json!({"run":session.run,"released":false,"disconnected":true}),
            );
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

async fn stream_events(app: AppHandle, url: String, run_id: String) {
    let mut cursor = 0;
    let path = route(&["runs", &run_id, "events"]);
    while let Ok(call) = request(&url, Method::GET, &format!("{path}?after={cursor}")) {
        if let Ok(mut response) = call.timeout(Duration::from_secs(45)).send().await {
            if response.status().is_success() {
                let mut line = Vec::new();
                loop {
                    match response.chunk().await {
                        Ok(Some(bytes)) => {
                            for byte in bytes {
                                if byte == b'\n' {
                                    if let Some(data) = line.strip_prefix(b"data: ") {
                                        if let Ok(event) = serde_json::from_slice::<Value>(data) {
                                            if let Some(next) = event["sequence"]
                                                .as_u64()
                                                .filter(|next| *next > cursor)
                                            {
                                                cursor = next;
                                                let _ = app.emit(
                                                    "maestro-event",
                                                    json!({"runId":run_id,"event":event}),
                                                );
                                            }
                                        }
                                    }
                                    line.clear();
                                } else {
                                    line.push(byte);
                                }
                                if line.len() > 1024 * 1024 {
                                    return;
                                }
                            }
                        }
                        Ok(None) => return,
                        Err(_) => break,
                    }
                }
            }
        }
        if SESSION.lock().await.as_ref().is_none_or(|session| {
            session.released
                || session
                    .run
                    .as_ref()
                    .and_then(|run| run["run_id"].as_str())
                    .is_some_and(|active| active != run_id)
        }) {
            return;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

#[tauri::command]
pub async fn maestro_preview(run_id: String, artifact: String) -> Result<Value> {
    use base64::Engine;
    let url = configured_url()?;
    let path = route(&[
        "runs",
        segment(Some(&run_id))?,
        "artifacts",
        segment(Some(&artifact))?,
    ]);
    let response = request(&url, Method::GET, &path)?
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|_| error(MAESTRO_CONNECTION))?;
    let mut response = parse_response(response).await?;
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_owned();
    let image = matches!(mime.as_str(), "image/png" | "image/jpeg" | "image/webp");
    if !image
        && !matches!(
            mime.as_str(),
            "text/plain"
                | "application/json"
                | "application/x-ndjson"
                | "application/xml"
                | "text/xml"
        )
    {
        return Err(error(MAESTRO_INPUT));
    }
    let limit = if image { LIMIT } else { 128 * 1024 };
    let mut content = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| error(MAESTRO_CONNECTION))?
    {
        let remaining = (limit + 1_usize).saturating_sub(content.len());
        content.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
        if content.len() > limit {
            break;
        }
    }
    let truncated = content.len() > limit;
    if image && truncated {
        return Err(error(MAESTRO_INPUT));
    }
    content.truncate(limit);
    let content = if image {
        format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(content)
        )
    } else {
        String::from_utf8_lossy(&content).into_owned()
    };
    Ok(
        json!({"kind": if image { "image" } else { "text" }, "content": content, "truncated": truncated}),
    )
}

#[tauri::command]
pub async fn maestro_download(
    run_id: String,
    artifact: Option<String>,
    path: PathBuf,
) -> Result<()> {
    let run_id = segment(Some(&run_id))?;
    let route = match artifact.as_deref() {
        Some(id) => route(&["runs", run_id, "artifacts", segment(Some(id))?]),
        None => route(&["runs", run_id, "result-workbook"]),
    };
    download_file(&configured_url()?, &route, &path, None).await
}

#[tauri::command]
pub async fn maestro_open_report(run_id: String, path: PathBuf) -> Result<()> {
    if !path.is_absolute()
        || !path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("html"))
    {
        return Err(error(MAESTRO_INPUT));
    }
    let run_id = segment(Some(&run_id))?;
    let url = configured_url()?;
    let run = json_response(request(&url, Method::GET, &route(&["runs", run_id]))?, 10).await?;
    let report = segment(run["html_report_artifact_id"].as_str())?;
    download_file(
        &url,
        &route(&["runs", run_id, "artifacts", report]),
        &path,
        Some("text/html"),
    )
    .await?;
    tauri_plugin_opener::open_path(&path, None::<&str>)
        .map_err(|_| error(MAESTRO_REPORT_OPEN).param("path", path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn maestro_export_workbook(workbook_id: String, path: PathBuf) -> Result<()> {
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|value| value.eq_ignore_ascii_case("xlsx"))
    {
        return Err(error(MAESTRO_INPUT));
    }
    download_file(
        &configured_url()?,
        &route(&["workbooks", segment(Some(&workbook_id))?, "source"]),
        &path,
        Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    )
    .await
}

async fn download_file(
    url: &str,
    route: &str,
    path: &Path,
    media_type: Option<&str>,
) -> Result<()> {
    let response = request(url, Method::GET, route)?
        .timeout(Duration::from_secs(90))
        .send()
        .await
        .map_err(|_| error(MAESTRO_CONNECTION))?;
    let mut response = parse_response(response).await?;
    if let Some(expected) = media_type {
        let actual = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|header| header.to_str().ok())
            .and_then(|header| header.split(';').next());
        if !actual.is_some_and(|actual| actual.trim().eq_ignore_ascii_case(expected)) {
            return Err(error(MAESTRO_PROTOCOL));
        }
    }
    let parent = path
        .parent()
        .filter(|dir| *dir != Path::new(""))
        .ok_or_else(|| error(MAESTRO_INPUT))?;
    let temporary = tempfile::NamedTempFile::new_in(parent).map_err(|_| error(MAESTRO_STORAGE))?;
    let (file, pending) = temporary.into_parts();
    let mut output = tokio::fs::File::from_std(file);
    while let Some(bytes) = response
        .chunk()
        .await
        .map_err(|_| error(MAESTRO_CONNECTION))?
    {
        output
            .write_all(&bytes)
            .await
            .map_err(|_| error(MAESTRO_STORAGE))?;
    }
    output
        .sync_all()
        .await
        .map_err(|_| error(MAESTRO_STORAGE))?;
    drop(output);
    pending.persist(path).map_err(|_| error(MAESTRO_STORAGE))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_service_cannot_redirect_to_another_host() {
        assert_eq!(endpoint("http://127.0.0.1:8000/").unwrap(), DEFAULT_URL);
        assert!(endpoint("https://127.0.0.1:8000").is_err());
        assert!(endpoint("http://127.0.0.1:8000/a").is_err());
        assert!(endpoint("http://127.0.0.1@example.invalid").is_err());
        assert!(endpoint("http://user@127.0.0.1").is_err());
        assert!(segment(Some("../runs")).is_err());
        assert_eq!(route(&["runs", "a?b#c", "cases"]), "runs/a%3Fb%23c/cases");
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires the configured sibling Maestro Windows project"]
    async fn launches_desktop_service_and_reuses_it() {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let url = format!("http://127.0.0.1:{port}");
        let checks = async {
            ensure_desktop(&url).await?;
            let pid = DESKTOP_PROCESS
                .lock()
                .await
                .as_ref()
                .map(|run| run.child.id());
            ensure_desktop(&url).await?;
            let reused = DESKTOP_PROCESS
                .lock()
                .await
                .as_ref()
                .map(|run| run.child.id());
            let path = format!("run-requests/{}", Uuid::new_v4());
            let result = json_response(request(&url, Method::GET, &path)?, 5).await?;
            Ok::<_, AppError>((pid, reused, result))
        }
        .await;

        if let Some(mut process) = DESKTOP_PROCESS.lock().await.take() {
            let terminated = std::process::Command::new("taskkill.exe")
                .args(["/T", "/F", "/PID", &process.child.id().to_string()])
                .output()
                .is_ok_and(|result| result.status.success());
            if terminated {
                let _ = process.child.wait();
            }
        }
        let (pid, reused, result) = checks.unwrap();
        assert!(pid.is_some());
        assert_eq!(pid, reused);
        assert!(result["run"].is_null());
    }
}
