use crate::error::AppError;
use serde::Serialize;
use serde_json::Value;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tempfile::TempDir;

// The worker receives this owned directory through stdin. Query callers provide
// call IDs only; filenames are derived from already validated trace references.
static REQUESTS: Mutex<VecDeque<(String, Arc<TempDir>)>> = Mutex::new(VecDeque::new());

pub(super) fn begin(task_id: &str) -> std::io::Result<PathBuf> {
    let directory = Arc::new(
        tempfile::Builder::new()
            .prefix("adb-gui-mobilerun-")
            .tempdir()?,
    );
    let path = directory.path().to_path_buf();
    let mut requests = REQUESTS.lock().unwrap();
    requests.push_back((task_id.to_owned(), directory));
    if requests.len() > 20 {
        requests.pop_front();
    }
    Ok(path)
}

pub(super) fn clear() {
    REQUESTS.lock().unwrap().clear();
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    role: String,
    text: String,
    images: Vec<String>,
    extra: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestDetail {
    request_id: String,
    messages: Vec<Message>,
    tools: Option<String>,
    parameters: String,
    json: String,
}

fn present(request_id: String, mut body: Value) -> RequestDetail {
    let mut messages = Vec::new();
    if let Some(entries) = body.get_mut("messages").and_then(Value::as_array_mut) {
        for entry in entries {
            let mut text = Vec::new();
            let mut images = Vec::new();
            match entry.get_mut("content") {
                Some(Value::String(content)) => text.push(content.clone()),
                Some(Value::Array(blocks)) => {
                    for block in blocks {
                        if let Some(content) = block.get("text").and_then(Value::as_str) {
                            text.push(content.to_owned());
                        }
                        if let Some(url) = block
                            .get_mut("image_url")
                            .and_then(|image| image.get_mut("url"))
                        {
                            if let Some(source) = url.as_str() {
                                images.push(source.to_owned());
                                *url = Value::String(format!("[image {}]", images.len()));
                            }
                        }
                    }
                }
                _ => {}
            }
            let mut extra = entry.clone();
            if let Some(fields) = extra.as_object_mut() {
                fields.remove("role");
                fields.remove("content");
            }
            messages.push(Message {
                role: entry
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown")
                    .to_owned(),
                text: text.join("\n"),
                images,
                extra: match extra.as_object() {
                    Some(fields) if fields.is_empty() => String::new(),
                    _ => format!("{extra:#}"),
                },
            });
        }
    }
    let mut parameters = body.clone();
    if let Some(fields) = parameters.as_object_mut() {
        fields.remove("messages");
        fields.remove("tools");
    }
    RequestDetail {
        request_id,
        messages,
        tools: body.get("tools").map(|tools| format!("{tools:#}")),
        parameters: format!("{parameters:#}"),
        json: format!("{body:#}"),
    }
}

#[tauri::command]
pub async fn mobile_run_request_detail(
    task_id: String,
    call_id: String,
) -> Result<Option<RequestDetail>, AppError> {
    let request_id = super::trace::mobile_run_step_detail(task_id.clone(), call_id)
        .and_then(|detail| detail.request_id);
    let request_id = match request_id {
        Some(id) => id,
        None => return Ok(None),
    };
    let directory = REQUESTS
        .lock()
        .unwrap()
        .iter()
        .find(|(id, _)| id == &task_id)
        .map(|(_, directory)| Arc::clone(directory));
    let directory = match directory {
        Some(directory) => directory,
        None => return Ok(None),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let content = std::fs::read(directory.path().join(format!("{request_id}.json")))
            .map_err(|_| super::error(crate::error_codes::MOBILE_RUN_PROTOCOL))?;
        let body = serde_json::from_slice(&content)
            .map_err(|_| super::error(crate::error_codes::MOBILE_RUN_PROTOCOL))?;
        Ok(Some(present(request_id, body)))
    })
    .await
    .map_err(|_| super::error(crate::error_codes::MOBILE_RUN_PROTOCOL))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_messages_tools_and_parameters_and_separates_image_payloads() {
        let result = present(
            "request-2".into(),
            serde_json::json!({
                "model":"fixture", "stream":false, "tools":[{"type":"function"}],
                "messages":[{"role":"system","content":"instructions"},
                    {"role":"assistant","content":null,"tool_calls":[{"id":"call-1"}]},
                    {"role":"user","content":[{"type":"text","text":"手机状态"},
                        {"type":"image_url","image_url":{"url":"data:image/png;base64,fixture"}}]}]
            }),
        );
        assert_eq!(result.messages.len(), 3);
        assert_eq!(result.messages[2].text, "手机状态");
        assert_eq!(result.messages[2].images, ["data:image/png;base64,fixture"]);
        assert!(result.messages[1].extra.contains("tool_calls"));
        assert!(result.parameters.contains("fixture"));
        assert!(result.tools.is_some());
        assert!(!result.json.contains("base64"));
        assert!(result.json.contains("[image 1]"));
    }
}
