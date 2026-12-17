import { useCallback, useEffect, useId, useRef, useState } from "react";
import { autoUpdate, flip, FloatingFocusManager, FloatingPortal, hide, offset, shift, size,
  useDismiss, useFloating, useInteractions, useRole } from "@floating-ui/react";
import { Brain, Check, ChevronDown, ChevronRight, Clock, Workflow, X, CircleAlert, FileInput } from "lucide-react";
import { MobileRunInputContent } from "@/components/mobile-run-agent/MobileRunInputContent";
import { useT } from "@/i18n";
import { errorText } from "@/i18n/errors";
import type { ConversationTask } from "@/lib/agentConversation";
import { mobileRunDetailKey, useMobileRunTrace } from "@/store/mobileRunTrace";

type Selection = { callId?: string; number: number; kind: "input" | "thought" | "execution" };

export function MobileRunStepList({ task, active, now, inspectedTaskId, onInspect }: {
  task: ConversationTask;
  active: boolean;
  now: number;
  inspectedTaskId: string | null;
  onInspect: (taskId: string, inspecting: boolean) => void;
}) {
  const t = useT(), p = t.mobileRunAgent, labels = p.details;
  const titleId = useId();
  const [expanded, setExpanded] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const anchor = useRef<HTMLButtonElement | null>(null);
  const anchorGeneration = useRef(0);
  const positioningGeneration = anchorGeneration.current;
  const close = useCallback(() => {
    anchor.current = null;
    anchorGeneration.current += 1;
    setSelection(null);
    onInspect(task.id, false);
  }, [onInspect, task.id]);
  const { refs, floatingStyles, context, middlewareData } = useFloating({
    open: !!selection, onOpenChange: (open) => { if (!open) close(); },
    placement: "bottom-end", whileElementsMounted: autoUpdate,
    middleware: [{
      // Positioning results can outlive a collapsed row. Tag the entire
      // computation so an old referenceHidden result cannot close a new popup.
      name: "anchorGeneration",
      options: positioningGeneration,
      fn: ({ elements }) => ({ data: {
        value: elements.reference === anchor.current ? positioningGeneration : -1,
      } }),
    }, offset(7), flip({ padding: 12 }), shift({ padding: 12, crossAxis: true }), hide(),
      size({ padding: 12, apply: ({ availableHeight, elements }) => {
        elements.floating.style.maxHeight = `${Math.max(100, Math.min(480, availableHeight))}px`;
      } })],
  });
  const dismiss = useDismiss(context, { outsidePress: (event) =>
    !(event.target instanceof Element && event.target.closest("[data-mobile-run-trigger]")) });
  const role = useRole(context, { role: "dialog" });
  const { getReferenceProps, getFloatingProps } = useInteractions([dismiss, role]);
  const key = selection?.callId ? mobileRunDetailKey(task.id, selection.callId) : "";
  const entry = useMobileRunTrace((state) => state.entries[key]);
  const revision = useMobileRunTrace((state) => state.versions[key] ?? 0);
  const load = useMobileRunTrace((state) => state.load);

  useEffect(() => {
    if (selection?.callId) void load(task.id, selection.callId);
  }, [load, task.id, selection?.callId, revision, entry]);
  useEffect(() => {
    if (!selection?.callId || entry?.value?.state !== "running") return;
    const callId = selection.callId;
    const timer = window.setInterval(() => { void load(task.id, callId, true); }, 1000);
    return () => window.clearInterval(timer);
  }, [entry?.value?.state, load, selection?.callId, task.id]);
  useEffect(() => {
    const currentAnchorHidden = middlewareData.hide?.referenceHidden
      && middlewareData.anchorGeneration?.value === anchorGeneration.current;
    if (!active || (inspectedTaskId !== task.id && selectionRef.current) || currentAnchorHidden) close();
  }, [active, inspectedTaskId, task.id, middlewareData.hide?.referenceHidden, middlewareData.anchorGeneration?.value, close]);
  useEffect(() => () => { onInspect(task.id, false); }, [onInspect, task.id]);

  function open(button: HTMLButtonElement, step: ConversationTask["steps"][number], kind: Selection["kind"]) {
    anchor.current = button;
    anchorGeneration.current += 1;
    refs.setReference(button);
    setSelection({ callId: step.callId, number: step.number, kind });
    onInspect(task.id, true);
  }
  const detail = entry?.value;

  return <details open={expanded} className="border-t border-rule pt-2" onToggle={(event) => {
    const open = event.currentTarget.open; setExpanded(open); if (!open) close();
  }}>
    <summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-ink2 [&::-webkit-details-marker]:hidden">
      {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
      <span>{p.steps(task.steps.length)}</span><span className="ml-auto">{expanded ? labels.collapse : labels.expand}</span>
    </summary>
    {expanded && <ol className="mt-2 divide-y divide-rule text-xs">{task.steps.map((step) => {
      const action = step.actions[0]?.split(":")[0] ?? "other";
      const name = p.actions[action as keyof typeof p.actions] ?? p.actions.other;
      let description = p.actionResult(name, step.state ? step.state === "succeeded" : step.actions[0]?.endsWith(":ok") ?? false);
      if (step.state === "running") description = labels.actionRunning(name);
      if (step.state === "interrupted") description = labels.actionInterrupted(name);
      return <li key={step.callId ?? step.number} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
        <span className="text-ink2">{p.step(step.number)}</span>
        <span className="flex items-center gap-1.5">
          {step.state === "running" ? <Clock className="h-3 w-3 text-note" />
            : step.state === "failed" || step.state === "interrupted" || step.actions[0]?.endsWith(":failed")
              ? <CircleAlert className="h-3 w-3 text-warn" /> : <Check className="h-3 w-3 text-ink2" />}{description}
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-4">{(["input", "thought", "execution"] as const).map((kind) => {
          const selected = selection?.number === step.number && selection.kind === kind;
          const Icon = { input: FileInput, thought: Brain, execution: Workflow }[kind];
          return <button key={kind} type="button" {...getReferenceProps({
            onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
              if (selected) close(); else open(event.currentTarget, step, kind);
            },
          })} data-mobile-run-trigger="" aria-haspopup="dialog" aria-expanded={!!selected} aria-controls={selected ? `${titleId}-panel` : undefined}
            className={`flex items-center gap-1 underline-offset-4 hover:text-note hover:underline ${selected ? "text-note underline" : "text-ink2"}`}>
            <Icon className="h-3.5 w-3.5" />{labels[kind]}
          </button>;
        })}</span>
      </li>;
    })}</ol>}
    {selection && <FloatingPortal><FloatingFocusManager context={context} modal={false} closeOnFocusOut={false}
      initialFocus={0} returnFocus>
      <div id={`${titleId}-panel`} ref={refs.setFloating} style={floatingStyles} {...getFloatingProps()} aria-labelledby={titleId}
        className={`z-[90] flex ${selection.kind === "input" ? "w-[500px]" : "w-[440px]"} max-w-[calc(100vw-24px)] flex-col border border-rule bg-paper text-ink shadow-xl`}>
        <header className="flex shrink-0 items-center gap-2 border-b border-rule px-4 py-3 text-xs">
          <strong id={titleId}>{p.step(selection.number)} · {labels[selection.kind]}</strong>
          <button type="button" aria-label={labels.close} onClick={close} className="ml-auto p-1 hover:bg-hover"><X className="h-3.5 w-3.5" /></button>
        </header>
        <div className="min-h-0 overflow-y-auto px-4 py-3 text-xs">
          {entry?.error ? <div role="alert" className="space-y-2"><p>{errorText(entry.error, t)}</p>
            <button type="button" className="underline" onClick={() => { if (selection.callId) void load(task.id, selection.callId, true); }}>{labels.retry}</button>
          </div> : !detail ? <p className="text-ink2">{entry?.loading ? labels.loading : selection.kind === "input" ? labels.noRequest : labels.missing}</p> : <div className="space-y-3">
            <p className="flex flex-wrap justify-between gap-2 text-ink2"><span>{selection.kind === "execution" ? detail.tool : detail.role}</span><span>{labels.round(detail.roundId)}</span></p>
            {selection.kind === "input" && (detail.requestId && selection.callId
              ? <MobileRunInputContent key={detail.requestId} taskId={task.id} callId={selection.callId} requestId={detail.requestId} />
              : <p className="text-ink2">{labels.noRequest}</p>)}
            {selection.kind === "thought" && <>
              <div><p className="mb-1 text-ink2">{labels.analysis}</p><p className="whitespace-pre-wrap break-words">{detail.analysis || labels.noAnalysis}</p></div>
              {detail.plan && <div><p className="mb-1 text-ink2">{labels.plan}</p><p className="whitespace-pre-wrap break-words">{detail.plan}</p></div>}
            </>}
            {selection.kind === "execution" && <>
              <p className="flex flex-wrap justify-between gap-2"><span>{labels.states[detail.state]}</span><span className="text-ink2">{labels.duration(detail.durationMs ?? Math.max(0, now - detail.startedAt))}</span></p>
              <div><p className="mb-1 text-ink2">{labels.arguments}</p><pre className="whitespace-pre-wrap break-all bg-surface p-2 font-mono">{detail.arguments}</pre></div>
              {detail.summary && <div><p className="mb-1 text-ink2">{labels.result}</p><p className="whitespace-pre-wrap break-words">{detail.summary}</p></div>}
            </>}
            {detail.truncated && <p className="text-warn">{labels.truncated}</p>}
          </div>}
        </div>
        <footer className="flex shrink-0 flex-wrap justify-between gap-2 border-t border-rule px-4 py-2 text-[11px] text-ink2">
          <span>{selection.kind === "input" ? labels.requestSource : selection.kind === "thought" ? labels.source : labels.execution}</span><span>{labels.closeHint}</span>
        </footer>
      </div>
    </FloatingFocusManager></FloatingPortal>}
  </details>;
}
