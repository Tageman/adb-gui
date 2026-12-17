import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, Bot, Plus, Square } from "lucide-react";
import { errorText, useT } from "@/i18n";
import { agentTaskActive, type ConversationTask } from "@/lib/agentConversation";
import { getDeviceBySerial } from "@/lib/device";
import { isTauriRuntime } from "@/lib/tauri";
import type { ConversationState } from "@/store/agentConversation";
import { useDeviceStore } from "@/store/device";
import { useUiStore } from "@/store/ui";
import type { SettingsSection } from "@/lib/settingsSections";
import type { Messages } from "@/i18n";

type ConversationLabels = Pick<Messages["mobileRunAgent"],
  "title" | "subtitle" | "welcome" | "example" | "placeholder" | "newTask" | "send" | "stop" |
  "noDevice" | "desktopOnly" | "settings" | "shortcut" | "privacy" | "target" | "elapsed" |
  "steps" | "step" | "statuses"> & { limit: (minutes: number, maxSteps?: number) => string };

export function AgentConversation({ active, section, labels: p, state, actionLabel, diagnosticsLabel, unreadLabel, progress, renderSteps, pauseFollow }: {
  active: boolean;
  section: SettingsSection;
  labels: ConversationLabels;
  state: ConversationState;
  actionLabel?: (action: string) => string;
  diagnosticsLabel?: string;
  unreadLabel?: string;
  progress?: (task: ConversationTask, now: number) => ReactNode;
  renderSteps?: (task: ConversationTask, now: number) => ReactNode;
  pauseFollow?: boolean;
}) {
  const t = useT();
  const { tasks, draft, pending, error, setDraft, send, stop, clear } = state;
  const { devices, selectedDevice } = useDeviceStore();
  const device = getDeviceBySerial(devices, selectedDevice);
  const serial = device?.state === "device" ? device.serial : null;
  const current = tasks[tasks.length - 1];
  const running = agentTaskActive(current);
  const busy = pending || running;
  const blocked = !isTauriRuntime() ? p.desktopOnly : !serial ? p.noDevice : null;
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [now, setNow] = useState(Date.now);
  const [unread, setUnread] = useState(false);
  const previousTasks = useRef(tasks);
  const previouslyActive = useRef(active);

  useEffect(() => {
    if (!active || !running) return;
    const initial = window.setTimeout(() => setNow(Date.now()), 0);
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, [active, running]);
  useEffect(() => {
    const changed = previousTasks.current !== tasks;
    const becameActive = active && !previouslyActive.current;
    previousTasks.current = tasks;
    previouslyActive.current = active;
    if (active && following.current && !pauseFollow && (changed || becameActive)) {
      viewport.current?.scrollTo({ top: viewport.current.scrollHeight });
    } else if (changed && unreadLabel && !following.current) {
      setUnread(true);
    }
  }, [active, tasks, unreadLabel, pauseFollow]);

  function submit() {
    if (serial && !blocked && !busy && draft.trim()) void send(serial);
  }
  return <div className="flex h-full min-h-0 flex-col">
    <header className="flex shrink-0 items-center justify-between gap-4 border-b border-rule px-6 py-4">
      <div><h1 className="text-xl font-semibold">{p.title}</h1><p className="mt-1 text-xs text-ink2">{p.subtitle}</p></div>
      <button type="button" disabled={busy} onClick={() => { following.current = true; setUnread(false); clear(); }}
        className="flex h-9 items-center gap-1.5 border border-rule bg-surface px-3 text-xs hover:bg-hover disabled:opacity-40">
        <Plus className="h-4 w-4" />{p.newTask}
      </button>
    </header>
    <div ref={viewport} className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6" onScroll={() => {
      const view = viewport.current;
      if (active && view) {
        following.current = view.scrollHeight - view.scrollTop - view.clientHeight < 64;
        if (following.current) setUnread(false);
      }
    }}>
      <div className="mx-auto max-w-[960px] space-y-7">
        {!tasks.length && <div className="flex min-h-[180px] flex-col items-center justify-center gap-5 text-center">
          <Bot className="h-8 w-8 text-ink2" /><h2 className="text-lg font-semibold">{p.welcome}</h2>
          <button type="button" onClick={() => setDraft(p.example)}
            className="max-w-lg border border-rule bg-surface px-4 py-3 text-left text-sm hover:bg-hover">{p.example}</button>
        </div>}
        {tasks.map((task) => <article key={task.id} className="space-y-4">
          <p className="ml-auto max-w-[90%] whitespace-pre-wrap break-words border border-rule bg-surface px-4 py-3 text-sm">{task.goal}</p>
          <div className="space-y-2 border border-rule bg-paper px-4 py-4">
            <p role="status" className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              <Bot className="h-4 w-4" /><span>{p.statuses[task.status]}</span>
              <span className="text-xs font-normal text-ink2">{p.elapsed(Math.max(0, Math.floor(((task.endedAt ?? now) - task.startedAt) / 1000)))}</span>
            </p>
            <p className="break-all text-xs text-ink2">{p.target(task.serial)} · {p.limit(task.timeoutSeconds / 60, task.maxSteps)}</p>
            {progress?.(task, now)}
            {task.error && <p role="alert" className="text-xs text-err">{errorText(task.error, t)}</p>}
            {task.error && diagnosticsLabel && <details className="text-xs text-ink2">
              <summary className="cursor-pointer">{diagnosticsLabel}</summary>
              <p className="mt-1 font-mono">{task.error.code}</p>
              {Object.entries(task.error.params ?? {}).map(([key, value]) => <p key={key} className="font-mono">{key} = {value}</p>)}
            </details>}
            {task.result && <p className="whitespace-pre-wrap break-words text-sm">{task.result}</p>}
            {!!task.steps.length && (renderSteps ? renderSteps(task, now) : <details className="border-t border-rule pt-2">
              <summary className="cursor-pointer text-xs text-ink2">{p.steps(task.steps.length)}</summary>
              <ol className="mt-2 space-y-1 text-xs">{task.steps.map((step) => <li key={step.number} className="flex flex-wrap gap-2">
                <span>{p.step(step.number)}</span><span className="break-all text-ink2">{step.actions.map((action) => actionLabel?.(action) ?? action).join(" · ")}</span>
              </li>)}</ol>
            </details>)}
          </div>
        </article>)}
      </div>
    </div>
    <div className="shrink-0 border-t border-rule bg-paper px-4 py-3 sm:px-6">
      <div className="mx-auto max-w-[960px] space-y-2">
        {unread && unreadLabel && <button type="button" className="border border-rule bg-surface px-2 py-1 text-xs hover:bg-hover"
          onClick={() => {
            following.current = true;
            setUnread(false);
            viewport.current?.scrollTo({ top: viewport.current.scrollHeight });
          }}>{unreadLabel}</button>}
        {error && <p role="alert" className="text-xs text-err">{errorText(error, t)}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink2">
          <span>{blocked ?? (serial && p.target(serial))}</span>
          <button type="button" onClick={() => useUiStore.getState().openSettings(section)} className="underline">{p.settings}</button>
        </div>
        <div className="flex items-end gap-3 border border-rule bg-surface p-3 focus-within:border-ink3">
          <textarea value={draft} aria-label={p.placeholder} placeholder={p.placeholder} maxLength={8000}
            className="min-h-16 flex-1 resize-none bg-transparent text-sm outline-none"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                event.preventDefault(); submit();
              }
            }} />
          <button type="button" disabled={pending || current?.status === "stopping" || (!running && (!!blocked || !draft.trim()))}
            onClick={running ? () => void stop() : submit}
            className="flex h-9 shrink-0 items-center gap-1 border border-ink bg-ink px-3 text-xs text-onink disabled:opacity-40">
            {running ? <Square className="h-4 w-4" /> : <ArrowUp className="h-4 w-4" />}{running ? p.stop : p.send}
          </button>
        </div>
        <p className="text-[11px] leading-relaxed text-ink2">{p.shortcut} · {p.privacy}</p>
      </div>
    </div>
  </div>;
}
