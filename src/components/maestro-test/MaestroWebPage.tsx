import { useEffect, useState } from "react";
import { useT, errorText } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import {
  maestro,
  terminalRun,
  type Workbook,
  type WebPlan,
  type RunSession,
  type RunEvent,
  type CaseDetail,
  type Run,
} from "@/lib/maestroTest";
import { useLocaleStore } from "@/store/locale";
import { useMaestroLabels, maestroStateLabel } from "./labels";
import { maestroButton, maestroInput, maestroPrimary } from "./MaestroSettings";
import { MaestroProgress } from "./MaestroProgress";
import { MaestroEvidence } from "./MaestroEvidence";
import { describeCommand } from "./progress";
import { MaestroCaseAssistance } from "./MaestroCaseAssistance";
import { MaestroWebAuthoring } from "./MaestroWebAuthoring";

export function MaestroWebPage({
  session,
  events,
  now,
  onSession,
  onAuthoringBusy,
}: {
  session: RunSession | null;
  events: RunEvent[];
  now: number;
  onSession: (session: RunSession) => void;
  onAuthoringBusy: (value:boolean) => void;
}) {
  const p = useMaestroLabels(),
    t = useT();
  const chinese = useLocaleStore((state) => state.locale) === "zh-CN";
  const [workbook, setWorkbook] = useState<Workbook | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [url, setUrl] = useState("");
  const [browser, setBrowser] = useState("msedge");
  const [headless, setHeadless] = useState(false);
  const [minutes, setMinutes] = useState(10);
  const [plan, setPlan] = useState<WebPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  const [caseId, setCaseId] = useState("");
  const [detail, setDetail] = useState<{
    runId: string;
    caseId: string;
    value: CaseDetail;
  } | null>(null);
  const [history, setHistory] = useState<Run[] | null>(null);
  const run = session?.run?.engine === "playwright" ? session.run : null;
  const locked = !!session && !session.released;
  const terminal = !!run && terminalRun(run.state);
  const revision = events.reduce(
    (latest, event) =>
      event.entity_id === caseId &&
      (event.type === "execution.case_finished" ||
        event.type === "execution.case_updated")
        ? Math.max(latest, event.sequence)
        : latest,
    0,
  );
  useEffect(() => {
    setCaseId(run?.selected_case_ids[0] ?? "");
    setDetail(null);
  }, [run?.run_id]);
  useEffect(() => {
    if (!run || !caseId) return;
    const controller = new AbortController();
    void maestro
      .case(run.run_id, caseId)
      .then((value) => {
        if (!controller.signal.aborted)
          setDetail({ runId: run.run_id, caseId, value });
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(toAppError(failure));
      });
    return () => controller.abort();
  }, [run?.run_id, caseId, run?.case_states?.[caseId], revision, terminal]);
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setBusy(false);
    }
  }
  async function importCases() {
    const value = await maestro.upload();
    if (!value) return;
    const validation = await maestro.validation(value.workbook_id);
    if (!validation.valid)
      throw new Error(validation.issues.map((item) => item.message).join("\n"));
    setWorkbook(value);
    setSelected(value.desktop?.cases.map((item) => item.case_id) ?? []);
    setPlan(null);
  }
  async function generate() {
    if (!workbook) return;
    setPlan(
      await maestro.webGenerate({
        workbook_id: workbook.workbook_id,
        base_url: url,
        browser,
        headless,
        timeout_seconds: minutes * 60,
        case_ids: selected,
      }),
    );
  }
  async function start() {
    if (!plan) return;
    try {
      const value = await maestro.webStart(plan.plan_id);
      onSession({ run: value, released: false });
    } catch (failure) {
      const snapshot = await maestro.snapshot();
      if (snapshot) onSession(snapshot);
      throw failure;
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink2">{p.webHint}</p>
      {error && (
        <p
          role="alert"
          className="whitespace-pre-wrap border border-rule p-3 text-sm text-err"
        >
          {errorText(error, t)} {error.detail}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={maestroButton}
          disabled={busy || locked}
          onClick={() => void perform(importCases)}
        >
          {p.chooseExcel}
        </button>
        <button
          type="button"
          className={maestroButton}
          disabled={busy || locked}
          onClick={() =>
            void perform(async () =>
              setHistory(
                (await maestro.history()).filter(
                  (item) => item.engine === "playwright",
                ),
              ),
            )
          }
        >
          {p.history}
        </button>
      </div>
      {workbook && (
        <section className="space-y-3 border border-rule p-3 text-sm">
          <strong>{workbook.source_filename}</strong>
          <p>{p.webExamples}</p>
          <details>
            <summary className="cursor-pointer">{p.executionOptions}</summary>
            <p className="mt-2 text-ink2">{p.webAdvanced}</p>
          </details>
          <MaestroCaseAssistance
            workbook={workbook}
            disabled={busy || locked}
            onBusy={setBusy}
            onApplied={async (value) => {
              setWorkbook(value);
              setSelected(
                value.desktop?.cases.map((item) => item.case_id) ?? [],
              );
              setPlan(null);
            }}
          />
          <div className="flex flex-wrap gap-3">
            {workbook.desktop?.cases.map((item) => (
              <label key={item.case_id} className="flex gap-2">
                <input
                  type="checkbox"
                  checked={selected.includes(item.case_id)}
                  disabled={busy || locked}
                  onChange={(event) => {
                    setSelected((previous) =>
                      event.target.checked
                        ? [...previous, item.case_id]
                        : previous.filter((id) => id !== item.case_id),
                    );
                    setPlan(null);
                  }}
                />
                {item.title}
              </label>
            ))}
          </div>
        </section>
      )}
      <section className="grid gap-3 border border-rule p-3 text-sm sm:grid-cols-2">
        <label>
          {p.webUrl}
          <input
            type="url"
            className={maestroInput}
            value={url}
            disabled={busy || locked}
            onChange={(event) => {
              setUrl(event.target.value);
              setPlan(null);
            }}
          />
        </label>
        <label>
          {p.webBrowser}
          <select
            className={maestroInput}
            value={browser}
            disabled={busy || locked}
            onChange={(event) => {
              setBrowser(event.target.value);
              setPlan(null);
            }}
          >
            <option value="msedge">Microsoft Edge</option>
            <option value="chrome">Google Chrome</option>
            <option value="chromium">Chromium</option>
          </select>
        </label>
        <label>
          {p.webTimeout}
          <input
            type="number"
            min={1}
            max={120}
            className={maestroInput}
            value={minutes}
            disabled={busy || locked}
            onChange={(event) => {
              setMinutes(Number(event.target.value));
              setPlan(null);
            }}
          />
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={headless}
            disabled={busy || locked}
            onChange={(event) => {
              setHeadless(event.target.checked);
              setPlan(null);
            }}
          />
          {p.webHeadless}
        </label>
        <button
          type="button"
          className={maestroPrimary}
          disabled={
            busy || locked || !workbook || !selected.length || !url.trim()
          }
          onClick={() => void perform(generate)}
        >
          {busy ? p.busy : p.webGenerate}
        </button>
      </section>
      {workbook && <MaestroWebAuthoring key={workbook.workbook_id} workbook={workbook} url={url} browser={browser} disabled={busy || locked}
        onBusy={value=>{setBusy(value);onAuthoringBusy(value);}} onApplied={value=>{setWorkbook(value);setSelected(value.desktop?.cases.map(item=>item.case_id)??[]);setPlan(null);}}/>}
      {plan && (
        <section className="space-y-3 border border-rule p-3 text-sm">
          <h2 className="font-semibold">{p.script}</h2>
          {plan.cases.map((test) => (
            <details key={test.case_id} open>
              <summary className="cursor-pointer">{test.title}</summary>
              {[...test.setup, test.body, ...test.teardown].map((flow) => (
                <div key={flow.flow_id} className="space-y-1 py-2">
                  <strong>
                    {flow.phase === "setup"
                      ? p.preparing
                      : flow.phase === "teardown"
                        ? p.cleaning
                        : p.runningCase}{" "}
                    · {flow.title}
                    {flow.phase !== "case" &&
                      ` · ${p.webScopes[flow.scope ?? "function"]}`}
                  </strong>
                  {flow.commands.map((command, index) => (
                    <p key={index}>
                      {p.webSource(
                        command.source_field,
                        command.source_ordinal,
                      )}{" "}
                      ·{" "}
                      {describeCommand(
                        command.action === "fill"
                          ? "Input text"
                          : `${command.action} ${command.target || command.value}`,
                        p,
                      )}
                    </p>
                  ))}
                </div>
              ))}
            </details>
          ))}
          <details>
            <summary>{p.technical}</summary>
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all">
              {JSON.stringify(plan, null, 2)}
            </pre>
          </details>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={maestroButton}
              disabled={busy || locked || plan.approved}
              onClick={() =>
                void perform(async () =>
                  setPlan(await maestro.webApprove(plan.plan_id)),
                )
              }
            >
              {plan.approved ? p.approved : p.webApprove}
            </button>
            <button
              type="button"
              className={maestroPrimary}
              disabled={busy || locked || !plan.approved}
              onClick={() => void perform(start)}
            >
              {p.webStart}
            </button>
          </div>
        </section>
      )}
      {run && (
        <section className="space-y-3 border border-rule p-3 text-sm">
          <div className="flex flex-wrap justify-between gap-2">
            <h2 className="font-semibold">
              {maestroStateLabel(run.state, chinese)}
            </h2>
            {locked && (
              <button
                type="button"
                className={maestroButton}
                disabled={busy || run.cancel_requested}
                onClick={() => void perform(() => maestro.cancel())}
              >
                {p.stop}
              </button>
            )}
          </div>
          <p className="break-all">{run.app_id}</p>
          {session?.disconnected && <p>{p.reconnect}</p>}
          {run.terminal_reason && <p>{run.terminal_reason}</p>}
          <MaestroProgress
            run={run}
            events={events}
            now={now}
            disconnected={!!session?.disconnected}
          />
          <div className="flex flex-wrap gap-2">
            {run.selected_case_ids.map((id) => (
              <button
                type="button"
                className={maestroButton}
                key={id}
                aria-pressed={caseId === id}
                onClick={() => setCaseId(id)}
              >
                {plan?.cases.find((item) => item.case_id === id)?.title ?? id} ·{" "}
                {maestroStateLabel(run.case_states[id] ?? "PENDING", chinese)}
              </button>
            ))}
          </div>
          {detail?.runId === run.run_id && detail.caseId === caseId && (
            <MaestroEvidence runId={run.run_id} detail={detail.value} />
          )}
          {terminal && (
            <div className="flex flex-wrap gap-2">
              {run.result_workbook_available && (
                <button
                  type="button"
                  className={maestroButton}
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await maestro.download(run.run_id, "web-results.xlsx");
                    })
                  }
                >
                  {p.download}
                </button>
              )}
              {run.browser_trace_artifact_id && (
                <button
                  type="button"
                  className={maestroButton}
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await maestro.download(
                        run.run_id,
                        "browser-trace.zip",
                        run.browser_trace_artifact_id ?? undefined,
                      );
                    })
                  }
                >
                  {p.webTrace}
                </button>
              )}
              {run.html_report_artifact_id && (
                <button
                  type="button"
                  className={maestroButton}
                  disabled={busy}
                  onClick={() =>
                    void perform(() => maestro.openReport(run.run_id))
                  }
                >
                  {p.report}
                </button>
              )}
              <p>
                {p.export} ·{" "}
                {run.export_status === "failed"
                  ? p.exportFailed
                  : run.export_status === "completed"
                    ? p.exportDone
                    : p.exportPending}
              </p>
            </div>
          )}
        </section>
      )}
      {history && (
        <section className="space-y-3 border border-rule p-3 text-sm">
          <h2 className="font-semibold">{p.history}</h2>
          {!history.length && <p>{p.noHistory}</p>}
          {history.map((item) => (
            <div
              key={item.run_id}
              className="flex flex-wrap items-center gap-2"
            >
              <span>
                {new Date(item.created_at).toLocaleString()} · {item.app_id} ·{" "}
                {maestroStateLabel(item.state, chinese)}
              </span>
              <button
                type="button"
                disabled={busy || locked}
                className={maestroButton}
                onClick={() => onSession({ run: item, released: true })}
              >
                {p.results}
              </button>
              <button
                type="button"
                disabled={busy || locked}
                className={maestroButton}
                onClick={() =>
                  void perform(async () => {
                    const value = await maestro.webPlan(item.generation_id);
                    const source = await maestro.workbook(value.workbook_id);
                    setWorkbook(source);
                    setSelected(value.case_ids);
                    setPlan(value);
                    setUrl(value.base_url);
                    setBrowser(value.browser);
                    setHeadless(value.headless);
                    setMinutes(value.timeout_seconds / 60);
                  })
                }
              >
                {p.reuse}
              </button>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
