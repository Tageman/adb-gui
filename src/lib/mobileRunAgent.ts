import type { ConversationTask } from "@/lib/agentConversation";
import { invokeCommand, listenNative } from "@/lib/tauri";

export interface MobileRunConfig {
  url: string;
  model: string;
  keySaved: boolean;
  maxSteps: number;
  timeoutSeconds: number;
  vision: boolean;
  reasoning: boolean;
  runtimeReady: boolean;
}

type Update = Omit<MobileRunConfig, "keySaved" | "runtimeReady"> & { key?: string };

export const mobileRunConfig = () => invokeCommand<MobileRunConfig>("mobile_run_config");
export const mobileRunSave = (update: Update) => invokeCommand<MobileRunConfig>("mobile_run_save", { update });
export type MobileRunSetupStatus = "ready" | "accessibility" | "keyboard" | "portal_unavailable";
export const mobileRunSetupDevice = (serial: string) =>
  invokeCommand<MobileRunSetupStatus>("mobile_run_setup_device", { serial });
export const mobileRunStart = (requestId: string, serial: string, goal: string) =>
  invokeCommand<ConversationTask>("mobile_run_start", { requestId, serial, goal });
export const mobileRunStop = (taskId: string) => invokeCommand<ConversationTask>("mobile_run_stop", { taskId });
export const mobileRunSnapshot = () => invokeCommand<ConversationTask | null>("mobile_run_snapshot");
export const onMobileRunUpdated = (callback: (task: ConversationTask) => void) =>
  listenNative<ConversationTask>("mobile-run-updated", callback);

export interface MobileRunStepDetail {
  callId: string;
  roundId: string;
  tool: string;
  arguments: string;
  analysis: string;
  plan: string;
  role: string;
  requestId?: string | null;
  state: "running" | "succeeded" | "failed" | "interrupted";
  startedAt: number;
  endedAt: number | null;
  durationMs: number | null;
  summary: string;
  truncated: boolean;
  seq: number;
}

export const mobileRunStepDetail = (taskId: string, callId: string) =>
  invokeCommand<MobileRunStepDetail | null>("mobile_run_step_detail", { taskId, callId });
export const onMobileRunDetailUpdated = (callback: (event: { taskId: string; callId: string; seq: number }) => void) =>
  listenNative("mobile-run-detail-updated", callback);

export interface MobileRunRequestMessage {
  role: string;
  text: string;
  images: string[];
  extra: string;
}

export interface MobileRunRequestDetail {
  requestId: string;
  messages: MobileRunRequestMessage[];
  tools: string | null;
  parameters: string;
  json: string;
}

export const mobileRunRequestDetail = (taskId: string, callId: string) =>
  invokeCommand<MobileRunRequestDetail | null>("mobile_run_request_detail", { taskId, callId });
