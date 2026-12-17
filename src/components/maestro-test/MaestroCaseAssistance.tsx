import { useEffect, useState } from "react";
import { useT, errorText } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import {
  maestro,
  type Workbook,
  type CaseSuggestion,
  type ExecutionTarget,
} from "@/lib/maestroTest";
import { useMaestroLabels } from "./labels";
import { maestroButton } from "./MaestroSettings";
import { MaestroWorkbookEditor } from "./MaestroWorkbookEditor";

export function MaestroCaseAssistance({
  workbook,
  disabled,
  onApplied,
  onBusy,
  inspectionTarget,
}: {
  workbook: Workbook;
  disabled: boolean;
  onApplied: (value: Workbook) => Promise<void>;
  onBusy: (value: boolean) => void;
  inspectionTarget?: ExecutionTarget;
}) {
  const p = useMaestroLabels(),
    t = useT();
  const [items, setItems] = useState<
    (CaseSuggestion & { after: string; selected: boolean })[] | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  useEffect(() => {
    setItems(null);
    setError(null);
  }, [workbook.workbook_id]);
  async function inspect() {
    setBusy(true);
    onBusy(true);
    setError(null);
    try {
      const value = await maestro.assistance(workbook.workbook_id);
      setItems(
        value.suggestions.map((item) => ({
          ...item,
          after: item.before,
          selected: false,
        })),
      );
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  async function apply() {
    if (!items) return;
    setBusy(true);
    onBusy(true);
    setError(null);
    try {
      const value = await maestro.revise(
        workbook.workbook_id,
        items
          .filter((item) => item.selected)
          .map(({ sheet, row, field, before, after }) => ({
            sheet,
            row,
            field,
            before,
            after,
          })),
      );
      await onApplied(value);
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  return (
    <section className="flex flex-wrap items-start gap-2 text-sm">
      <MaestroWorkbookEditor
        workbook={workbook}
        disabled={disabled || busy}
        onApplied={onApplied}
        onBusy={onBusy}
        inspectionTarget={inspectionTarget}
      />
      <button
        type="button"
        className={maestroButton}
        disabled={disabled || busy}
        onClick={() => void inspect()}
      >
        {p.assistance}
      </button>
      {items && (
        <div className="w-full space-y-3 border border-rule bg-surface2 p-3">
          <p className="text-ink2">{p.assistanceHint}</p>
          {!items.length && <p>{p.assistanceNone}</p>}
          {items.map((item, index) => (
            <div
              key={`${item.sheet}-${item.row}-${item.field}`}
              className="space-y-2 border-t border-rule pt-2"
            >
              <label className="flex gap-2">
                <input
                  type="checkbox"
                  checked={item.selected}
                  disabled={disabled || busy}
                  onChange={(event) =>
                    setItems(
                      items.map((value, i) =>
                        i === index
                          ? { ...value, selected: event.target.checked }
                          : value,
                      ),
                    )
                  }
                />
                {item.sheet} · {item.row} ·{" "}
                {item.field === "steps" ? p.operation : p.expected}
              </label>
              <p>
                {p.assistanceKinds[item.kind as keyof typeof p.assistanceKinds]}
              </p>
              <p className="whitespace-pre-wrap text-ink2">
                {p.original} · {item.before || "—"}
              </p>
              <label className="block">
                {p.revised}
                <textarea
                  className="mt-1 min-h-24 w-full border border-rule bg-background p-2"
                  value={item.after}
                  disabled={disabled || busy}
                  onChange={(event) =>
                    setItems(
                      items.map((value, i) =>
                        i === index
                          ? { ...value, after: event.target.value }
                          : value,
                      ),
                    )
                  }
                />
              </label>
            </div>
          ))}
          {!!items.length && (
            <button
              type="button"
              className={maestroButton}
              disabled={
                disabled ||
                busy ||
                !items.some((item) => item.selected) ||
                items.some(
                  (item) =>
                    item.selected &&
                    (!item.after.trim() || item.after === item.before),
                )
              }
              onClick={() => void apply()}
            >
              {p.assistanceApply}
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-err">
          {errorText(error, t)} {error.detail}
        </p>
      )}
    </section>
  );
}
