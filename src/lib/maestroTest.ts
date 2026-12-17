import { open, save } from "@tauri-apps/plugin-dialog";
import { invokeCommand, listenNative } from "@/lib/tauri";

export interface Workbook {
  workbook_id: string;
  source_filename: string;
  counts: { enabled_cases: number; enabled_fixtures: number };
  fixture_plans: Record<string, string[]>;
  desktop: {
    app_id: string | null;
    has_apk: boolean;
    clear_state: boolean;
    cases: { case_id: string; title: string; module: string; steps: SourceStep[]; expected_results: SourceStep[] }[];
    fixtures: { fixture_id: string; title: string; phase: "setup" | "teardown" }[];
  } | null;
}
interface SourceStep { ordinal: number; text: string }
export interface ValidationIssue {
  severity: "error" | "warning";
  message: string;
  sheet: string | null;
  row: number | null;
  column: string | null;
}
export interface ExecutionTarget {
  device_serial: string;
  app_id: string;
  app_choice: "excel_match" | "desktop_selection" | "confirmed_override";
  apk_policy: "use_installed";
  confirm_installed: boolean;
  version_code: number | null;
}
export type ReviewMode = "review" | "unattended";
export interface Flow {
  flow_id: string;
  flow_kind: "case" | "fixture";
  name: string;
  warning_count: number;
  syntax_valid: boolean;
  approved: boolean;
}
export interface Generation {
  rule_hits?:number;
  model_calls?:number|null;
  reported_tokens?:number|null;
  execution_policy?: "strict"|"assisted"|"auto_locator"|null;
  cache_hits?: number;
  duration_seconds?: number;
  generation_id: string;
  status: string;
  flow_count: number;
  approved_flow_count: number;
  terminal_reason: string | null;
  execution_target: ExecutionTarget;
  flows: Flow[];
}
export interface FlowDetail {
  yaml: string;
  ir: unknown;
  syntax_output: string | null;
  warnings: string[];
  mappings: { source_text: string; command_type: string; source_field: string; source_ordinal: number; assertion: boolean }[];
}
export interface Run {
  engine?: "maestro" | "playwright" | "vision";
  visual_trial?: {baseline_run_id:string;model:string;max_steps:number;timeout_seconds:number}|null;
    browser_trace_artifact_id?: string | null;
  generation_id: string;
  workbook_id: string;
  created_at: string;
  run_id: string;
  state: string;
  device_id: string | null;
  app_id: string;
  execution_target: ExecutionTarget | null;
  selected_case_ids: string[];
  case_counts: Record<string, number>;
  case_states: Record<string, string>;
  cancel_requested: boolean;
  terminal_reason: string | null;
  started_at: string | null;
  ended_at: string | null;
  result_workbook_available: boolean;
  html_report_artifact_id: string | null;
  export_status: "pending" | "completed" | "failed" | null;
  export_error: string | null;
}
export interface RunSession {
  run: Run | null;
  released: boolean;
  disconnected?: boolean;
}
export interface CaseDetail {
  step_results?: {highlights?:{artifact_id:string;rect:[number,number,number,number]}[];highlight_status?:string|null;source_text?:string|null;flow_id:string;phase:string;attempt_id:string|null;source_field:string;source_ordinal:number;command_ordinal:number;action:string;state:string;artifact_ids:string[]}[];
  pending_repair?: {scope?:"case"|"cleanup";flow_id?:string|null;proposal_id:string;before_selector:string;after_selector:string;diff:string;expires_at:string}|null;
  failure_notes?: string[];
  repair_notes?: string[];
  title: string;
  expected_results: SourceStep[];
  state: string;
  business_result: string | null;
  cleanup_result: string | null;
  attempts: { attempt_id: string; ordinal: number; state: string; failure_type: string | null; failure_reason: string | null; failed_step: number | null; failed_selector: string | null; artifact_ids: string[] }[];
  repairs: { repair_id: string; before_selector: string; after_selector: string; reason: string }[];
  artifacts: { artifact_id: string; kind: string; relative_path: string; media_type: string; attempt_id: string | null; created_at: string }[];
}
export interface RunEvent {
  sequence: number; message: string; state: string | null;
  type?: string; occurred_at?: string; entity_id?: string;
  data?: { phase?: string; entity_title?: string; case_title?: string; case_id?: string;
    command_label?: string; command_status?: string; command_ordinal?: number;
    succeeded?: boolean; duration_seconds?: number; occurred_at?: string; execution_id?: string; tab_name?:string; frame_path?:string[] };
}
export interface EvidencePreview { kind: "image" | "text"; content: string; truncated: boolean }
export interface WebDiscovery {id:string;state:"running"|"stopping"|"ready"|"failed"|"cancelled"|"applied";phase:string;pages:{url:string;title:string}[];draft:{title:string;steps:string[]}|null;error:string|null;duration_seconds:number;model_calls:number;reported_tokens:number|null}
export interface CaseSuggestion { sheet:"Cases"|"Fixtures"; row:number; field:"steps"|"expected_results"; before:string; kind:string }
export interface WebCommand { action:string;strategy:string;target:string;value:string;source_ordinal:number;source_field:string }
export interface WebFlow { flow_id:string;title:string;phase:string;scope?:"function"|"module"|"session";commands:WebCommand[] }
export interface WebPlan { plan_id:string;workbook_id:string;base_url:string;browser:string;headless:boolean;timeout_seconds:number;case_ids:string[];approved:boolean;cases:{case_id:string;title:string;module?:string;setup:WebFlow[];body:WebFlow;teardown:WebFlow[]}[] }
export interface Capabilities {
  tools: { name: string; status: string; version: string | null }[];
  desktop?: { java_ready: boolean; translation: "rules" | "llm" };
}
export interface DeviceObservation {image:string;width:number;height:number;elements:{id:string;text:string;description:string;bounds:number[]}[]}

