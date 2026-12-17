import { useEffect, useState } from "react";
import { errorText, useT } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { maestro, type Capabilities } from "@/lib/maestroTest";
import { isTauriRuntime } from "@/lib/tauri";
import { useDeviceStore } from "@/store/device";
import { useMaestroLabels } from "./labels";
import { MaestroModelSettings } from "./MaestroModelSettings";
import { MaestroAccounts } from "./MaestroAccounts";

export const MAESTRO_CONNECTED = "maestro-config-saved";
export const maestroButton = "inline-flex min-h-9 items-center justify-center gap-2 border border-rule bg-surface px-3 py-1.5 text-sm hover:bg-hover disabled:opacity-45";
export const maestroPrimary = "inline-flex min-h-9 items-center justify-center gap-2 border border-ink bg-ink px-3 py-1.5 text-sm text-onink hover:opacity-85 disabled:opacity-45";
export const maestroInput = "min-h-9 w-full min-w-0 border border-rule bg-background px-3 py-1.5 text-sm";

export function MaestroSettings() {
  const p = useMaestroLabels();
  const t = useT();
  const [url, setUrl] = useState("http://127.0.0.1:8000");
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const native = isTauriRuntime();
  const serial = useDeviceStore(state =>
    state.devices.find(device => device.state === "device" && device.serial === state.selectedDevice)?.serial);

  useEffect(() => {
    let active = true;
    if (native) void maestro.config().then(value => { if (active) setUrl(value); })
      .catch(failure => { if (active) setError(toAppError(failure)); });
    return () => { active = false; };
  }, [native]);

  async function connect() {
    setError(null);
    setBusy(true);
    try {
      setCapabilities(await maestro.connect(url, true, serial));
      window.dispatchEvent(new Event(MAESTRO_CONNECTED));
    } catch (failure) {
      setCapabilities(null);
      setError(toAppError(failure));
    } finally {
      setBusy(false);
    }
  }

  return <div><form className="space-y-3" onSubmit={event => { event.preventDefault(); void connect(); }}>
    <p className="text-sm text-ink2">{native ? p.serviceHint : p.nativeOnly}</p>
    <label className="block space-y-1 text-sm">{p.address}
      <input className={maestroInput} type="url" required value={url} disabled={busy || !native}
        onChange={event => { setUrl(event.target.value); setCapabilities(null); }} />
    </label>
    <button type="submit" className={maestroButton} disabled={!native || busy}>{busy ? p.check : p.connect}</button>
    {error && <p role="alert" className="break-words text-sm text-err">
      {errorText(error, t)} {error.detail}
    </p>}
    {capabilities && <div role="status" className="space-y-1 border-t border-rule pt-3 text-sm">
      <p className="font-semibold text-ok">{p.connected}</p>
      {capabilities.tools.map(tool => <p key={tool.name}>{tool.name} · {tool.version || tool.status}</p>)}
      {capabilities.desktop && <p>
        Java · {capabilities.desktop.java_ready ? p.ready : p.unavailable} · {p.translation} · {capabilities.desktop.translation === "llm" ? p.llm : p.rules}
      </p>}
    </div>}
  </form><MaestroModelSettings />{native && <MaestroAccounts />}</div>;
}
