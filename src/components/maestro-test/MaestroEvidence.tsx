import { useEffect, useRef, useState } from "react";
import { errorText, useT } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import {
  maestro,
  type CaseDetail,
  type EvidencePreview,
} from "@/lib/maestroTest";
import { useMaestroLabels } from "./labels";
import { maestroStateLabel } from "./labels";
import { useLocaleStore } from "@/store/locale";
import { failureExplanation, describeCommand } from "./progress";
import { maestroButton } from "./MaestroSettings";

function ArtifactPreview({
  runId,
  artifact,
  highlight,
}: {
  runId: string;
  artifact: CaseDetail["artifacts"][number];
  highlight?: { rect: [number, number, number, number] };
}) {
  const p = useMaestroLabels(),
    t = useT();
  const [opened, setOpened] = useState(false);
  const [preview, setPreview] = useState<EvidencePreview | null>(null);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  const previewRegion = useRef<HTMLDivElement>(null);
  useEffect(()=>{if(opened && preview)previewRegion.current?.scrollIntoView({block:"nearest"});},[opened,preview]);
  const previewable =
    /^(image\/(png|jpeg|webp)|text\/(plain|xml)|application\/(json|x-ndjson|xml))$/.test(
      artifact.media_type,
    );
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    void maestro
      .preview(runId, artifact.artifact_id)
      .then((value) => {
        if (!controller.signal.aborted) setPreview(value);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(toAppError(failure));
      });
    return () => controller.abort();
  }, [opened, runId, artifact.artifact_id]);
  return (
    <div className="space-y-2 border-t border-rule pt-2">
      <div className="flex flex-wrap items-center gap-2">
        <span>{artifact.relative_path.split(/[\\/]/).pop()}</span>
        {previewable && (
          <button
            type="button"
            className={maestroButton}
            aria-expanded={opened}
            onClick={() => setOpened((value) => !value)}
          >
            {opened ? p.close : p.preview}
          </button>
        )}
        <button
          type="button"
          className={maestroButton}
          onClick={() => {
            void maestro
              .download(
                runId,
                artifact.relative_path.split(/[\\/]/).pop() || artifact.kind,
                artifact.artifact_id,
              )
              .catch((failure) => setError(toAppError(failure)));
          }}
        >
          {p.downloadEvidence}
        </button>
      </div>
      {artifact.created_at && (
        <p className="text-xs text-ink2">
          {p.captured} · {new Date(artifact.created_at).toLocaleString()}
        </p>
      )}
      {error && (
        <p role="alert" className="text-err">
          {errorText(error, t)}
        </p>
      )}
      {opened && !preview && !error && <p role="status">{p.busy}</p>}
      {opened && preview && (
        <>
          {preview.kind === "image" ? (
            <div ref={previewRegion} className="relative w-fit max-w-full">
              <a href={preview.content} target="_blank" rel="noreferrer">
                <img
                  src={preview.content}
                  alt={p.evidence}
                  className="block max-h-[min(32rem,65dvh)] max-w-full object-contain"
                />
              </a>
              {highlight && (
                <div
                  role="img"
                  aria-label={p.highlightTarget}
                  className="pointer-events-none absolute outline-2 outline-note -outline-offset-2"
                  style={{
                    left: `${highlight.rect[0] * 100}%`,
                    top: `${highlight.rect[1] * 100}%`,
                    width: `${highlight.rect[2] * 100}%`,
                    height: `${highlight.rect[3] * 100}%`,
                  }}
                />
              )}
            </div>
          ) : (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all bg-background p-3 text-xs">
              {preview.content}
            </pre>
          )}
          {preview.truncated && <p className="text-ink2">{p.truncated}</p>}
        </>
      )}
    </div>
  );
}

