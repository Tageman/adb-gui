use super::{command, error, spawn_worker, valid_serial, Failure, ENGINE, STATE};
use crate::{adb, device_task_coordinator, error::AppError, error_codes as codes};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;
use tauri::AppHandle;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::time::timeout;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SetupStatus {
    Ready,
    Accessibility,
    Keyboard,
    PortalUnavailable,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum SetupRecord {
    Setup { status: SetupStatus },
    Failed { code: Failure },
}

struct SetupLease(String);

impl Drop for SetupLease {
    fn drop(&mut self) {
        drop(STATE.lock().unwrap().setup_job.take());
        device_task_coordinator::release(ENGINE, &self.0);
    }
}

#[tauri::command]
pub async fn mobile_run_setup_device(
    app: AppHandle,
    serial: String,
) -> Result<SetupStatus, AppError> {
    if !valid_serial(&serial) {
        return Err(error(codes::MOBILE_RUN_INPUT));
    }
    let adb_path = adb::resolve_adb_path(&app)?;
    let mut command = command(&app, &adb_path)?;
    let temp = tempfile::tempdir().map_err(|_| error(codes::MOBILE_RUN_SETUP_DOWNLOAD))?;
    let (lease, mut child) = {
        let mut state = STATE.lock().unwrap();
        if state.shutdown {
            return Err(error(codes::MOBILE_RUN_STALE));
        }
        let id = uuid::Uuid::new_v4().to_string();
        device_task_coordinator::acquire(ENGINE, &id, &serial)
            .map_err(|_| error(codes::MOBILE_RUN_BUSY))?;
        match spawn_worker(&mut command) {
            Ok((job, child)) => {
                state.setup_job = Some(job);
                (SetupLease(id), child)
            }
            Err(_) => {
                device_task_coordinator::release(ENGINE, &id);
                return Err(error(codes::MOBILE_RUN_RUNTIME));
            }
        }
    };
    let response = timeout(Duration::from_secs(180), async {
        let protocol = || error(codes::MOBILE_RUN_PROTOCOL);
        let mut stdin = child.stdin.take().ok_or_else(protocol)?;
        let stdout = child.stdout.take().ok_or_else(protocol)?;
        let request = json!({
            "version": 1, "operation": "setup", "serial": serial,
            "adbPath": adb_path, "tempDir": temp.path(),
        });
        stdin
            .write_all(format!("{request}\n").as_bytes())
            .await
            .map_err(|_| protocol())?;
        drop(stdin);
        let mut bytes = Vec::new();
        stdout
            .take(8193)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| protocol())?;
        if bytes.len() > 8192 || !child.wait().await.is_ok_and(|status| status.success()) {
            return Err(protocol());
        }
        match serde_json::from_slice(&bytes).map_err(|_| protocol())? {
            SetupRecord::Setup { status } => Ok(status),
            SetupRecord::Failed { code } => Err(error(code.code())),
        }
    })
    .await;
    if !matches!(&response, Ok(Ok(_))) {
        // Kill the job before removing its temporary directory or allowing a new run.
        drop(STATE.lock().unwrap().setup_job.take());
        let _ = child.kill().await;
    }
    drop(lease);
    response.map_err(|_| error(codes::MOBILE_RUN_SETUP_TIMEOUT))?
}
