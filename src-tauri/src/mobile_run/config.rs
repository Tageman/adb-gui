use super::{error, runtime};
use crate::{error::AppError, error_codes as codes};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::AppHandle;

static CONFIG: Mutex<()> = Mutex::new(());

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub url: String,
    pub model: String,
    pub key: String,
    pub max_steps: u16,
    pub timeout_seconds: u64,
    pub vision: bool,
    #[serde(default)]
    pub reasoning: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            url: String::new(),
            model: String::new(),
            key: String::new(),
            max_steps: 30,
            timeout_seconds: 600,
            vision: true,
            reasoning: false,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigStatus {
    url: String,
    model: String,
    key_saved: bool,
    max_steps: u16,
    timeout_seconds: u64,
    vision: bool,
    reasoning: bool,
    runtime_ready: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    url: String,
    model: String,
    key: Option<String>,
    max_steps: u16,
    timeout_seconds: u64,
    #[serde(default = "default_vision")]
    vision: bool,
    reasoning: Option<bool>,
}

fn default_vision() -> bool {
    true
}

fn status(app: &AppHandle, config: Config) -> ConfigStatus {
    ConfigStatus {
        url: config.url,
        model: config.model,
        key_saved: !config.key.is_empty(),
        max_steps: config.max_steps,
        timeout_seconds: config.timeout_seconds,
        vision: config.vision,
        reasoning: config.reasoning,
        runtime_ready: runtime(app).is_some(),
    }
}

fn normalize_url(value: &str) -> Result<String, AppError> {
    let url = Url::parse(value.trim()).map_err(|_| error(codes::MOBILE_RUN_CONFIG))?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !(url.scheme() == "https" || (url.scheme() == "http" && loopback))
    {
        return Err(error(codes::MOBILE_RUN_CONFIG));
    }
    let base = url.as_str().trim_end_matches('/');
    Ok(base
        .strip_suffix("/chat/completions")
        .unwrap_or(base)
        .trim_end_matches('/')
        .into())
}

fn apply(previous: Config, update: Update) -> Result<Config, AppError> {
    let url = normalize_url(&update.url)?;
    let model = update.model.trim();
    if url.len() > 1024
        || model.is_empty()
        || model.len() > 200
        || model.chars().any(char::is_control)
        || !(1..=500).contains(&update.max_steps)
        || !(60..=7200).contains(&update.timeout_seconds)
        || update.timeout_seconds % 60 != 0
    {
        return Err(error(codes::MOBILE_RUN_CONFIG));
    }
    let key = match update
        .key
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(value) => value.into(),
        None if url == previous.url && !previous.key.is_empty() => previous.key,
        None => return Err(error(codes::MOBILE_RUN_KEY)),
    };
    if key.len() > 1024 || key.chars().any(char::is_control) {
        return Err(error(codes::MOBILE_RUN_CONFIG));
    }
    Ok(Config {
        url,
        model: model.into(),
        key,
        max_steps: update.max_steps,
        timeout_seconds: update.timeout_seconds,
        vision: update.vision,
        reasoning: update.reasoning.unwrap_or(previous.reasoning),
    })
}

pub(super) fn load() -> Result<Config, AppError> {
    if !cfg!(windows) {
        return Err(error(codes::MOBILE_RUN_PLATFORM));
    }
    let _config = CONFIG.lock().unwrap();
    credential::read()
}

#[tauri::command]
pub fn mobile_run_config(app: AppHandle) -> Result<ConfigStatus, AppError> {
    Ok(status(&app, load()?))
}

#[tauri::command]
pub fn mobile_run_save(app: AppHandle, update: Update) -> Result<ConfigStatus, AppError> {
    let _config = CONFIG.lock().unwrap();
    let config = apply(credential::read()?, update)?;
    credential::write(&config)?;
    Ok(status(&app, config))
}

