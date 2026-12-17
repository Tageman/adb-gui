import { useState } from "react";
import { maestro } from "@/lib/maestroTest";
import { errorText, useT } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { useMaestroLabels } from "./labels";
import { maestroButton, maestroInput } from "./MaestroSettings";

export function MaestroAccounts() {
  const p = useMaestroLabels(),
    t = useT();
  const [accounts, setAccounts] = useState<Awaited<
    ReturnType<typeof maestro.accounts>
  > | null>(null);
  const [alias, setAlias] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState("");
  const [error, setError] = useState<AppErrorPayload | null>(null);
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mt-4 space-y-3 border-t border-rule pt-3 text-sm">
      <button
        type="button"
        className={maestroButton}
        disabled={busy}
        onClick={() =>
          void perform(async () => setAccounts(await maestro.accounts()))
        }
      >
        {p.accountsOpen}
      </button>
      {accounts && (
        <>
          <p>{p.accountsHint}</p>
          {accounts.map((item) => (
            <div key={item.alias} className="space-y-2 border border-rule p-3">
              <button
                type="button"
                className={maestroButton}
                disabled={busy}
                onClick={() => {
                  setAlias(item.alias);
                  setUsername(item.username);
                  setPassword("");
                }}
              >
                {item.alias} · {item.username}
              </button>
              <code className="block break-all">{p.accountReference(item.alias,"USERNAME")}</code>
              <code className="block break-all">{p.accountReference(item.alias,"PASSWORD")}</code>
              <button
                type="button"
                className={maestroButton}
                disabled={busy}
                onClick={() => setDeleting(item.alias)}
              >
                {p.accountsDelete}
              </button>
              {deleting === item.alias && (
                <button
                  type="button"
                  className={maestroButton}
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await maestro.deleteAccount(item.alias);
                      setAccounts(await maestro.accounts());
                      setDeleting("");
                    })
                  }
                >
                  {p.accountsConfirmDelete}
                </button>
              )}
            </div>
          ))}
          <label className="block">
            {p.accountsAlias}
            <input
              className={maestroInput}
              value={alias}
              disabled={busy}
              onChange={(event) => setAlias(event.target.value.toUpperCase())}
            />
          </label>
          <label className="block">
            {p.accountsUsername}
            <input
              className={maestroInput}
              value={username}
              disabled={busy}
              autoComplete="off"
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <label className="block">
            {p.accountsPassword}
            <input
              type="password"
              className={maestroInput}
              value={password}
              disabled={busy}
              autoComplete="new-password"
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <button
            type="button"
            className={maestroButton}
            disabled={busy || !alias || !username}
            onClick={() =>
              void perform(async () => {
                await maestro.saveAccount({ alias, username, password });
                setPassword("");
                setAccounts(await maestro.accounts());
              })
            }
          >
            {p.accountsSave}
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
