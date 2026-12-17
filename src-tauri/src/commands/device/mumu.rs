use std::{collections::BTreeSet, path::PathBuf, process::Stdio, time::Duration};

use serde::Deserialize;
use tauri::AppHandle;
use tokio::process::Command;

use super::parse_devices_snapshot;
use crate::adb;

const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(5);
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub(super) async fn connect_running_instances(app: &AppHandle) {
    if adb::is_shutting_down(app) {
        return;
    }
    // Refresh still returns the ordinary ADB list if MuMu is absent or its CLI is unavailable.
    let _ = tokio::time::timeout(DISCOVERY_TIMEOUT, discover_and_connect(app)).await;
}

fn manager_paths() -> Vec<PathBuf> {
    adb::windows_process_paths_by_name(&["MuMuNxMain.exe", "MuMuNxDevice.exe"])
        .unwrap_or_default()
        .into_iter()
        .filter_map(|exe| {
            exe.parent()?
                .ancestors()
                .map(|dir| dir.join("nx_main").join("MuMuManager.exe"))
                .find(|path| path.is_file())
        })
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

async fn discover_and_connect(app: &AppHandle) {
    let Ok(managers) = tauri::async_runtime::spawn_blocking(manager_paths).await else {
        return;
    };
    let mut addresses = BTreeSet::new();
    for manager in managers {
        let result = Command::new(&manager)
            .current_dir(
                manager
                    .parent()
                    .expect("manager has an installation directory"),
            )
            .args(["info", "-v", "all"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output()
            .await;
        if let Ok(output) = result {
            if output.status.success() {
                addresses.extend(running_addresses(&output.stdout));
            }
        }
    }
    if addresses.is_empty() {
        return;
    }
    let Ok(adb_path) = adb::resolve_adb_path(app) else {
        return;
    };
    let result = adb::prepare_async_command(app, &adb_path)
        .args(["devices", "-l"])
        .kill_on_drop(true)
        .output()
        .await;
    let Ok(snapshot) = result else {
        return;
    };
    if !snapshot.status.success() {
        return;
    }
    let (devices, _) = parse_devices_snapshot(&String::from_utf8_lossy(&snapshot.stdout));
    let mut connects = tokio::task::JoinSet::new();
    for address in addresses {
        if devices
            .iter()
            .any(|device| device.serial == address && device.state != "offline")
        {
            continue;
        }
        let mut command = adb::prepare_async_command(app, &adb_path);
        command.args(["connect", &address]).kill_on_drop(true);
        connects.spawn(async move { command.output().await });
    }
    while connects.join_next().await.is_some() {}
}

#[derive(Deserialize)]
struct Instance {
    is_process_started: bool,
    adb_host_ip: String,
    adb_port: u16,
}

fn running_addresses(stdout: &[u8]) -> BTreeSet<String> {
    let Ok(instances) =
        serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(stdout)
    else {
        return BTreeSet::new();
    };
    instances
        .into_values()
        .filter_map(|value| serde_json::from_value::<Instance>(value).ok())
        .filter(|instance| {
            instance.is_process_started
                && instance.adb_host_ip == "127.0.0.1"
                && instance.adb_port != 0
        })
        .map(|instance| format!("127.0.0.1:{}", instance.adb_port))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_running_loopback_instances_without_assuming_the_port() {
        let addresses = running_addresses(
            br#"{
            "0":{"is_process_started":true,"adb_host_ip":"127.0.0.1","adb_port":16384},
            "1":{"is_process_started":true,"adb_host_ip":"127.0.0.1","adb_port":24179},
            "2":{"is_process_started":false},
            "3":{"is_process_started":true,"adb_host_ip":"192.168.1.10","adb_port":5555},
            "4":{"is_process_started":true,"adb_host_ip":"127.0.0.1","adb_port":0},
            "5":{"is_process_started":true,"adb_host_ip":"127.0.0.1","adb_port":16384}
        }"#,
        );
        assert_eq!(
            addresses,
            BTreeSet::from(["127.0.0.1:16384".into(), "127.0.0.1:24179".into()])
        );
    }
}
