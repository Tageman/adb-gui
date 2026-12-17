import { useEffect, useRef, useState } from "react";
import { maestro, type Workbook, type WebDiscovery } from "@/lib/maestroTest";
import { isTauriRuntime } from "@/lib/tauri";
import { errorText, useT } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { useMaestroLabels } from "./labels";
import { maestroButton, maestroInput, maestroPrimary } from "./MaestroSettings";

export function MaestroWebAuthoring({
  workbook,
  url,
  browser,
  disabled,
  onBusy,
  onApplied,
}: {
  workbook: Workbook;
  url: string;
  browser: string;
  disabled: boolean;
  onBusy: (value: boolean) => void;
  onApplied: (value: Workbook) => void;
}) {
  const p = useMaestroLabels(),
    t = useT();
  const [goal, setGoal] = useState("");
  const [expected, setExpected] = useState("");
  const [job, setJob] = useState<WebDiscovery | null>(null);
  const [title, setTitle] = useState("");
  const [steps, setSteps] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  const callbacks = useRef({ onBusy });
  callbacks.current = { onBusy };
  const running = job?.state === "running" || job?.state === "stopping";
  const reviewing = job?.state === "ready";
  useEffect(() => {
    if (!job || !running || !isTauriRuntime()) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    callbacks.current.onBusy(true);
    async function poll() {
      try {
        const next = await maestro.webDiscovery(job!.id);
        if (!active) return;
        setJob(next);
        if (next.draft) {
          setTitle(next.draft.title);
          setSteps(next.draft.steps.join("\n"));
        }
        if (!["running", "stopping"].includes(next.state)) {
          callbacks.current.onBusy(false);
          return;
        }
        timer = setTimeout(() => void poll(), 1000);
      } catch (failure) {
        if (active) {
          setError(toAppError(failure));
          callbacks.current.onBusy(false);
        }
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [job?.id, running]);
  async function perform(action: () => Promise<void>) {
    setSubmitting(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <details className="border border-rule bg-surface2 p-3 text-sm">
      <summary className="cursor-pointer font-medium">{p.webAuthoring}</summary>
      <div className="mt-3 space-y-3">
        <p className="text-ink2">{p.webAuthoringHint}</p>
        <label className="block">
          {p.webGoal}
          <textarea
            className={`${maestroInput} min-h-20`}
            value={goal}
            disabled={disabled || submitting || running || reviewing}
            onChange={(event) => setGoal(event.target.value)}
          />
        </label>
        <label className="block">
          {p.expected}
          <textarea
            className={`${maestroInput} min-h-20`}
            value={expected}
            disabled={disabled || submitting || running || reviewing}
            onChange={(event) => setExpected(event.target.value)}
          />
        </label>
        {!running && !reviewing && (
          <button
            type="button"
            className={maestroPrimary}
            disabled={
              disabled ||
              submitting ||
              !url.trim() ||
              !goal.trim() ||
              !expected.trim()
            }
            onClick={() =>
              void perform(async () =>
                setJob(
                  await maestro.webDiscover({
                    workbook_id: workbook.workbook_id,
                    url,
                    browser,
                    goal,
                    expected,
                    max_pages: 3,
                  }),
                ),
              )
            }
          >
            {p.webExplore}
          </button>
        )}
        {running && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <p>
              {job?.phase === "model" ? p.webDrafting : p.webExploring} ·{" "}
              {p.webVisited(job?.pages.length ?? 0)}
            </p>
            <button
              type="button"
              className={maestroButton}
              disabled={submitting || job?.state === "stopping"}
              onClick={() =>
                void perform(async () =>
                  setJob(await maestro.webDiscoveryCancel(job!.id)),
                )
              }
            >
              {job?.state === "stopping" ? p.stopping : p.stop}
            </button>
          </div>
        )}
        {job?.pages.map((page) => (
          <p key={page.url} className="break-all text-xs text-ink2">
            {page.title} · {page.url}
          </p>
        ))}
        {job?.state === "cancelled" && (
          <p role="status">{p.webDiscoveryStopped}</p>
        )}
        {job?.error && (
          <p role="alert" className="text-err">
            {job.error}
          </p>
        )}
        {job?.state === "ready" && (
          <div className="space-y-3 border-t border-rule pt-3">
            <p>{p.webDraftReview}</p>
            <label className="block">
              {p.editorFields.title}
              <input
                className={maestroInput}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="block">
              {p.editorFields.steps}
              <textarea
                className={`${maestroInput} min-h-40`}
                value={steps}
                onChange={(event) => setSteps(event.target.value)}
              />
            </label>
            <p className="whitespace-pre-wrap">
              {p.expected} · {expected}
            </p>
            <p className="text-xs text-ink2">
              {job.duration_seconds}s ·{" "}
              {p.webModelUsage(job.model_calls, job.reported_tokens)}
            </p>
            <button
              type="button"
              className={maestroPrimary}
              disabled={
                disabled || submitting || !title.trim() || !steps.trim()
              }
              onClick={() =>
                void perform(async () =>
                  onApplied(
                    await maestro.webDiscoveryApply(job.id, {
                      title,
                      steps: steps
                        .split("\n")
                        .map((line) => line.replace(/^\d+[.、)]\s*/, "").trim())
                        .filter(Boolean),
                    }),
                  ),
                )
              }
            >
              {p.webApplyDraft}
            </button>
            <button
              type="button"
              className={maestroButton}
              disabled={disabled || submitting}
              onClick={() => {
                setJob(null);
                setTitle("");
                setSteps("");
                setError(null);
              }}
            >
              {p.webRestartDraft}
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-err">
            {errorText(error, t)} {error.detail}
          </p>
        )}
      </div>
    </details>
  );
}