function RepairReview({
  runId,
  caseId,
  proposal,
}: {
  runId: string;
  caseId: string;
  proposal: NonNullable<CaseDetail["pending_repair"]>;
}) {
  const p = useMaestroLabels(),
    t = useT();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  async function decide(approve: boolean) {
    setBusy(true);
    setError(null);
    try {
      await maestro.decideRepair(runId, caseId, proposal.proposal_id, approve);
      setSent(true);
    } catch (failure) {
      setError(toAppError(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-2 border border-rule p-3">
      <strong>{p.repairReview}</strong>
      <p>
        {proposal.scope === "cleanup"
          ? p.repairCleanupHint
          : p.repairReviewHint}
      </p>
      <p className="break-all">
        {proposal.before_selector} → {proposal.after_selector}
      </p>
      <p>
        {p.repairExpires} · {new Date(proposal.expires_at).toLocaleString()}
      </p>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">
        {proposal.diff}
      </pre>
      <div className="flex gap-2">
        <button
          type="button"
          className={maestroButton}
          disabled={busy || sent}
          onClick={() => void decide(true)}
        >
          {p.repairAccept}
        </button>
        <button
          type="button"
          className={maestroButton}
          disabled={busy || sent}
          onClick={() => void decide(false)}
        >
          {p.repairReject}
        </button>
      </div>
      {sent && <p role="status">{p.repairSent}</p>}
      {error && (
        <p role="alert" className="text-err">
          {errorText(error, t)}
        </p>
      )}
    </section>
  );
}

function StepEvidence({
  runId,
  step,
  artifacts,
}: {
  runId: string;
  step: NonNullable<CaseDetail["step_results"]>[number];
  artifacts: CaseDetail["artifacts"];
}) {
  const p = useMaestroLabels();
  const chinese = useLocaleStore((state) => state.locale) === "zh-CN";
  return (
    <div className="space-y-2">
      <p>
        {step.flow_id} · {p.webSource(step.source_field, step.source_ordinal)}
      </p>
      {step.source_text && (
        <p className="whitespace-pre-wrap font-medium">{step.source_text}</p>
      )}
      {step.highlight_status && step.highlight_status !== "matched" && (
        <p className="text-xs text-ink2">
          {
            p.highlightNotes[
              step.highlight_status as keyof typeof p.highlightNotes
            ]
          }
        </p>
      )}
      <p>
        {describeCommand(step.action, p)} ·{" "}
        {maestroStateLabel(step.state, chinese)}
      </p>
      {step.artifact_ids
        .map((id) => artifacts.find((item) => item.artifact_id === id))
        .filter((item): item is CaseDetail["artifacts"][number] => !!item)
        .map((artifact) => (
          <ArtifactPreview
            key={artifact.artifact_id}
            runId={runId}
            artifact={artifact}
            highlight={step.highlights?.find(
              (item) => item.artifact_id === artifact.artifact_id,
            )}
          />
        ))}
    </div>
  );
}

export function MaestroEvidence({
  runId,
  caseId,
  detail,
}: {
  runId: string;
  caseId?: string;
  detail: CaseDetail;
}) {
  const p = useMaestroLabels();
  const chinese = useLocaleStore((state) => state.locale) === "zh-CN";
  return (
    <div className="space-y-4">
      <strong>{detail.title}</strong>
      {detail.pending_repair && caseId && (
        <RepairReview
          key={detail.pending_repair.proposal_id}
          runId={runId}
          caseId={caseId}
          proposal={detail.pending_repair}
        />
      )}
      {detail.failure_notes?.map((note, index) => (
        <p key={`failure-${index}`} className="text-err">
          {note}
        </p>
      ))}
      {!!detail.repair_notes?.length && (
        <div>
          <p className="font-medium">{p.repairs}</p>
          {detail.repair_notes.map((note, index) => (
            <p key={index}>{note}</p>
          ))}
        </div>
      )}
      {detail.business_result && (
        <p>
          {p.business} ·{" "}
          {maestroStateLabel(detail.business_result.toUpperCase(), chinese)}
        </p>
      )}
      {detail.cleanup_result && (
        <p>
          {p.cleanup} ·{" "}
          {maestroStateLabel(detail.cleanup_result.toUpperCase(), chinese)}
        </p>
      )}
      {!!detail.expected_results?.length && (
        <div>
          <p className="font-medium">{p.expected}</p>
          <ol className="list-decimal pl-5">
            {detail.expected_results.map((item) => (
              <li key={item.ordinal}>{item.text}</li>
            ))}
          </ol>
        </div>
      )}
      {detail.step_results
        ?.filter((step) => !step.attempt_id)
        .map((step, index) => (
          <StepEvidence
            key={`${step.flow_id}-${index}`}
            runId={runId}
            step={step}
            artifacts={detail.artifacts}
          />
        ))}
      {detail.attempts.map((attempt) => {
        const artifacts = detail.artifacts.filter(
          (item) =>
            item.attempt_id === attempt.attempt_id ||
            attempt.artifact_ids?.includes(item.artifact_id),
        );
        const steps =
          detail.step_results?.filter(
            (step) => step.attempt_id === attempt.attempt_id,
          ) ?? [];
        const stepArtifacts = new Set(
          steps.flatMap((step) => step.artifact_ids),
        );
        return (
          <section
            key={attempt.ordinal}
            className="space-y-2 border-t border-rule pt-3"
          >
            <strong>
              {p.attempt(attempt.ordinal)} ·{" "}
              {maestroStateLabel(attempt.state, chinese)}
            </strong>
            {attempt.failure_type && (
              <>
                <p className="font-medium">{p.observed}</p>
                <p>
                  {failureExplanation(
                    attempt.failure_type,
                    p,
                    attempt.failure_reason,
                  )}
                </p>
                {attempt.failed_selector && (
                  <p className="break-all">
                    {p.targetElement} · {attempt.failed_selector}
                  </p>
                )}
                <p className="font-medium">{p.suggestion}</p>
                <p>{p.failureAdvice}</p>
              </>
            )}
            {!artifacts.length && (
              <p className="text-ink2">{p.evidenceEmpty}</p>
            )}
            {!!steps.length && (
              <details open={attempt.state !== "PASSED"}>
                <summary>{p.sourceEvidence}</summary>
                <ol className="space-y-3 pt-2">
                  {steps.map((step, index) => (
                    <li
                      key={`${step.flow_id}-${step.command_ordinal}-${index}`}
                      className="space-y-2 border border-rule p-3"
                    >
                      <StepEvidence
                        runId={runId}
                        step={step}
                        artifacts={detail.artifacts}
                      />
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {!steps.length && attempt.failure_type && (
              <p className="text-ink2">{p.sourceEvidenceMissing}</p>
            )}
            {artifacts
              .filter((item) => !stepArtifacts.has(item.artifact_id))
              .map((artifact) => (
                <ArtifactPreview
                  key={artifact.artifact_id}
                  runId={runId}
                  artifact={artifact}
                />
              ))}
            <details>
              <summary className="cursor-pointer">{p.technical}</summary>
              <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all text-xs">
                {JSON.stringify(attempt, null, 2)}
              </pre>
            </details>
          </section>
        );
      })}
      {!!detail.repairs.length && (
        <details>
          <summary>{p.repairs}</summary>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all text-xs">
            {JSON.stringify(detail.repairs, null, 2)}
          </pre>
        </details>
      )}
      {!detail.attempts.length && (
        <p className="text-ink2">{p.evidenceEmpty}</p>
      )}
    </div>
  );
}
