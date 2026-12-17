import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  maestro,
  type Workbook,
  type ExecutionTarget,
} from "@/lib/maestroTest";
import { MaestroElementPicker } from "./MaestroElementPicker";
import { errorText, useT } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { useMaestroLabels } from "./labels";
import { maestroButton, maestroPrimary } from "./MaestroSettings";

type Row = Awaited<ReturnType<typeof maestro.editor>>["rows"][number];

export function MaestroWorkbookEditor({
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
  const dialog = useRef<HTMLDialogElement>(null);
  const detailPanel = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [draft, setDraft] = useState<Row[]>([]);
  const [sheet, setSheet] = useState<Row["sheet"]>("Cases");
  const [selected, setSelected] = useState("");
  const [search, setSearch] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  useEffect(() => {
    if (rows) dialog.current?.showModal();
  }, [rows]);
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    onBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  const changes = draft.flatMap((row, index) =>
    Object.entries(row.fields)
      .filter(([key, value]) => value !== rows?.[index].fields[key])
      .map(([field, after]) => ({
        sheet: row.sheet,
        row: row.row,
        field,
        before: rows?.[index].fields[field] ?? "",
        after,
      })),
  );
  const visible = draft.filter(
    (row) =>
      row.sheet === sheet &&
      `${row.id} ${row.fields.title}`
        .toLocaleLowerCase()
        .includes(search.toLocaleLowerCase()),
  );
  const current = visible.find((row) => row.id === selected) ?? visible[0];
  useEffect(() => {
    if (detailPanel.current) detailPanel.current.scrollTop = 0;
  }, [current?.id]);
  async function addCase(action: "create" | "copy", row?: number) {
    const value = await maestro.editorAction(workbook.workbook_id, action, row);
    await onApplied(value);
    const next = await maestro.editor(value.workbook_id);
    setSelected(
      next.rows.find(
        (item) =>
          item.sheet === "Cases" &&
          !draft.some((previous) => previous.id === item.id),
      )?.id ?? "",
    );
    setSheet("Cases");
    setSearch("");
    setRows(next.rows);
    setDraft(next.rows);
  }
  function edit(field: string, value: string) {
    setDiscarding(false);
    setDraft(
      draft.map((row) =>
        row === current
          ? { ...row, fields: { ...row.fields, [field]: value } }
          : row,
      ),
    );
  }
  function close() {
    if (busy) return;
    if (changes.length) {
      setDiscarding(true);
      return;
    }
    setRows(null);
    setDraft([]);
    setError(null);
  }
  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        className={maestroButton}
        disabled={disabled || busy}
        onClick={() =>
          void perform(async () => {
            const value = await maestro.editor(workbook.workbook_id);
            setDraft(value.rows);
            setSheet("Cases");
            setSelected("");
            setSearch("");
            setDiscarding(false);
            setRows(value.rows);
          })
        }
      >
        {p.editorOpen}
      </button>
      <button
        type="button"
        className={maestroButton}
        disabled={disabled || busy || !!changes.length}
        onClick={() =>
          void perform(() => maestro.exportWorkbook(workbook.workbook_id))
        }
      >
        {p.editorExport}
      </button>
      {error && !rows && (
        <p role="alert" className="text-err">
          {errorText(error, t)} {error.detail}
        </p>
      )}
      {rows && (
        <dialog
          ref={dialog}
          aria-label={p.editorOpen}
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
          className="m-auto h-[min(90dvh,850px)] w-[min(96vw,1100px)] max-w-none overflow-hidden border border-rule bg-background p-0 text-ink shadow-xl backdrop:bg-black/40"
        >
          <div className="flex h-full min-h-0 flex-col">
            <header className="flex items-center justify-between gap-3 border-b border-rule bg-surface px-4 py-3">
              <div>
                <h2 className="font-semibold">{p.editorOpen}</h2>
                <p className="text-xs text-ink2">{workbook.source_filename}</p>
              </div>
              <button
                type="button"
                className={maestroButton}
                aria-label={p.close}
                disabled={busy}
                onClick={close}
              >
                <X size={16} />
              </button>
            </header>
            <div className="flex min-h-0 flex-1 flex-col overflow-auto md:flex-row md:overflow-hidden">
              <aside className="flex shrink-0 flex-col border-b border-rule bg-surface2 md:w-64 md:border-b-0 md:border-r">
                <div className="flex gap-1 p-3">
                  {(["Cases", "Fixtures"] as const).map((value) => (
                    <button
                      type="button"
                      key={value}
                      className={`${maestroButton} flex-1 aria-pressed:bg-hover aria-pressed:font-semibold`}
                      aria-pressed={sheet === value}
                      onClick={() => {
                        setSheet(value);
                        setSelected("");
                        setSearch("");
                      }}
                    >
                      {value === "Cases" ? p.cases : p.fixtures}
                    </button>
                  ))}
                </div>
                <input
                  type="search"
                  aria-label={p.editorSearch}
                  placeholder={p.editorSearch}
                  className="mx-3 mb-3 border border-rule bg-background p-2 text-sm"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                <div
                  className="max-h-40 overflow-auto md:max-h-none md:flex-1"
                  aria-label={p.editorItems}
                >
                  {visible.map((row) => (
                    <button
                      type="button"
                      key={row.id}
                      aria-pressed={current === row}
                      onClick={() => setSelected(row.id)}
                      className="block w-full border-b border-rule2 px-4 py-3 text-left text-sm hover:bg-hover aria-pressed:bg-hover"
                    >
                      <span className="block font-medium">
                        {row.fields.title || row.id}
                      </span>
                      <span className="text-xs text-ink2">{row.id}</span>
                    </button>
                  ))}
                  {!visible.length && (
                    <p className="p-4 text-sm text-ink2">{p.editorEmpty}</p>
                  )}
                </div>
                <button
                  type="button"
                  className={`${maestroButton} m-3`}
                  disabled={disabled || busy || !!changes.length}
                  onClick={() => void perform(() => addCase("create"))}
                >
                  {p.editorCreate}
                </button>
              </aside>
              <div
                ref={detailPanel}
                className="min-w-0 flex-1 space-y-4 p-4 text-sm md:overflow-auto"
              >
                {current && (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-semibold">
                        {current.fields.title || current.id}
                      </h3>
                      <button
                        type="button"
                        className={maestroButton}
                        disabled={disabled || busy || !!changes.length}
                        onClick={() =>
                          void perform(async () => {
                            if (current.sheet === "Cases") {
                              await addCase("copy", current.row);
                              return;
                            }
                            await onApplied(
                              await maestro.editorAction(
                                workbook.workbook_id,
                                "fixture_trial",
                                current.row,
                              ),
                            );
                            setRows(null);
                            setDraft([]);
                          })
                        }
                      >
                        {current.sheet === "Cases"
                          ? p.editorCopy
                          : p.editorTrial}
                      </button>
                    </div>
                    {Object.entries(current.fields)
                      .filter(([key]) => !key.endsWith("fixture_ids"))
                      .map(([key, value]) => (
                        <label
                          key={`${current.id}-${key}`}
                          className="block space-y-1"
                        >
                          {key === "retry_safe" ? (
                            <span className="flex items-start gap-2">
                              <input
                                type="checkbox"
                                checked={value === "true"}
                                disabled={disabled || busy}
                                onChange={(event) =>
                                  edit(key, String(event.target.checked))
                                }
                              />
                              {p.fixtureRetrySafe}
                            </span>
                          ) : (
                            <>
                              <span className="font-medium">
                                {
                                  p.editorFields[
                                    key as keyof typeof p.editorFields
                                  ]
                                }
                              </span>
                              {key === "title" ? (
                                <input
                                  className="w-full border border-rule bg-surface p-2"
                                  value={value}
                                  disabled={disabled || busy}
                                  onChange={(event) =>
                                    edit(key, event.target.value)
                                  }
                                />
                              ) : (
                                <textarea
                                  className="min-h-32 w-full border border-rule bg-surface p-2 leading-6"
                                  value={value}
                                  disabled={disabled || busy}
                                  onChange={(event) =>
                                    edit(key, event.target.value)
                                  }
                                />
                              )}
                            </>
                          )}
                        </label>
                      ))}
                    {current.sheet === "Cases" && (
                      <details className="border-t border-rule pt-3">
                        <summary className="cursor-pointer">
                          {p.fixtureOrder}
                        </summary>
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          {(
                            ["pre_fixture_ids", "post_fixture_ids"] as const
                          ).map((key) => (
                            <label key={key}>
                              {p.editorFields[key]}
                              <input
                                className="mt-1 w-full border border-rule bg-surface p-2"
                                value={current.fields[key]}
                                disabled={disabled || busy}
                                onChange={(event) =>
                                  edit(key, event.target.value)
                                }
                              />
                            </label>
                          ))}
                        </div>
                      </details>
                    )}
                    {current.sheet === "Fixtures" && (
                      <p className="text-ink2">{p.editorTrialHint}</p>
                    )}
                    {inspectionTarget && (
                      <details className="border-t border-rule pt-3">
                        <summary className="cursor-pointer">
                          {p.pickerCapture}
                        </summary>
                        <MaestroElementPicker
                          key={`${inspectionTarget.device_serial}-${inspectionTarget.app_id}`}
                          target={inspectionTarget}
                          disabled={disabled || busy}
                          onBusy={onBusy}
                          onStep={(step) =>
                            edit(
                              "steps",
                              `${current.fields.steps}\n${current.fields.steps.split("\n").filter(Boolean).length + 1}. ${step}`,
                            )
                          }
                        />
                      </details>
                    )}
                  </>
                )}
              </div>
            </div>
            <footer className="space-y-2 border-t border-rule bg-surface p-3 text-sm">
              {error && (
                <p role="alert" className="text-err">
                  {errorText(error, t)} {error.detail}
                </p>
              )}
              {discarding && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-2 text-warn"
                >
                  <span>{p.editorDiscardHint}</span>
                  <button
                    type="button"
                    className={maestroButton}
                    onClick={() => setDiscarding(false)}
                  >
                    {p.editorKeep}
                  </button>
                  <button
                    type="button"
                    className={maestroButton}
                    onClick={() => {
                      setRows(null);
                      setDraft([]);
                      setError(null);
                    }}
                  >
                    {p.editorDiscard}
                  </button>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="max-w-xl text-xs text-ink2">
                  {changes.length
                    ? p.editorUnsaved(changes.length)
                    : p.editorHint}
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className={maestroButton}
                    disabled={busy}
                    onClick={close}
                  >
                    {p.close}
                  </button>
                  <button
                    type="button"
                    className={maestroPrimary}
                    disabled={disabled || busy || !changes.length}
                    onClick={() =>
                      void perform(async () => {
                        await onApplied(
                          await maestro.editCells(
                            workbook.workbook_id,
                            changes,
                          ),
                        );
                        setRows(null);
                        setDraft([]);
                      })
                    }
                  >
                    {busy ? p.busy : p.editorSave}
                  </button>
                </div>
              </div>
            </footer>
          </div>
        </dialog>
      )}
    </div>
  );
}
