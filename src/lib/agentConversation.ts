import type { AppErrorPayload } from "@/i18n/errors";

export interface ConversationTask {
  id: string;
  serial: string;
  goal: string;
  status: "submitting" | "queued" | "running" | "stopping" | "completed" | "failed" | "stopped" | "timed_out";
  startedAt: number;
  endedAt: number | null;
  timeoutSeconds: number;
  seq: number;
  maxSteps?: number;
  phase?: string;
  phaseStartedAt?: number;
  steps: { number: number; actions: string[]; callId?: string;
    state?: "running" | "succeeded" | "failed" | "interrupted" }[];
  result: string | null;
  error: AppErrorPayload | null;
}

export function agentTaskActive(task?: ConversationTask | null): boolean {
  return !!task && ["submitting", "queued", "running", "stopping"].includes(task.status);
}

