import { useEffect, useState } from "react";
import { maestro, type Run } from "@/lib/maestroTest";
import { errorText, useT } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { useLocaleStore } from "@/store/locale";
import { maestroStateLabel, useMaestroLabels } from "./labels";
import { maestroButton, maestroInput, maestroPrimary } from "./MaestroSettings";

export function MaestroVisualTrial({
  run,
  disabled,
  onStart,
}: {
  run: Run;
  disabled: boolean;
  onStart: (trial: {
    baseline_run_id: string;
    initial_state_confirmed: true;
    max_steps: number;
    timeout_seconds: number;
  }) => void;
}) {
  const p = useMaestroLabels(),
    t = useT();
  const chinese = useLocaleStore((state) => state.locale) === "zh-CN";
  const [confirmed, setConfirmed] = useState(false);
  const [steps, setSteps] = useState(50);
  const [minutes, setMinutes] = useState(10);
  const [comparison, setComparison] = useState<Awaited<
    ReturnType<typeof maestro.visualComparison>
  > | null>(null);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setConfirmed(false);
    setComparison(null);
    setError(null);
  }, [run.run_id]);
  async function load() {
    setLoading(true);
    setError(null);
    try {
      setComparison(await maestro.visualComparison(run.run_id));
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setLoading(false);
    }
  }
  if (run.engine === "playwright") return null;
  return (
    <details className="space-y-3 border border-rule bg-surface2 p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        {run.engine === "vision" ? p.visualComparison : p.visualTrial}
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-ink2">{p.visualHint}</p>
        {run.engine !== "vision" && (
          <>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={confirmed}
                disabled={disabled}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              {p.visualReset}
            </label>
            <div className="grid max-w-lg gap-3 sm:grid-cols-2">
              <label>
                {p.visualSteps}
                <input
                  className={maestroInput}
                  type="number"
                  min={1}
                  max={500}
                  value={steps}
                  disabled={disabled}
                  onChange={(event) => setSteps(Number(event.target.value))}
                />
              </label>
              <label>
                {p.webTimeout}
                <input
                  className={maestroInput}
                  type="number"
                  min={1}
                  max={60}
                  value={minutes}
                  disabled={disabled}
                  onChange={(event) => setMinutes(Number(event.target.value))}
                />
              </label>
            </div>
            <button
              type="button"
              className={maestroPrimary}
              disabled={
                disabled ||
                !confirmed ||
                !Number.isInteger(steps) ||
                steps < 1 ||
                steps > 500 ||
                !Number.isInteger(minutes) ||
                minutes < 1 ||
                minutes > 60
              }
              onClick={() =>
                onStart({
                  baseline_run_id: run.run_id,
                  initial_state_confirmed: true,
                  max_steps: steps,
                  timeout_seconds: minutes * 60,
                })
              }
            >
              {p.visualStart}
            </button>
          </>
        )}
        {run.engine === "vision" && (
          <>
            <p>
              {p.visualBaseline} · {run.visual_trial?.baseline_run_id}
            </p>
            <button
              type="button"
              className={maestroButton}
              disabled={loading}
              onClick={() => void load()}
            >
              {p.visualLoad}
            </button>
            {comparison && (
              <>
                {comparison.metrics && (
                  <p>
                    {p.webModelUsage(
                      comparison.metrics.model_calls,
                      comparison.metrics.token_usage_complete
                        ? comparison.metrics.reported_tokens
                        : null,
                    )}{" "}
                    · {comparison.metrics.model_seconds.toFixed(1)}s
                  </p>
                )}
                <div className="overflow-auto">
                  <table className="w-full text-left">
                    <thead>
                      <tr>
                        <th>{p.cases}</th>
                        <th>{p.visualBaseline}</th>
                        <th>{p.visualTag}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparison.cases.map((item) => (
                        <tr key={item.case_id} className="border-t border-rule">
                          <td className="p-2">{item.case_id}</td>
                          <td>
                            {maestroStateLabel(item.baseline_state, chinese)} ·{" "}
                            {item.baseline_seconds?.toFixed(1) ?? "—"}s
                          </td>
                          <td>
                            {maestroStateLabel(item.trial_state, chinese)} ·{" "}
                            {item.trial_seconds?.toFixed(1) ?? "—"}s
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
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
