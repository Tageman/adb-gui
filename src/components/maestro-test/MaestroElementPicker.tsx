import { useState } from "react";
import {
  maestro,
  type DeviceObservation,
  type ExecutionTarget,
} from "@/lib/maestroTest";
import { errorText, useT } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { useMaestroLabels } from "./labels";
import { maestroButton } from "./MaestroSettings";

export function MaestroElementPicker({
  target,
  onStep,
  onBusy,
  disabled,
}: {
  target: ExecutionTarget;
  onStep: (step: string) => void;
  onBusy: (busy: boolean) => void;
  disabled: boolean;
}) {
  const p = useMaestroLabels(),
    t = useT();
  const [observation, setObservation] = useState<DeviceObservation | null>(
    null,
  );
  const [selected, setSelected] = useState<
    DeviceObservation["elements"][number] | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  const [missed, setMissed] = useState(false);
  async function capture() {
    setBusy(true);
    onBusy(true);
    setError(null);
    setObservation(null);
    setSelected(null);
    setMissed(false);
    try {
      setObservation(await maestro.inspectDevice(target));
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  const idUnique =
    !!selected?.id &&
    observation?.elements.filter((item) => item.id === selected.id).length ===
      1;
  const text = selected?.text || selected?.description || "";
  const textUnique =
    !!text &&
    observation?.elements.filter(
      (item) => item.text === text || item.description === text,
    ).length === 1;
  const step = idUnique
    ? p.pickerIdStep(selected?.id ?? "")
    : textUnique
      ? p.pickerTextStep(text)
      : "";
  return (
    <section className="space-y-2 border-t border-rule pt-3">
      <button
        type="button"
        className={maestroButton}
        disabled={busy || disabled}
        onClick={() => void capture()}
      >
        {p.pickerCapture}
      </button>
      <p>{p.pickerHint}</p>
      {observation && (
        <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(180px,1fr)]">
          <div className="relative w-fit max-w-full">
            <img
              src={observation.image}
              alt={p.pickerImage}
              className="block max-h-[36rem] max-w-full cursor-crosshair"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                const x =
                  ((event.clientX - rect.left) * observation.width) /
                  rect.width;
                const y =
                  ((event.clientY - rect.top) * observation.height) /
                  rect.height;
                const element =
                  observation.elements
                    .filter(
                      (item) =>
                        (item.id || item.text || item.description) &&
                        item.bounds[0] <= x &&
                        x <= item.bounds[2] &&
                        item.bounds[1] <= y &&
                        y <= item.bounds[3],
                    )
                    .sort(
                      (a, b) =>
                        (a.bounds[2] - a.bounds[0]) *
                          (a.bounds[3] - a.bounds[1]) -
                        (b.bounds[2] - b.bounds[0]) *
                          (b.bounds[3] - b.bounds[1]),
                    )[0] ?? null;
                setSelected(element);
                setMissed(!element);
              }}
            />
            {selected && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute outline-2 outline-note -outline-offset-2"
                style={{
                  left: `${(selected.bounds[0] / observation.width) * 100}%`,
                  top: `${(selected.bounds[1] / observation.height) * 100}%`,
                  width: `${((selected.bounds[2] - selected.bounds[0]) / observation.width) * 100}%`,
                  height: `${((selected.bounds[3] - selected.bounds[1]) / observation.height) * 100}%`,
                }}
              />
            )}
          </div>
          <div
            className="max-h-80 overflow-auto border border-rule"
            aria-label={p.pickerElements}
          >
            {observation.elements
              .filter((item) => item.id || item.text || item.description)
              .map((item, index) => (
                <button
                  key={index}
                  type="button"
                  aria-pressed={selected === item}
                  className="block w-full break-all border-b border-rule2 p-2 text-left text-xs hover:bg-hover aria-pressed:bg-hover"
                  disabled={disabled || busy}
                  onClick={() => {
                    setSelected(item);
                    setMissed(false);
                  }}
                >
                  <span className="block font-medium">
                    {item.text || item.description || item.id}
                  </span>
                  {(item.text || item.description) && (
                    <span className="text-ink2">{item.id}</span>
                  )}
                </button>
              ))}
          </div>
        </div>
      )}
      {missed && <p role="status">{p.pickerNoElement}</p>}
      {selected && (
        <>
          <p className="break-all">
            {selected.id} · {selected.text || selected.description}
          </p>
          <p>{step || p.pickerAmbiguous}</p>
          <button
            type="button"
            className={maestroButton}
            disabled={!step || disabled}
            onClick={() => onStep(step)}
          >
            {p.pickerAppend}
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="text-err">
          {errorText(error, t)} {error.detail}
        </p>
      )}
    </section>
  );
}
