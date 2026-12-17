import { useEffect, useState, type FormEvent } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { errorText, useT } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { getDeviceBySerial } from "@/lib/device";
import { mobileRunConfig, mobileRunSave, mobileRunSetupDevice, type MobileRunConfig, type MobileRunSetupStatus } from "@/lib/mobileRunAgent";
import { isTauriRuntime } from "@/lib/tauri";
import { useDeviceStore } from "@/store/device";
import { useUiStore } from "@/store/ui";

export function MobileRunAgentSection() {
  const t = useT(), p = t.mobileRunAgent;
  const requested = useUiStore((state) => state.settingsSection);
  const [config, setConfig] = useState<MobileRunConfig | null>(null);
  const [savedUrl, setSavedUrl] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  const device = useDeviceStore((state) => getDeviceBySerial(state.devices, state.selectedDevice));
  const serial = device?.state === "device" ? device.serial : null;
  const [setupTarget, setSetupTarget] = useState<string | null>(null);
  const [setupResult, setSetupResult] = useState<{
    serial: string;
    status: MobileRunSetupStatus | AppErrorPayload;
  } | null>(null);

  useEffect(() => {
    if (requested !== "mobilerunagent" || !isTauriRuntime()) {
      setKey("");
      return;
    }
    let current = true;
    setError(null);
    setSaved(false);
    void mobileRunConfig().then((result) => {
      if (current) {
        setConfig(result);
        setSavedUrl(result.url);
      }
    }).catch((failure) => {
      if (current) setError(toAppError(failure));
    });
    return () => { current = false; };
  }, [requested]);

  function change(fields: Partial<MobileRunConfig>) {
    if (config) setConfig({ ...config, ...fields });
    setSaved(false);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!config || busy) return;
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      const { url, model, maxSteps, timeoutSeconds, vision, reasoning } = config;
      const result = await mobileRunSave({ url, model, maxSteps, timeoutSeconds, vision, reasoning, key: key.trim() || undefined });
      setConfig(result);
      setSavedUrl(result.url);
      setKey("");
      setSaved(true);
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setBusy(false);
    }
  }

  async function setup() {
    if (!serial || setupTarget) return;
    setSetupTarget(serial);
    setSetupResult(null);
    try {
      setSetupResult({ serial, status: await mobileRunSetupDevice(serial) });
    } catch (failure) {
      setSetupResult({ serial, status: toAppError(failure) });
    } finally {
      setSetupTarget(null);
    }
  }

  const input = "mt-1 h-9 w-full border border-rule bg-paper px-2 text-sm";
  return <form className="space-y-3 p-3" onSubmit={(event) => void save(event)}>
    <p className="text-xs text-ink2">{!isTauriRuntime() ? p.desktopOnly : config?.runtimeReady ? p.ready : p.prepare}</p>
    <p className="text-xs text-ink2">{p.portal}</p>
    {isTauriRuntime() && <div className="space-y-2 border border-rule p-3">
      <p className="break-all text-xs text-ink2">{setupTarget ? p.setupProgress(setupTarget) : serial ? p.setupTarget(serial) : p.setupNoDevice}</p>
      <button type="button" className="h-9 border border-rule px-3 text-xs hover:bg-hover disabled:opacity-40"
        disabled={!serial || !!setupTarget} onClick={() => void setup()}>{p.setupButton}</button>
      {setupResult && <p role={setupResult.status === "ready" ? "status" : "alert"} className="break-words text-xs text-ink2">
        {typeof setupResult.status === "string"
          ? p.setupStatuses[setupResult.status](setupResult.serial)
          : `${p.setupTarget(setupResult.serial)} · ${errorText(setupResult.status, t)}`}
      </p>}
    </div>}
    {isTauriRuntime() && <button type="button" className="text-xs underline"
      onClick={() => void openUrl("https://docs.mobilerun.ai/framework/guides/device-setup")
        .catch((failure) => setError(toAppError(failure)))}>{p.portalLink}</button>}
    {config && <fieldset disabled={busy} className="space-y-3 border-t border-rule pt-3">
      <p className="text-xs text-ink2">{p.modelHint}</p>
      <label className="block text-xs">{p.modelUrl}
        <input className={input} type="url" required maxLength={1024} placeholder="https://example.com/v1"
          value={config.url} onChange={(event) => change({ url: event.target.value })} />
      </label>
      <label className="block text-xs">{p.modelId}
        <input className={input} required maxLength={200} value={config.model}
          onChange={(event) => change({ model: event.target.value })} />
      </label>
      <label className="block text-xs">{p.modelKey}
        <input className={input} type="password" autoComplete="off" spellCheck={false} maxLength={1024}
          required={!config.keySaved} placeholder={config.keySaved && config.url.trim() === savedUrl ? p.keyRetained : undefined}
          value={key} onChange={(event) => { setKey(event.target.value); setSaved(false); }} />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs">{p.maxSteps}
          <input className={input} type="number" required min={1} max={500} value={config.maxSteps || ""}
            onChange={(event) => change({ maxSteps: Number(event.target.value) })} />
        </label>
        <label className="text-xs">{p.timeout}
          <input className={input} type="number" required min={1} max={120} value={config.timeoutSeconds / 60 || ""}
            onChange={(event) => change({ timeoutSeconds: Number(event.target.value) * 60 })} />
        </label>
      </div>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={config.vision} onChange={(event) => change({ vision: event.target.checked })} />
        {p.vision}
      </label>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={config.reasoning} aria-describedby="mobile-run-reasoning-hint"
          onChange={(event) => change({ reasoning: event.target.checked })} />
        {p.reasoning}
      </label>
      <p id="mobile-run-reasoning-hint" className="text-xs text-ink2">{p.reasoningHint}</p>
      <p className="text-xs text-ink2">{p.modelStorage}</p>
      <button type="submit" className="h-9 border border-rule px-3 text-xs hover:bg-hover disabled:opacity-40">{p.save}</button>
    </fieldset>}
    {saved && <p role="status" className="text-xs text-ink2">{p.saved}</p>}
    {error && <p role="alert" className="text-xs text-err">{errorText(error, t)}</p>}
  </form>;
}
