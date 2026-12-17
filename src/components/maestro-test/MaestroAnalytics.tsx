import { useEffect, useRef, useState } from "react";
import { maestro } from "@/lib/maestroTest";
import { errorText, useT } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { useMaestroLabels } from "./labels";
import { maestroButton } from "./MaestroSettings";

export function MaestroAnalytics({ disabled }: { disabled: boolean }) {
  const p = useMaestroLabels(),
    t = useT();
  const [value, setValue] = useState<Awaited<
    ReturnType<typeof maestro.analytics>
  > | null>(null);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (opened) dialog.current?.showModal();
  }, [opened]);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  async function load() {
    setOpened(true);
    setBusy(true);
    setError(null);
    try {
      setValue(await maestro.analytics());
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="text-sm">
      <button
        type="button"
        className={maestroButton}
        disabled={disabled || busy}
        onClick={() => void load()}
      >
        {p.analyticsOpen}
      </button>
      {opened && (
        <dialog
          ref={dialog}
          aria-label={p.analyticsOpen}
          onClose={() => setOpened(false)}
          className="m-auto max-h-[85dvh] w-[min(94vw,960px)] max-w-none overflow-auto border border-rule bg-background p-4 text-ink shadow-xl backdrop:bg-black/40"
        >
          <header className="mb-4 flex items-center justify-between gap-3">
            <h2 className="font-semibold">{p.analyticsOpen}</h2>
            <button
              type="button"
              className={maestroButton}
              onClick={() => setOpened(false)}
            >
              {p.close}
            </button>
          </header>
          {busy && <p role="status">{p.busy}</p>}
          {value && (
            <div className="space-y-3">
              <p>{p.analyticsSample(value.run_count, value.limit)}</p>
              <p>
                {p.analyticsDuration} ·{" "}
                {value.median_seconds?.toFixed(1) ?? "—"}s /{" "}
                {value.p95_seconds?.toFixed(1) ?? "—"}s
              </p>
              <p>
                {p.analyticsUsage(
                  value.model_calls,
                  value.model_call_samples,
                  value.reported_tokens,
                  value.token_samples,
                  value.generation_count,
                )}
              </p>
              <p>
                {p.analyticsRules} · {value.rule_hits} / {value.cache_hits}
              </p>
              <p>
                {p.preparing}: {value.phases.setup.toFixed(1)}s ·{" "}
                {p.runningCase}: {value.phases.case.toFixed(1)}s · {p.cleaning}:{" "}
                {value.phases.teardown.toFixed(1)}s
              </p>
              <div className="overflow-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr>
                      <th>{p.target}</th>
                      <th>{p.cases}</th>
                      <th>{p.analyticsExecutions}</th>
                      <th>{p.analyticsPassed}</th>
                      <th>{p.analyticsHealed}</th>
                      <th>{p.analyticsAverage}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {value.cases.map((item) => (
                      <tr
                        key={`${item.engine}-${item.app_id}-${item.case_id}`}
                        className="border-t border-rule"
                      >
                        <td className="break-all p-2">
                          {item.engine === "vision"
                            ? p.visualTag
                            : item.engine === "playwright"
                              ? "PC Web"
                              : "Maestro"}{" "}
                          · {item.app_id}
                        </td>
                        <td>{item.case_id}</td>
                        <td>{item.executions}</td>
                        <td>{item.passed}</td>
                        <td>{item.repaired_passed}</td>
                        <td>
                          {item.duration_samples
                            ? (
                                item.duration_seconds / item.duration_samples
                              ).toFixed(1) + "s"
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-ink2">{p.analyticsHint}</p>
            </div>
          )}
          {error && (
            <p role="alert" className="text-err">
              {errorText(error, t)} {error.detail}
            </p>
          )}
        </dialog>
      )}
    </section>
  );
}
