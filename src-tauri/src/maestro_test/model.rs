use super::*;
static CONFIG: Mutex<()> = Mutex::const_new(());
#[derive(Default, Serialize, Deserialize)]
pub struct Config {
    #[serde(default)]
    initialized: bool,
    enabled: bool,
    url: String,
    model: String,
    key: String,
}

pub(super) async fn sync(url: &str) -> Result<()> {
    if !cfg!(windows) {
        return Ok(());
    }
    let mut config = credential::read()?;
    if !config.initialized {
        let value = json_response(
            request(url, Method::POST, "system/model/desktop-transfer")?,
            15,
        )
        .await?;
        config = serde_json::from_value(value).map_err(|_| error(MAESTRO_PROTOCOL))?;
        config.initialized = true;
        credential::write(&config)?;
    }
    json_response(
        request(url, Method::POST, "system/model")?.json(&config),
        35,
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn maestro_model(action: String, update: Option<Value>) -> Result<Value> {
    let _lock = CONFIG.lock().await;
    let url = configured_url()?;
    ensure_desktop(&url).await?;
    if action == "read" {
        sync(&url).await?;
        let mut status = json_response(request(&url, Method::GET, "system/model")?, 10).await?;
        let saved = credential::read()?;
        if !saved.url.is_empty() {
            status["url"] = Value::String(saved.url);
            status["model"] = Value::String(saved.model);
            status["enabled"] = Value::Bool(saved.enabled);
            status["keySaved"] = Value::Bool(!saved.key.is_empty());
        }
        return Ok(status);
    }
    if !matches!(action.as_str(), "save" | "test") {
        return Err(error(MAESTRO_INPUT));
    }
    let mut update = update.ok_or_else(|| error(MAESTRO_INPUT))?;
    let raw_url = update["url"]
        .as_str()
        .unwrap_or("")
        .trim()
        .trim_end_matches('/');
    update["url"] = Value::String(
        raw_url
            .strip_suffix("/chat/completions")
            .unwrap_or(raw_url)
            .into(),
    );
    let previous = credential::read()?;
    if update["key"].as_str().is_none_or(str::is_empty) && update["url"] == previous.url {
        update["key"] = Value::String(previous.key);
    }
    let mut config: Config = serde_json::from_value(update).map_err(|_| error(MAESTRO_INPUT))?;
    config.initialized = true;
    let route = if action == "test" {
        "system/model/test"
    } else {
        "system/model"
    };
    let response = json_response(request(&url, Method::POST, route)?.json(&config), 40).await?;
    if action == "save" {
        credential::write(&config)?;
    }
    Ok(response)
}

#[cfg(windows)]
mod credential {
    use super::*;
    use windows_sys::Win32::Security::Credentials::{
        CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_MAX_CREDENTIAL_BLOB_SIZE,
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };

    fn target() -> Vec<u16> {
        "com.qi.adb-gui/maestro/model-v1\0".encode_utf16().collect()
    }

    pub fn read() -> Result<Config> {
        let target = target();
        let mut ptr = std::ptr::null_mut();
        // SAFETY: the target is NUL-terminated and the OS allocation is freed with CredFree.
        unsafe {
            if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) == 0 {
                if std::io::Error::last_os_error().raw_os_error() == Some(1168) {
                    return Ok(Config::default());
                }
                return Err(error(MAESTRO_STORAGE));
            }
            let entry = &*ptr;
            let value = if entry.CredentialBlobSize <= CRED_MAX_CREDENTIAL_BLOB_SIZE
                && !entry.CredentialBlob.is_null()
            {
                serde_json::from_slice(std::slice::from_raw_parts(
                    entry.CredentialBlob,
                    entry.CredentialBlobSize as usize,
                ))
                .map_err(|_| error(MAESTRO_STORAGE))
            } else {
                Err(error(MAESTRO_STORAGE))
            };
            CredFree(ptr.cast());
            value
        }
    }

    pub fn write(config: &Config) -> Result<()> {
        let mut bytes = serde_json::to_vec(config).map_err(|_| error(MAESTRO_INPUT))?;
        if bytes.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
            bytes.fill(0);
            return Err(error(MAESTRO_INPUT));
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
            Err(error(MAESTRO_STORAGE))
        }
    }
}

#[cfg(not(windows))]
mod credential {
    use super::*;
    pub fn read() -> Result<Config> {
        Ok(Config::default())
    }
    pub fn write(_: &Config) -> Result<()> {
        Err(error(MAESTRO_MODE))
    }
}
