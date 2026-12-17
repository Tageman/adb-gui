import type { AppErrorPayload } from "@/i18n/errors";
export interface PhoneAgentLimits {
  maxSteps: number;
  timeoutSeconds: number;
}
export const DEFAULT_PHONE_AGENT_LIMITS: Readonly<PhoneAgentLimits> = { maxSteps: 30, timeoutSeconds: 600 };
export const PHONE_AGENT_LIMIT_BOUNDS = { maxSteps: 500, maxMinutes: 120 } as const;
export function validPhoneAgentLimits(limits: PhoneAgentLimits): boolean {
  return Number.isInteger(limits.maxSteps) && limits.maxSteps >= 1 && limits.maxSteps <= PHONE_AGENT_LIMIT_BOUNDS.maxSteps
    && Number.isInteger(limits.timeoutSeconds) && limits.timeoutSeconds >= 60 && limits.timeoutSeconds <= PHONE_AGENT_LIMIT_BOUNDS.maxMinutes * 60 && limits.timeoutSeconds % 60 === 0;
}
export type PhoneAgentStatus =
  | "preparing"
  | "running"
  | "awaiting_confirmation"
  | "awaiting_takeover"
  | "stopping"
  | "completed"
  | "failed"
  | "stopped"
  | "limit_reached";
export interface PhoneAgentConfig {
  configured: boolean;
  remembered: boolean;
  credential_available: boolean;
}
export interface PhoneAgentSnapshot {
  limits?: PhoneAgentLimits;
  task_id: string;
  request_id: string;
  serial: string;
  task: string;
  status: PhoneAgentStatus;
  phase: string;
  seq: number;
  started_at: number;
  ended_at: number | null;
  steps: {
    index: number;
    action: string;
    status: string;
    message: string | null;
  }[];
  result: string | null;
  error: AppErrorPayload | null;
  intervention: {
    id: string;
    kind: "confirmation" | "takeover";
    message: string;
  } | null;
}
export function phoneAgentActive(
  task: PhoneAgentSnapshot | undefined | null,
): boolean {
  return (
    !!task &&
    [
      "preparing",
      "running",
      "awaiting_confirmation",
      "awaiting_takeover",
      "stopping",
    ].includes(task.status)
  );
}
