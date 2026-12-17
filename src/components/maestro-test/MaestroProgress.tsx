import type { Run, RunEvent } from "@/lib/maestroTest";
import { describeProgress } from "./progress";
import { maestroStateLabel, useMaestroLabels } from "./labels";
import { useLocaleStore } from "@/store/locale";

export function MaestroProgress({ run, events, now, disconnected }: {
  run: Run; events: RunEvent[]; now: number; disconnected: boolean;
}) {
  const p = useMaestroLabels();
  const chinese = useLocaleStore(state => state.locale) === "zh-CN";
  const progress = events.filter(event => event.type?.startsWith("execution."));
  const current = progress[progress.length - 1];
  const data = current?.data;
  const timestamp = current?.data?.occurred_at ?? current?.occurred_at;
  const age = timestamp ? Math.max(0, Math.floor((now - Date.parse(timestamp)) / 1000)) : null;
  const executing = run.state === "RUNNING" && !run.cancel_requested;
  const phase = data?.phase === "setup" ? p.preparing : data?.phase === "teardown" ? p.cleaning : p.runningCase;
  const completed = progress.filter(event => event.type === "execution.finished");
  const commandStatus = (status: string) => status === "COMPLETED" ? p.commandDone : status === "SKIPPED" ? p.commandSkipped : maestroStateLabel(status, chinese);
  return <div className="space-y-3 p-3 text-sm">
    <strong>{executing && current ? `${phase} · ${data?.entity_title || data?.case_title || p.runningCase}` : maestroStateLabel(run.state, chinese)}</strong>
    {executing && current && <>
      <p>{describeProgress(current, p)}{data?.command_status && ` · ${commandStatus(data.command_status)}`}</p>
      {data?.tab_name && <p className="text-ink2">{p.webTab} · {data.tab_name}{!!data.frame_path?.length && ` · ${p.webFramePath} · ${data.frame_path.join(" → ")}`}</p>}
      {age !== null && <p className="text-ink2">{data?.command_status === "RUNNING" ? p.stageAge(age) : p.progressAge(age)}</p>}
      {age !== null && age >= 30 && !disconnected && <p className="text-warn">{p.progressQuiet}</p>}
    </>}
    {executing && !current && <p>{p.flowRunning}</p>}
    {!!completed.length && <div className="space-y-2 border-t border-rule pt-2"><strong>{p.timings}</strong>
      {(["setup", "case", "teardown"] as const).map(phase => <p key={phase}>{phase === "setup" ? p.preparing : phase === "teardown" ? p.cleaning : p.runningCase} · {completed.filter(event => event.data?.phase === phase).reduce((sum, event) => sum + (event.data?.duration_seconds ?? 0), 0).toFixed(1)}s</p>)}
      <p className="text-xs text-ink2">{p.timingHint}</p>
    </div>}
    <details><summary className="cursor-pointer">{p.events}</summary><ol className="mt-2 max-h-72 space-y-2 overflow-auto">
      {progress.map(event => <li key={event.sequence} className="border-b border-rule pb-2">
        <span className="text-ink2">{event.data?.entity_title || event.data?.case_title}</span>
        <p>{describeProgress(event, p)}{event.data?.command_status && ` · ${commandStatus(event.data.command_status)}`}</p>
      </li>)}
    </ol></details>
    <details><summary className="cursor-pointer">{p.technical}</summary><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">{events.map(event => `${event.occurred_at ?? ""} ${event.message}`).join("\n")}</pre></details>
  </div>;
}
