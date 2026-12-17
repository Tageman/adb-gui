import { useEffect, useId, useRef, useState } from "react";
import { useT, errorText } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { SettingRow, SettingsFieldset } from "@/components/settings/SettingRow";
import { PHONE_AGENT_LIMIT_BOUNDS } from "@/lib/phoneAgent";
import { useSettingsStore } from "@/store/settings";
import { Switch } from "@/components/settings/controls/Switch";
import {
  isTauriRuntime,
  phoneAgentClearConfig,
  phoneAgentSaveConfig,
} from "@/lib/tauri";
import { usePhoneAgentStore } from "@/store/phoneAgent";
import { useUiStore } from "@/store/ui";
export function PhoneAgentSection() {
  const t = useT(),
    p = t.phoneAgent;
  const config = usePhoneAgentStore((s) => s.config);
  const limits = useSettingsStore((s) => s.preferences.phoneAgent);
  const available = useSettingsStore((s) => s.available);
  const update = useSettingsStore((s) => s.update);
  const requestedSection = useUiStore((s) => s.settingsSection);
  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const opened = useRef(false);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  useEffect(() => {
    if (requestedSection && config && !opened.current) {
      setRemember(config.remembered);
      opened.current = true;
    }
    if (!requestedSection) opened.current = false;
  }, [requestedSection, config]);
  useEffect(() => {
    if (requestedSection) void usePhoneAgentStore.getState().reloadConfig();
  }, [requestedSection]);
  useEffect(() => {
    if (!requestedSection) {
      setKey("");
      setSaved(false);
      setError(null);
    }
  }, [requestedSection]);
  async function save(clear = false) {
    if (busy) return;
    const submitted = key.trim();
    setKey("");
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      if (clear) await phoneAgentClearConfig();
      else
        await phoneAgentSaveConfig(
          submitted,
          remember && !!config?.credential_available,
        );
      await usePhoneAgentStore.getState().reloadConfig();
      setSaved(!clear);
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <div className="border border-rule bg-surface px-3 py-3">
        <div className="text-xs text-ink2">{p.serviceLabel}</div>
        <p className="mt-1 text-sm font-semibold">{p.service}</p>
        <p className="mt-1 text-xs text-ink2">{p.fixed}</p>
      </div>
      <SettingsFieldset available={available}>
        <LimitInput id="phoneAgentMaxSteps" label={p.maxStepsLabel} value={limits.maxSteps} max={PHONE_AGENT_LIMIT_BOUNDS.maxSteps}
          onCommit={(maxSteps) => { update("phoneAgent", { ...limits, maxSteps }); return useSettingsStore.getState().preferences.phoneAgent.maxSteps === maxSteps; }} />
        <LimitInput id="phoneAgentTimeout" label={p.timeoutLabel} value={limits.timeoutSeconds / 60} max={PHONE_AGENT_LIMIT_BOUNDS.maxMinutes}
          onCommit={(minutes) => { update("phoneAgent", { ...limits, timeoutSeconds: minutes * 60 }); return useSettingsStore.getState().preferences.phoneAgent.timeoutSeconds === minutes * 60; }} />
        <p className="mt-2 text-xs text-ink2">{p.limitsHint}</p>
      </SettingsFieldset>
      <SettingRow id="phoneAgentKey" layout="stacked">
        <div className="space-y-3">
          <input
            type="password"
            aria-label={p.keyLabel}
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(e) => {
              setKey(e.target.value);
              setSaved(false);
            }}
            disabled={busy || !isTauriRuntime()}
            placeholder={p.keyPlaceholder}
            className="h-9 w-full border border-rule bg-paper px-3 text-sm"
          />
          {config?.credential_available ? (
            <label className="flex items-center justify-between gap-3 text-xs">
              <span>{p.remember}</span>
              <Switch
                checked={remember}
                onCheckedChange={setRemember}
                disabled={busy}
                ariaLabel={p.remember}
              />
            </label>
          ) : (
            <p className="text-xs text-ink2">{p.sessionOnly}</p>
          )}
          <p className="text-xs text-ink2">
            {!isTauriRuntime()
              ? p.unavailable
              : config?.configured
                ? p.configured
                : p.notConfigured}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || !key.trim() || !isTauriRuntime()}
              onClick={() => void save()}
              className="border border-ink bg-ink px-3 py-2 text-xs text-onink disabled:opacity-40"
            >
              {p.save}
            </button>
            <button
              type="button"
              disabled={busy || !config?.configured}
              onClick={() => void save(true)}
              className="border border-rule px-3 py-2 text-xs disabled:opacity-40"
            >
              {p.clearKey}
            </button>
          </div>
          {saved && (
            <p role="status" className="text-xs">
              {p.saved}
            </p>
          )}
          {error && (
            <p role="alert" className="break-words text-xs text-err">
              {errorText(error, t)}
            </p>
          )}
        </div>
      </SettingRow>
    </div>
  );
}

function LimitInput({ id, label, value, max, onCommit }: {
  id: string; label: string; value: number; max: number; onCommit: (value: number) => boolean;
}) {
  const p = useT().phoneAgent;
  const section = useUiStore((s) => s.settingsSection);
  const [draft, setDraft] = useState(String(value));
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();
  useEffect(() => { setDraft(String(value)); setInvalid(false); }, [value, section]);
  function commit() {
    const number = Number(draft);
    if (!/^\d+$/.test(draft) || !Number.isInteger(number) || number < 1 || number > max) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (number !== value) { if (!onCommit(number)) setDraft(String(value)); }
    else setDraft(String(value));
  }
  return <SettingRow id={id}>
    <div className="max-w-40 text-right">
      <input type="number" inputMode="numeric" min={1} max={max} step={1} aria-label={label}
        aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined} value={draft}
        onChange={(event) => { setDraft(event.target.value); setInvalid(false); }} onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }}
        className="h-9 w-24 border border-rule bg-paper px-2 text-sm" />
      {invalid && <p id={errorId} role="alert" className="mt-1 text-xs text-err">{p.limitRange(max)}</p>}
    </div>
  </SettingRow>;
}