const query = <T>(action: string, args: Record<string, unknown>) =>
  invokeCommand<T>("maestro_query", { action, ...args });
export const maestro = {
  visualComparison:(id:string)=>query<{baseline:Run;trial:Run;metrics:{model_calls:number;model_seconds:number;reported_tokens:number;token_usage_complete:boolean;actions:number}|null;cases:{case_id:string;baseline_seconds:number|null;trial_seconds:number|null;baseline_state:string;trial_state:string}[]}>("visualComparison",{id}),
  webDiscover:(body:{workbook_id:string;url:string;goal:string;expected:string;browser:string;max_pages:number})=>query<WebDiscovery>("webDiscover",{body}),
  webDiscovery:(id:string)=>query<WebDiscovery>("webDiscovery",{id}),
  webDiscoveryCancel:(id:string)=>query<WebDiscovery>("webDiscoveryCancel",{id}),
  webDiscoveryApply:(id:string,body:{title:string;steps:string[]})=>query<Workbook>("webDiscoveryApply",{id,body}),
  analytics:()=>query<{run_count:number;limit:number;median_seconds:number|null;p95_seconds:number|null;phases:Record<string,number>;generation_count:number;cache_hits:number;rule_hits:number;model_calls:number;model_call_samples:number;reported_tokens:number;token_samples:number;cases:{engine:string;app_id:string;case_id:string;executions:number;passed:number;repaired_passed:number;duration_seconds:number;duration_samples:number}[]}>("analytics",{}),
  inspectDevice:(target:ExecutionTarget)=>query<DeviceObservation>("deviceInspection",{body:target}),
  accounts:()=>query<{alias:string;username:string}[]>("accounts",{}),
  saveAccount:(body:{alias:string;username:string;password:string})=>query<{saved:boolean}>("accountSave",{body}),
  deleteAccount:(id:string)=>query<{deleted:boolean}>("accountDelete",{id}),
  compareWorkbooks:(id:string,previous_id:string)=>query<{changes:{kind:string;id:string;change:"added"|"removed"|"modified";title:string;fields:string[]}[];config_changed:boolean}>("workbookCompare",{id,body:{previous_id}}),
  repairPreflight:(target:ExecutionTarget)=>query<{ready:boolean;reason:string}>("repairPreflight",{body:target}),
  decideRepair:(id:string,item:string,proposal_id:string,approve:boolean)=>query<{accepted:boolean}>("repairDecision",{id,item,body:{proposal_id,approve}}),
  async exportWorkbook(id:string) {
    const path=await save({defaultPath:"maestro-cases.xlsx",filters:[{name:"Excel",extensions:["xlsx"]}]});
    if(path) await invokeCommand<void>("maestro_export_workbook",{workbookId:id,path});
  },
  editor:(id:string)=>query<{rows:{sheet:"Cases"|"Fixtures";row:number;id:string;fields:Record<string,string>}[]}>("editor",{id}),
  editorAction:(id:string,action:"create"|"copy"|"fixture_trial",row?:number)=>query<Workbook>("editorAction",{id,body:{action,row}}),
  editCells:(id:string,edits:{sheet:"Cases"|"Fixtures";row:number;field:string;before:string;after:string}[])=>query<Workbook>("revise",{id,body:{edits}}),
  webPlan:(id:string)=>query<WebPlan>("webPlan",{id}),
  webGenerate: (body:{workbook_id:string;base_url:string;browser:string;headless:boolean;timeout_seconds:number;case_ids:string[]})=>query<WebPlan>("webGenerate",{body}),
  webApprove:(id:string)=>query<WebPlan>("webApprove",{id}),
  webStart:(planId:string)=>invokeCommand<Run>("maestro_web_start",{planId}),
  assistance: (id:string) => query<{suggestions:CaseSuggestion[];issues:ValidationIssue[]}>("assistance",{id}),
  revise: (id:string, edits:(Omit<CaseSuggestion,"kind"> & {after:string})[]) => query<Workbook>("revise",{id,body:{edits}}),
  model: (action: "read" | "save" | "test", update?: {enabled:boolean;url:string;model:string;key:string}) => invokeCommand<{enabled:boolean;url:string;model:string;keySaved:boolean;connected?:boolean}>("maestro_model", {action,update}),
  history: (offset = 0) => query<Run[]>("history", {offset}),
  run: (id: string) => query<Run>("run", { id }),
  generation: (id: string) => query<Generation>("generation", { id }),
  workbook: (id: string) => query<Workbook>("workbook", { id }),
  config: () => invokeCommand<string>("maestro_config"),
  connect: (url: string, save = false, serial?: string | null) =>
    invokeCommand<Capabilities>("maestro_connect", { url, save, serial }),
  async upload() {
    const path = await open({ multiple: false, filters: [{ name: "Excel", extensions: ["xlsx"] }] });
    if (typeof path !== "string") return null;
    return invokeCommand<Workbook>("maestro_upload", { path });
  },
  validation: (id: string) => query<{ valid: boolean; issues: ValidationIssue[] }>("validation", { id }),
  generate: (id: string, mode: ReviewMode, target: ExecutionTarget, caseIds: string[], policy: "strict"|"assisted"|"auto_locator" = "strict") =>
    query<Generation>("generate", { body: { workbook_id: id, mode, execution_target: target, case_ids: caseIds, execution_policy:policy } }),
  flow: (id: string, item: string) => query<FlowDetail>("flow", { id, item }),
  approve: (id: string, flows: string[]) => query<Generation>("approve", { id, body: { flow_ids: flows } }),
  start: (generation: Generation, version: number | null, caseIds: string[], visualTrial?:{baseline_run_id:string;initial_state_confirmed:true;max_steps:number;timeout_seconds:number}) =>
    invokeCommand<Run>("maestro_start", {
      generation: generation.generation_id, serial: generation.execution_target.device_serial,
      appId: generation.execution_target.app_id, version, caseIds, visualTrial,
    }),
  cancel: () => invokeCommand<void>("maestro_cancel"),
  snapshot: () => invokeCommand<RunSession | null>("maestro_snapshot"),
  updates: (callback: (session: RunSession) => void) => listenNative("maestro-run-updated", callback),
  events: (callback: (entry: { runId: string; event: RunEvent }) => void) => listenNative("maestro-event", callback),
  timeline: (id: string) => query<RunEvent[]>("events", { id }),
  case: (id: string, item: string) => query<CaseDetail>("case", { id, item }),
  preview: (runId: string, artifact: string) => invokeCommand<EvidencePreview>("maestro_preview", { runId, artifact }),
  async openReport(runId: string) {
    const path = await save({
      defaultPath: "maestro-report.html",
      filters: [{ name: "HTML", extensions: ["html"] }],
    });
    if (path) await invokeCommand<void>("maestro_open_report", { runId, path });
  },
  async download(runId: string, filename: string, artifact?: string) {
    const path = await save({ defaultPath: filename });
    if (path) await invokeCommand<void>("maestro_download", { runId, artifact, path });
    return path;
  },
};

export const terminalRun = (state: string) =>
  ["VALIDATION_FAILED", "GENERATION_FAILED", "COMPLETED", "COMPLETED_WITH_FAILURES", "CANCELLED", "FAILED"].includes(state);
