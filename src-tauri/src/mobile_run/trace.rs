use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub(super) enum CallState {
    Running,
    Succeeded,
    Failed,
    Interrupted,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    pub(super) call_id: String,
    round_id: String,
    pub(super) tool: String,
    arguments: String,
    analysis: String,
    plan: String,
    role: String,
    pub(super) request_id: Option<String>,
    pub(super) state: CallState,
    started_at: u64,
    ended_at: Option<u64>,
    duration_ms: Option<u64>,
    summary: String,
    truncated: bool,
    pub(super) seq: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Changed<'a> {
    task_id: &'a str,
    call_id: &'a str,
    seq: u64,
}

struct TaskTrace {
    id: String,
    calls: Vec<Detail>,
}

static TRACES: Mutex<VecDeque<TaskTrace>> = Mutex::new(VecDeque::new());

pub(super) fn begin(task_id: &str) {
    let mut traces = TRACES.lock().unwrap();
    traces.push_back(TaskTrace {
        id: task_id.to_owned(),
        calls: Vec::new(),
    });
    if traces.len() > 20 {
        traces.pop_front();
    }
}

fn valid_id(value: &str, prefix: &str) -> bool {
    value.strip_prefix(prefix).is_some_and(|number| {
        !number.is_empty() && number.len() <= 8 && number.bytes().all(|byte| byte.is_ascii_digit())
    })
}

impl Detail {
    fn normalize(&mut self, key: &str) -> bool {
        if !valid_id(&self.call_id, "call-")
            || !valid_id(&self.round_id, "round-")
            || self.seq == 0
            || self.tool.is_empty()
            || self.tool.len() > 80
            || !matches!(self.role.as_str(), "FastAgent" | "Executor")
            || self
                .request_id
                .as_ref()
                .is_some_and(|id| !valid_id(id, "request-"))
            || (self.state == CallState::Running) != self.ended_at.is_none()
        {
            return false;
        }
        for value in [
            &mut self.arguments,
            &mut self.analysis,
            &mut self.plan,
            &mut self.summary,
        ] {
            if !key.is_empty() {
                *value = value.replace(key, "[redacted]");
            }
            if value.len() > 8192 {
                *value = value.chars().take(2048).collect();
                self.truncated = true;
            }
        }
        true
    }

    fn bytes(&self) -> usize {
        self.arguments.len() + self.analysis.len() + self.plan.len() + self.summary.len() + 512
    }
}

fn insert(traces: &mut VecDeque<TaskTrace>, task_id: &str, detail: &Detail) -> bool {
    let Some(task) = traces.iter_mut().find(|task| task.id == task_id) else {
        return false;
    };
    if let Some(previous) = task
        .calls
        .iter_mut()
        .find(|call| call.call_id == detail.call_id)
    {
        if previous.seq >= detail.seq
            || previous.state != CallState::Running
            || previous.started_at != detail.started_at
            || previous.tool != detail.tool
            || previous.round_id != detail.round_id
        {
            return false;
        }
        *previous = detail.clone();
    } else if task.calls.len() < 500 {
        task.calls.push(detail.clone());
    } else {
        return false;
    }
    while traces.len() > 1
        && traces
            .iter()
            .flat_map(|task| &task.calls)
            .map(Detail::bytes)
            .sum::<usize>()
            > 16 * 1024 * 1024
    {
        traces.pop_front();
    }
    true
}

pub(super) fn record(app: &AppHandle, task_id: &str, detail: &mut Detail, key: &str) -> bool {
    if !detail.normalize(key) || !insert(&mut TRACES.lock().unwrap(), task_id, detail) {
        return false;
    }
    let _ = app.emit(
        "mobile-run-detail-updated",
        Changed {
            task_id,
            call_id: &detail.call_id,
            seq: detail.seq,
        },
    );
    true
}

pub(super) fn interrupt(app: &AppHandle, task_id: &str, ended_at: u64) {
    let mut traces = TRACES.lock().unwrap();
    if let Some(task) = traces.iter_mut().find(|task| task.id == task_id) {
        for call in &mut task.calls {
            if call.state == CallState::Running {
                call.state = CallState::Interrupted;
                call.ended_at = Some(ended_at);
                call.duration_ms = Some(ended_at.saturating_sub(call.started_at));
                call.seq += 1;
                let _ = app.emit(
                    "mobile-run-detail-updated",
                    Changed {
                        task_id,
                        call_id: &call.call_id,
                        seq: call.seq,
                    },
                );
            }
        }
    }
}

#[tauri::command]
pub fn mobile_run_step_detail(task_id: String, call_id: String) -> Option<Detail> {
    TRACES
        .lock()
        .unwrap()
        .iter()
        .find(|task| task.id == task_id)
        .and_then(|task| task.calls.iter().find(|call| call.call_id == call_id))
        .cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn detail(state: &str, seq: u64) -> Detail {
        serde_json::from_value(serde_json::json!({
            "callId":"call-1", "roundId":"round-1", "tool":"click", "arguments":"fixture-key",
            "analysis":"fixture-key", "plan":"", "role":"FastAgent", "state":state,
            "startedAt":100, "endedAt":if state == "running" { None } else { Some(200) },
            "durationMs":null, "summary":"", "truncated":false, "seq":seq
        }))
        .unwrap()
    }

    #[test]
    fn updates_one_call_and_rejects_stale_cross_task_or_terminal_updates() {
        let mut store = VecDeque::from([TaskTrace {
            id: "task".into(),
            calls: Vec::new(),
        }]);
        assert!(insert(&mut store, "task", &detail("running", 1)));
        assert!(!insert(&mut store, "other", &detail("succeeded", 2)));
        assert!(!insert(&mut store, "task", &detail("running", 1)));
        assert!(insert(&mut store, "task", &detail("succeeded", 2)));
        assert!(!insert(&mut store, "task", &detail("running", 3)));
        assert_eq!(store[0].calls.len(), 1);
        assert_eq!(store[0].calls[0].state, CallState::Succeeded);
    }

    #[test]
    fn redacts_content_and_validates_identifiers() {
        let mut value = detail("running", 1);
        assert!(value.normalize("fixture-key"));
        assert_eq!(value.analysis, "[redacted]");
        assert_eq!(value.arguments, "[redacted]");
        value.call_id = "invalid".into();
        assert!(!value.normalize("fixture-key"));
    }
}
