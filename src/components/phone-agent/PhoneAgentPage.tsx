import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ArrowDown,
  Bot,
  CheckCircle2,
  AlertCircle,
  Hand,
  LoaderCircle,
  CircleStop,
  ChevronDown,
  Copy,
  Plus,
  Square,
} from "lucide-react";
import { useT, errorText } from "@/i18n";
import { phoneAgentActive, type PhoneAgentSnapshot } from "@/lib/phoneAgent";
import { getDeviceBySerial } from "@/lib/device";
import { isTauriRuntime, writeHostClipboardText } from "@/lib/tauri";
import { useDeviceStore } from "@/store/device";
import { useUiStore } from "@/store/ui";
import { startPhoneAgentRuntime, usePhoneAgentStore } from "@/store/phoneAgent";
import { useFeedbackStore } from "@/store/feedback";
import { toAppError } from "@/i18n/errors";
export function PhoneAgentPage({ active }: { active: boolean }) {
  const t = useT(),
    p = t.phoneAgent;
  const draft = usePhoneAgentStore((s) => s.draft),
    tasks = usePhoneAgentStore((s) => s.tasks);
  const config = usePhoneAgentStore((s) => s.config),
    pending = usePhoneAgentStore((s) => s.pending);
  const error = usePhoneAgentStore((s) => s.error),
    responding = usePhoneAgentStore((s) => s.responding);
  const devices = useDeviceStore((s) => s.devices),
    selected = useDeviceStore((s) => s.selectedDevice);
  const device = getDeviceBySerial(devices, selected),
    serial = device?.state === "device" ? device.serial : null;
  const current = tasks[tasks.length - 1],
    busy = pending || phoneAgentActive(current);
  const openSettings = useUiStore((s) => s.openSettings);
  const input = useRef<HTMLTextAreaElement>(null),
    viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const observedTasks = useRef(tasks);
  const [newMessages, setNewMessages] = useState(false),
    [now, setNow] = useState(Date.now());
  useEffect(startPhoneAgentRuntime, []);
  useEffect(() => {
    if (!busy || !active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [busy, active]);
  useEffect(() => {
    const updated = observedTasks.current !== tasks;
    observedTasks.current = tasks;
    if (!tasks.length) {
      following.current = true;
      setNewMessages(false);
      return;
    }
    if (following.current && active) {
      viewport.current?.scrollTo({ top: viewport.current.scrollHeight });
      setNewMessages(false);
    } else if (updated) setNewMessages(true);
  }, [tasks, active]);
  useEffect(() => {
    if (input.current) {
      input.current.style.height = "auto";
      input.current.style.height = `${Math.min(144, Math.max(64, input.current.scrollHeight))}px`;
    }
  }, [draft]);
  function statusIcon(status: string) {
    if (status === "completed") return <CheckCircle2 className="h-4 w-4" />;
    if (status === "failed" || status === "limit_reached")
      return <AlertCircle className="h-4 w-4 text-err" />;
    if (status === "stopped") return <CircleStop className="h-4 w-4" />;
    if (status.startsWith("awaiting_")) return <Hand className="h-4 w-4" />;
    return <LoaderCircle className="h-4 w-4 motion-safe:animate-spin" />;
  }
  const hint = !isTauriRuntime()
    ? p.desktopOnly
    : !config?.configured
      ? p.noKey
      : !serial
        ? p.noDevice
        : null;
  function send() {
    if (busy || !serial || hint) return;
    void usePhoneAgentStore.getState().send(serial);
  }
  async function copy(text: string) {
    try {
      await writeHostClipboardText(text);
      useFeedbackStore.getState().showToast("success", (m) => m.common.copied);
    } catch (e) {
      useFeedbackStore.getState().showToast("error", toAppError(e));
    }
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-paper text-ink">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-rule px-6 py-4">
        <div>
          <h1 className="text-xl font-semibold">{p.title}</h1>
          <p className="mt-1 text-xs text-ink2">{p.subtitle}</p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            usePhoneAgentStore.getState().clear();
            input.current?.focus();
          }}
          className="flex h-8 items-center gap-1.5 border border-rule bg-surface px-3 text-xs hover:bg-hover disabled:opacity-40"
        >
          <Plus className="h-4 w-4" />
          {p.newTask}
        </button>
      </header>
      <div
        ref={viewport}
        onScroll={() => {
          if (!active) return;
          const v = viewport.current;
          if (v) {
            following.current =
              v.scrollHeight - v.scrollTop - v.clientHeight < 70;
            if (following.current) setNewMessages(false);
          }
        }}
        className="min-h-0 flex-1 overflow-y-auto px-6 py-6"
      >
        <div className="mx-auto flex max-w-[860px] flex-col gap-7">
          {!tasks.length && (
            <div className="mx-auto my-8 w-full max-w-[510px] text-center">
              <Bot className="mx-auto mb-4 h-9 w-9 text-ink2" />
              <h2 className="text-xl font-semibold">{p.welcome}</h2>
              <p className="mb-5 mt-2 text-xs text-ink2">{p.welcomeHint}</p>
              <div className="grid gap-2">
                {p.examples.map((example) => (
                  <button
                    key={example}
                    type="button"
                    onClick={() => {
                      usePhoneAgentStore.getState().setDraft(example);
                      input.current?.focus();
                    }}
                    className="border border-rule bg-surface px-4 py-3 text-left text-xs hover:bg-hover"
                  >
                    {example}
                  </button>
                ))}
              </div>
            </div>
          )}
          {tasks.map((task) => (
            <article key={task.task_id} className="space-y-5">
              <div className="ml-auto max-w-[85%] whitespace-pre-wrap break-words border border-rule bg-hover px-4 py-3 text-sm">
                <div className="mb-1 text-right text-[11px] text-ink2">
                  {p.you}
                </div>
                {task.task}
              </div>
              <div>
                <div className="mb-3 flex items-center gap-2 text-xs font-semibold">
                  <Bot className="h-4 w-4" />
                  {p.title}
                </div>
                <div className="border border-rule bg-surface p-4">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    {statusIcon(task.status)}
                    {p.statuses[task.status]}
                    <span className="ml-auto text-[11px] font-normal text-ink2">
                      {p.elapsed(
                        Math.max(
                          0,
                          Math.floor(
                            ((task.ended_at ?? now) - task.started_at) / 1000,
                          ),
                        ),
                      )}
                    </span>
                  </div>
                  <div
                    aria-live="polite"
                    className="mt-3 whitespace-pre-wrap break-words text-sm"
                  >
                    {task.error
                      ? errorText(task.error, t)
                      : task.result ||
                        (task.status === "stopped"
                          ? p.stopped
                          : task.status === "limit_reached"
                            ? p.limit
                            : p.phases[task.phase as keyof typeof p.phases] ||
                              p.waiting)}
                  </div>
                  <p className="mt-2 break-all text-[11px] text-ink2">
                    {p.boundTarget(task.serial)}
                  </p>
                  {task.error && <FailureDetails task={task} />}
                  {task.limits && <p className="mt-1 text-[11px] text-ink2">{p.taskLimits(task.limits.maxSteps, task.limits.timeoutSeconds / 60)}</p>}
                  {task.intervention && (
                    <div className="mt-4 border-t border-rule pt-3">
                      <p className="whitespace-pre-wrap break-words text-sm">
                        {task.intervention.message}
                      </p>
                      <div className="mt-3 flex gap-2">
                        <button
                          type="button"
                          disabled={responding || task.status === "stopping"}
                          onClick={() =>
                            void usePhoneAgentStore.getState().respond(true)
                          }
                          className="bg-ink px-3 py-2 text-xs text-onink disabled:opacity-40"
                        >
                          {task.intervention.kind === "takeover"
                            ? p.continue
                            : p.confirm}
                        </button>
                        <button
                          type="button"
                          disabled={responding}
                          onClick={() =>
                            void usePhoneAgentStore.getState().stop()
                          }
                          className="border border-rule px-3 py-2 text-xs"
                        >
                          {p.cancel}
                        </button>
                      </div>
                    </div>
                  )}
                  {task.result && (
                    <button
                      type="button"
                      onClick={() => void copy(task.result!)}
                      className="mt-3 inline-flex items-center gap-1.5 text-xs text-ink2"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      {p.copy}
                    </button>
                  )}
                  {!!task.steps.length && (
                    <details open={task.status === "failed" ? true : undefined} className="mt-4 border-t border-dashed border-rule pt-3">
                      <summary className="flex cursor-pointer items-center gap-1.5 text-xs text-ink2">
                        <ChevronDown className="h-3.5 w-3.5" />
                        {p.steps(task.steps.length)}
                      </summary>
                      <ol className="mt-2 space-y-2">
                        {task.steps.map((step) => (
                          <li
                            key={step.index}
                            className="flex gap-3 py-1 text-xs"
                          >
                            <span className="font-data text-ink3">
                              {step.index.toString().padStart(2, "0")}
                            </span>
                            <div>
                              {p.actions[
                                step.action as keyof typeof p.actions
                              ] || step.action}
                              <span className="ml-2 text-ink2">
                                {p.stepStatuses[step.status as keyof typeof p.stepStatuses] || step.status}
                              </span>
                              {step.message && (
                                <p className="mt-1 whitespace-pre-wrap break-words text-ink2">
                                  {step.message}
                                </p>
                              )}
                            </div>
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
      <footer className="shrink-0 px-6 pb-4 pt-2">
        <div className="mx-auto max-w-[860px]">
          {newMessages && (
            <button
              type="button"
              onClick={() => {
                following.current = true;
                viewport.current?.scrollTo({
                  top: viewport.current.scrollHeight,
                });
                setNewMessages(false);
              }}
              className="mb-2 flex items-center gap-1 text-xs"
            >
              <ArrowDown className="h-3.5 w-3.5" />
              {p.newMessages}
            </button>
          )}
          {error && (
            <p role="alert" className="mb-2 break-words text-xs text-err">
              {errorText(error, t)}
            </p>
          )}
          {hint && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink2">
              <span>{hint}</span>
              {isTauriRuntime() && !config?.configured && (
                <button
                  type="button"
                  onClick={() => openSettings("phoneagent")}
                  className="underline"
                >
                  {p.settings}
                </button>
              )}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
            className="border border-rule bg-surface p-3 focus-within:border-ink3"
          >
            <textarea
              ref={input}
              value={draft}
              maxLength={8000}
              aria-label={p.inputLabel}
              onChange={(e) =>
                usePhoneAgentStore.getState().setDraft(e.target.value)
              }
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  (e.ctrlKey || e.metaKey) &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder={p.placeholder}
              rows={2}
              className="block max-h-36 min-h-16 w-full resize-none bg-transparent text-sm outline-none"
            />
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="min-w-0 break-all text-[11px] text-ink2">
                {busy && current
                  ? p.boundTarget(current.serial)
                  : serial
                    ? p.target(serial)
                    : p.noDevice}
              </span>
              <button
                type={busy ? "button" : "submit"}
                disabled={
                  busy
                    ? pending || current?.status === "stopping"
                    : !!hint || !draft.trim()
                }
                onClick={
                  busy
                    ? () => void usePhoneAgentStore.getState().stop()
                    : undefined
                }
                className="flex h-9 shrink-0 items-center gap-2 bg-ink px-4 text-xs text-onink disabled:opacity-40"
              >
                {busy ? (
                  <Square className="h-4 w-4" />
                ) : (
                  <ArrowUp className="h-4 w-4" />
                )}
                {busy
                  ? current?.status === "stopping"
                    ? p.stopping
                    : p.stop
                  : p.send}
              </button>
            </div>
          </form>
          <div className="mt-2 text-center text-[11px] text-ink3">
            {p.shortcut}
            <span className="mx-2">·</span>
            {p.privacy}
          </div>
        </div>
      </footer>
    </div>
  );
}

function FailureDetails({ task }: { task: PhoneAgentSnapshot }) {
  const p = useT().phoneAgent;
  const params = task.error?.params ?? {};
  const reason = typeof params.reason === "string" ? params.reason : "";
  return (
    <div className="mt-3 space-y-1 border-l-2 border-err pl-3 text-xs">
      <p>{p.failureStage}：{p.failureStages[task.phase as keyof typeof p.failureStages] || task.phase}</p>
      {reason && <p>{p.reasons[reason as keyof typeof p.reasons] || reason}</p>}
      <details>
        <summary className="cursor-pointer text-ink2">{p.diagnostic}</summary>
        <p className="mt-1 break-all font-data text-ink2">{task.error?.code}</p>
        {typeof params.actionName === "string" && <p>{p.parseActionLabel}：{p.actions[params.actionName as keyof typeof p.actions] || params.actionName}</p>}
        {typeof params.parameter === "string" && <p>{p.parseParameterLabel}：{p.parameterNames[params.parameter as keyof typeof p.parameterNames] || params.parameter}</p>}
        {(Object.keys(p.diagnosticLabels) as (keyof typeof p.diagnosticLabels)[]).map((name) => {
          const value = params[name];
          if (value === undefined) return null;
          const display = name === "networkCause"
            ? p.networkCauses[String(value) as keyof typeof p.networkCauses] || value
            : name === "payloadKind" ? p.payloadKinds[String(value) as keyof typeof p.payloadKinds] || value : value;
          return <p key={name} className="break-all text-ink2">{p.diagnosticLabels[name]}：{display}</p>;
        })}
      </details>
    </div>
  );
}