#[cfg(windows)]
mod credential {
    use super::*;
    use windows_sys::Win32::Security::Credentials::{
        CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_MAX_CREDENTIAL_BLOB_SIZE,
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };

    fn target() -> Vec<u16> {
        "com.qi.adb-gui/mobilerun/config-v1\0"
            .encode_utf16()
            .collect()
    }

    pub fn read() -> Result<Config, AppError> {
        let target = target();
        let mut ptr = std::ptr::null_mut();
        // SAFETY: the target is NUL-terminated and the OS allocation is freed with CredFree.
        unsafe {
            if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) == 0 {
                if std::io::Error::last_os_error().raw_os_error() == Some(1168) {
                    return Ok(Config::default());
                }
                return Err(error(codes::MOBILE_RUN_CREDENTIAL));
            }
            let entry = &*ptr;
            let value = if entry.CredentialBlobSize <= CRED_MAX_CREDENTIAL_BLOB_SIZE
                && !entry.CredentialBlob.is_null()
            {
                serde_json::from_slice(std::slice::from_raw_parts(
                    entry.CredentialBlob,
                    entry.CredentialBlobSize as usize,
                ))
                .map_err(|_| error(codes::MOBILE_RUN_CREDENTIAL))
            } else {
                Err(error(codes::MOBILE_RUN_CREDENTIAL))
            };
            CredFree(ptr.cast());
            value
        }
    }

    pub fn write(config: &Config) -> Result<(), AppError> {
        let mut bytes = serde_json::to_vec(config).map_err(|_| error(codes::MOBILE_RUN_CONFIG))?;
        if bytes.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
            bytes.fill(0);
            return Err(error(codes::MOBILE_RUN_CONFIG));
        }
        let mut target = target();
        let entry = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_mut_ptr(),
            CredentialBlobSize: bytes.len() as u32,
            CredentialBlob: bytes.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..CREDENTIALW::default()
        };
        // SAFETY: both pointers in the credential refer to live buffers for the call.
        let saved = unsafe { CredWriteW(&entry, 0) } != 0;
        bytes.fill(0);
        if saved {
            Ok(())
        } else {
            Err(error(codes::MOBILE_RUN_CREDENTIAL))
        }
    }
}

#[cfg(not(windows))]
mod credential {
    use super::*;
    pub fn read() -> Result<Config, AppError> {
        Err(error(codes::MOBILE_RUN_PLATFORM))
    }
    pub fn write(_: &Config) -> Result<(), AppError> {
        Err(error(codes::MOBILE_RUN_PLATFORM))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_key_cannot_be_sent_to_a_changed_service() {
        let old = Config {
            url: "https://example.test/v1".into(),
            key: "secret".into(),
            ..Config::default()
        };
        let update = Update {
            url: "https://other.test/v1/chat/completions".into(),
            model: "model".into(),
            key: None,
            max_steps: 30,
            timeout_seconds: 600,
            vision: true,
            reasoning: None,
        };
        assert!(matches!(apply(old, update), Err(err) if err.code == codes::MOBILE_RUN_KEY));
        assert_eq!(
            normalize_url("https://example.test/v1/chat/completions/").unwrap(),
            "https://example.test/v1"
        );
        assert!(normalize_url("http://example.test/v1").is_err());
    }

    #[test]
    fn legacy_settings_default_to_fast_agent_and_can_enable_reasoning_independently() {
        let old: Config = serde_json::from_str(
            r#"{"url":"https://example.test/v1","model":"fixture","key":"secret","maxSteps":30,"timeoutSeconds":600,"vision":false}"#,
        )
        .unwrap();
        assert!(!old.reasoning);
        let update: Update = serde_json::from_str(
            r#"{"url":"https://example.test/v1","model":"fixture","maxSteps":30,"timeoutSeconds":600,"vision":false,"reasoning":true}"#,
        )
        .unwrap();
        let saved = apply(old, update).unwrap();
        assert!(saved.reasoning && !saved.vision);
        assert_eq!(saved.key, "secret");
    }
}
