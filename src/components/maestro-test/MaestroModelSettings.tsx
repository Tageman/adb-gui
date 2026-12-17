import { useEffect, useState } from "react";
import { useT, errorText } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { maestro } from "@/lib/maestroTest";
import { isTauriRuntime } from "@/lib/tauri";
import { useMaestroLabels } from "./labels";
import {
  maestroButton,
  maestroInput,
  MAESTRO_CONNECTED,
} from "./MaestroSettings";

export function MaestroModelSettings() {
  const p = useMaestroLabels(),
    t = useT();
  const [config, setConfig] = useState({
    enabled: false,
    url: "",
    model: "",
    key: "",
  });
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState<"saved" | "connected" | null>(null);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const controller = new AbortController();
    void maestro
      .model("read")
      .then((value) => {
        if (controller.signal.aborted) return;
        setConfig({
          enabled: value.enabled,
          url: value.url,
          model: value.model,
          key: "",
        });
        setSaved(value.keySaved);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(toAppError(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, []);
  async function apply(action: "save" | "test") {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await maestro.model(action, config);
      setMessage(action === "save" ? "saved" : "connected");
      if (action === "save") {
        setSaved(result.keySaved);
        setConfig((previous) => ({ ...previous, key: "" }));
        window.dispatchEvent(new Event(MAESTRO_CONNECTED));
      }
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mt-4 space-y-3 border-t border-rule pt-4 text-sm">
      <h3 className="font-semibold">{p.modelSettings}</h3>
      <label className="flex gap-2">
        <input
          type="checkbox"
          checked={config.enabled}
          disabled={busy}
          onChange={(event) =>
            setConfig({ ...config, enabled: event.target.checked })
          }
        />
        {p.modelEnabled}
      </label>
      <label className="block space-y-1">
        {p.modelUrl}
        <input
          className={maestroInput}
          value={config.url}
          disabled={busy}
          onChange={(event) => {
            setConfig({ ...config, url: event.target.value, key: "" });
            setSaved(false);
          }}
        />
      </label>
      <label className="block space-y-1">
        {p.modelName}
        <input
          className={maestroInput}
          value={config.model}
          disabled={busy}
          onChange={(event) =>
            setConfig({ ...config, model: event.target.value })
          }
        />
      </label>
      <label className="block space-y-1">
        {p.modelKey}
        <input
          type="password"
          autoComplete="off"
          className={maestroInput}
          value={config.key}
          disabled={busy}
          placeholder={saved ? p.modelSaved : ""}
          onChange={(event) =>
            setConfig({ ...config, key: event.target.value })
          }
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || !isTauriRuntime()}
          className={maestroButton}
          onClick={() => void apply("test")}
        >
          {p.modelTest}
        </button>
        <button
          type="button"
          disabled={busy || !isTauriRuntime()}
          className={maestroButton}
          onClick={() => void apply("save")}
        >
          {p.modelSave}
        </button>
      </div>
      {message && (
        <p role="status">
          {message === "saved" ? p.modelSuccess : p.modelConnected}
        </p>
      )}
      {error && (
        <p role="alert" className="text-err">
          {errorText(error, t)} {error.detail}
        </p>
      )}
    </section>
  );
}
