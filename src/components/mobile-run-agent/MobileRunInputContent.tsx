import { useEffect, useId, useState } from "react";
import { useT } from "@/i18n";
import { errorText, toAppError, type AppErrorPayload } from "@/i18n/errors";
import { mobileRunRequestDetail, type MobileRunRequestDetail, type MobileRunRequestMessage } from "@/lib/mobileRunAgent";

type InputState = { status: "loading" } | { status: "ready"; value: MobileRunRequestDetail | null }
  | { status: "failed"; error: AppErrorPayload };

function MessageContent({ message }: { message: MobileRunRequestMessage }) {
  const labels = useT().mobileRunAgent.details;
  return <div className="space-y-2">
    {message.text && <pre className="whitespace-pre-wrap break-words bg-surface p-3 font-mono text-xs">{message.text}</pre>}
    {message.extra && <pre className="whitespace-pre-wrap break-all bg-surface p-3 font-mono text-xs">{message.extra}</pre>}
    {!!message.images.length && <details className="border-t border-rule py-2">
      <summary className="cursor-pointer text-ink2">{labels.images(message.images.length)}</summary>
      <div className="mt-2 space-y-3">{message.images.map((source, index) =>
        /^data:image\/(png|jpeg|webp);base64,/.test(source)
          ? <img key={index} src={source} alt={labels.image(index)} className="mx-auto max-h-96 max-w-full object-contain" />
          : <p key={index} className="break-all text-ink2">{source}</p>)}</div>
    </details>}
  </div>;
}

export function MobileRunInputContent({ taskId, callId, requestId }: {
  taskId: string; callId: string; requestId: string;
}) {
  const t = useT(), labels = t.mobileRunAgent.details;
  const id = useId();
  const [state, setState] = useState<InputState>({ status: "loading" });
  const [view, setView] = useState<"readable" | "json">("readable");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    void mobileRunRequestDetail(taskId, callId).then((value) => {
      if (!controller.signal.aborted) setState({ status: "ready", value });
    }).catch((error) => {
      if (!controller.signal.aborted) setState({ status: "failed", error: toAppError(error) });
    });
    return () => controller.abort();
  }, [taskId, callId, requestId, retry]);

  if (state.status === "loading") return <p className="text-ink2" role="status">{labels.loading}</p>;
  if (state.status === "failed") return <div role="alert" className="space-y-2">
    <p>{errorText(state.error, t)}</p><button type="button" className="underline" onClick={() => setRetry((value) => value + 1)}>{labels.retry}</button>
  </div>;
  if (!state.value) return <p className="text-ink2">{labels.noRequest}</p>;
  const input = state.value;
  const currentIndex = input.messages.map((message) => message.role).lastIndexOf("user");
  const current = input.messages[currentIndex];
  const systems = input.messages.filter((message) => ["system", "developer"].includes(message.role));
  const history = input.messages.filter((message, index) => index !== currentIndex && !["system", "developer"].includes(message.role));
  const hasImages = input.messages.some((message) => message.images.length > 0);
  return <div className="space-y-3">
    <div role="tablist" aria-label={labels.input} className="flex gap-5 border-b border-rule">
      {(["readable", "json"] as const).map((kind) => <button key={kind} id={`${id}-${kind}-tab`} type="button"
        role="tab" aria-selected={view === kind} aria-controls={`${id}-${kind}`} onClick={() => setView(kind)}
        className={`border-b-2 pb-2 ${view === kind ? "border-ink text-ink" : "border-transparent text-ink2"}`}>
        {kind === "readable" ? labels.readable : labels.json}
      </button>)}
    </div>
    <div id={`${id}-json`} role="tabpanel" aria-labelledby={`${id}-json-tab`} hidden={view !== "json"}>
      {hasImages && <p className="mb-2 text-ink2">{labels.imageReferences}</p>}
      <pre className="whitespace-pre-wrap break-all bg-surface p-3 font-mono text-xs">{input.json}</pre>
    </div>
    <div id={`${id}-readable`} role="tabpanel" aria-labelledby={`${id}-readable-tab`} hidden={view !== "readable"} className="space-y-3">
      {!!systems.length && <details className="border-b border-rule pb-3">
        <summary className="cursor-pointer">{labels.system}</summary>
        <div className="mt-2 space-y-3">{systems.map((message, index) => <div key={index}><p className="mb-1 text-ink2">{message.role}</p><MessageContent message={message} /></div>)}</div>
      </details>}
      {!!history.length && <details className="border-b border-rule pb-3">
        <summary className="cursor-pointer">{labels.history} · {labels.messageCount(history.length)}</summary>
        <div className="mt-2 space-y-3">{history.map((message, index) => <div key={index}><p className="mb-1 text-ink2">{message.role}</p><MessageContent message={message} /></div>)}</div>
      </details>}
      {current && <div><p className="mb-2 flex justify-between gap-2">{labels.currentInput}<span className="text-ink2">user</span></p><MessageContent message={current} /></div>}
      {input.tools && <details className="border-t border-rule pt-2"><summary className="cursor-pointer">{labels.tools}</summary>
        <pre className="mt-2 whitespace-pre-wrap break-all bg-surface p-3 font-mono text-xs">{input.tools}</pre></details>}
      <details className="border-t border-rule pt-2"><summary className="cursor-pointer">{labels.parameters}</summary>
        <pre className="mt-2 whitespace-pre-wrap break-all bg-surface p-3 font-mono text-xs">{input.parameters}</pre></details>
    </div>
  </div>;
}
