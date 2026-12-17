import { MaestroAnalytics } from "./MaestroAnalytics";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppWindow, ClipboardCheck, FileSpreadsheet, RefreshCw, Settings, X } from "lucide-react";
import { useT, errorText } from "@/i18n";
import { toAppError, type AppErrorPayload } from "@/i18n/errors";
import { appDisplayName, filterAppInfo } from "@/lib/appInfo";
import { deviceCacheKey, getDeviceBySerial } from "@/lib/device";
import { maestro, terminalRun, type CaseDetail, type ExecutionTarget, type FlowDetail, type Generation, type ReviewMode, type RunEvent, type RunSession, type ValidationIssue, type Workbook } from "@/lib/maestroTest";
import { getInstalledAppIcons, isTauriRuntime, type AppInfo } from "@/lib/tauri";
import { useDeviceStore } from "@/store/device";
import { useLocaleStore } from "@/store/locale";
import { useUiStore } from "@/store/ui";
import { maestroStateLabel, useMaestroLabels } from "./labels";
import { MAESTRO_CONNECTED, maestroButton, maestroInput, maestroPrimary } from "./MaestroSettings";
import { useMaestroApps } from "./useMaestroApps";
import { MaestroProgress } from "./MaestroProgress";
import { MaestroEvidence } from "./MaestroEvidence";
import { MaestroCaseAssistance } from "./MaestroCaseAssistance";
import { MaestroWebPage } from "./MaestroWebPage";
import { describeCommand } from "./progress";
import { MaestroVisualTrial } from "./MaestroVisualTrial";

const panels = "grid min-w-0 gap-3 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.6fr)]";
const listRow = "flex w-full items-center justify-between gap-2 border-b border-rule2 px-3 py-2.5 text-left text-sm last:border-b-0 hover:bg-hover aria-pressed:bg-hover";
const pre = "overflow-auto whitespace-pre-wrap break-all border border-rule bg-background p-3 font-mono text-xs";

function Panel({ title, children, meta }: { title: string; children: ReactNode; meta?: ReactNode }) {
  return <section className="min-w-0 border border-rule bg-surface2">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-surface px-3 py-2.5">
      <h2 className="font-semibold">{title}</h2>{meta}
    </header>
    {children}
  </section>;
}

function AppIdentity({ item, icon }: { item: AppInfo; icon?: string }) {
  return <span className="flex min-w-0 items-center gap-2.5">
    {icon || item.icon ? <img alt="" className="size-8 shrink-0 object-contain" src={icon || item.icon} /> :
      <span className="grid size-8 shrink-0 place-items-center border border-rule bg-surface"><AppWindow size={16} /></span>}
    <span className="min-w-0">
      <strong className="block break-all">{appDisplayName(item)}</strong>
      <span className="break-all font-mono text-xs text-ink2">{item.packageName}{item.versionName && ` · v${item.versionName}`}</span>
    </span>
  </span>;
}

function AppPicker({ serial, apps, selected, excel, generated, onChange, onClose }: {
  serial: string;
  apps: AppInfo[];
  selected: string | null;
  excel: string | null;
  generated: boolean;
  onChange: (target: AppInfo) => void;
  onClose: () => void;
}) {
  const p = useMaestroLabels();
  const element = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState(selected);
  const [confirming, setConfirming] = useState(false);
  const [icons, setIcons] = useState<Record<string, string>>({});
  const [limit, setLimit] = useState(40);
  const matches = filterAppInfo(apps, query);
  const visible = matches.slice(0, limit);
  const draftApp = apps.find(item => item.packageName === draft);
  const visibleDraft = visible.some(item => item.packageName === draft);
  const iconKey = visible.filter(item => !item.icon).map(item => item.packageName).join(" ");

  useEffect(() => { element.current?.showModal(); }, []);
  useEffect(() => {
    let active = true;
    if (iconKey) void getInstalledAppIcons(serial, iconKey.split(" ")).then(entries => {
      if (active) setIcons(previous => ({ ...previous, ...Object.fromEntries(entries.map(entry => [entry.packageName, entry.icon])) }));
    }).catch(() => {});
    return () => { active = false; };
  }, [serial, iconKey]);

  function apply() {
    if (!draftApp) return;
    if (!confirming && draft !== selected && (generated || (excel && draft !== excel))) {
      setConfirming(true);
      return;
    }
    onChange(draftApp);
  }

  return <dialog ref={element} onClose={onClose} aria-labelledby="maestro-picker-title"
    className="m-auto max-h-[85vh] w-[min(35rem,92vw)] overflow-auto border border-rule bg-background p-4 text-ink backdrop:bg-black/40">
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 id="maestro-picker-title" className="font-semibold">{confirming ? p.appConfirm : p.chooseApp}</h2>
      <button type="button" aria-label={p.close} onClick={onClose} className={maestroButton}><X size={15} /></button>
    </div>
    {confirming ? <div className="space-y-3 text-sm">
      {excel && <p>{p.sourceApp} <code className="break-all">{excel}</code></p>}
      <p>{p.newApp} <code className="break-all">{draft}</code></p><p className="text-ink2">{p.overrideHint}</p>
    </div> : <>
      <p className="mb-2 font-mono text-xs text-ink2">{serial}</p>
      <input className={maestroInput} type="search" aria-label={p.search} placeholder={p.search} value={query}
        onChange={event => { setQuery(event.target.value); setLimit(40); }} />
      <div className="mt-2 max-h-[45vh] overflow-auto border border-rule">
        {visible.map(item => <label key={item.packageName} className="flex items-center gap-2 border-b border-rule2 px-3 py-2 last:border-0 has-checked:bg-hover">
          <input type="radio" name="maestro-target-app" checked={draft === item.packageName} onChange={() => setDraft(item.packageName)} />
          <AppIdentity item={item} icon={icons[item.packageName]} />
          {item.packageName === excel && <span className="ml-auto shrink-0 text-xs text-ok">{p.fromExcel}</span>}
        </label>)}
        {!matches.length && <p className="p-3 text-sm text-ink2">{p.noApps}</p>}
        {matches.length > limit && <button type="button" className={maestroButton} onClick={() => setLimit(limit + 40)}>+40</button>}
      </div>
    </>}
    <div className="mt-3 flex flex-wrap justify-end gap-2">
      <button type="button" className={maestroButton} onClick={() => confirming ? setConfirming(false) : onClose()}>{confirming ? p.chooseAgain : p.cancel}</button>
      <button type="button" className={maestroPrimary} disabled={!draftApp || (!confirming && !visibleDraft)} onClick={apply}>{confirming ? p.confirm : p.chooseApp}</button>
    </div>
  </dialog>;
}

export function MaestroTestPage({ active }: { active: boolean }) {
  const p = useMaestroLabels();
  const t = useT();
  const chinese = useLocaleStore(state => state.locale) === "zh-CN";
  const openSettings = useUiStore(state => state.openSettings);
  const selectedDevice = useDeviceStore(state => state.selectedDevice);
  const device = useDeviceStore(state => getDeviceBySerial(state.devices, selectedDevice));
  const native = isTauriRuntime();
  const serial = device?.state === "device" ? device.serial : null;
  const [stage, setStage] = useState(0);
  const [platform, setPlatform] = useState<"android"|"web">("android");
  const [workbook, setWorkbook] = useState<Workbook | null>(null);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [valid, setValid] = useState(false);
  const [caseId, setCaseId] = useState("");
  const [selectedCases, setSelectedCases] = useState<string[]>([]);
  const [history, setHistory] = useState<import("@/lib/maestroTest").Run[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [moreHistory, setMoreHistory] = useState(false);
  const [comparison, setComparison] = useState<import("@/lib/maestroTest").Run | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [pickerSerial, setPickerSerial] = useState<string | null>(null);
  const [useInstalled, setUseInstalled] = useState(false);
  const [revision, setRevision] = useState(0);
  const [connected, setConnected] = useState(false);
  const [checkingService, setCheckingService] = useState(false);
  const [importChanges,setImportChanges]=useState<Awaited<ReturnType<typeof maestro.compareWorkbooks>>|null>(null);
  const [repairReadiness,setRepairReadiness]=useState("");
  const [policy, setPolicy] = useState<"strict"|"assisted"|"auto_locator">("assisted");
  const [mode, setMode] = useState<ReviewMode>("review");
  const [generation, setGeneration] = useState<Generation | null>(null);
  const [flowId, setFlowId] = useState("");
  const [flow, setFlow] = useState<{ id: string; detail: FlowDetail } | null>(null);
  const [session, setSession] = useState<RunSession | null>(null);
  const [events, setEvents] = useState<{ runId: string; items: RunEvent[] } | null>(null);
  const [runCaseId, setRunCaseId] = useState("");
  const [caseDetail, setCaseDetail] = useState<{ runId: string; id: string; detail: CaseDetail } | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<AppErrorPayload | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [now, setNow] = useState(Date.now);
  const stopDialog = useRef<HTMLDialogElement>(null);
  const serialRef = useRef(serial);
  serialRef.current = serial;
  const draft = workbook?.desktop;
  const excelApp = draft?.app_id ?? null;
  const target = chosen ?? excelApp;
  const inventory = useMaestroApps(active && workbook && native ? serial : null, device ? deviceCacheKey(device) : "", revision);
  const installed = inventory.apps.find(item => item.packageName === target);
  const pendingRun = !!session && !session.released;
  const run = session?.run;
  const runId = run?.run_id;
  useEffect(()=>{if(run?.engine==="playwright")setPlatform("web");},[runId]);
  const workbookCase = draft?.cases.find(item => item.case_id === caseId);
  const selectedFlow = generation?.flows.find(item => item.flow_id === flowId);
  const preview = flow?.id === flowId ? flow.detail : null;
  const runEvidence = caseDetail?.id === runCaseId && caseDetail.runId === runId ? caseDetail.detail : null;
  const readyApp = !!(valid && serial && installed && inventory.state === "ready" &&
    (!draft?.has_apk || useInstalled));
  const generatedVersion = generation?.execution_target.version_code;
  const versionChanged = !!(generatedVersion && installed?.versionCode && generatedVersion !== installed.versionCode);
  const readyScript = readyApp && generation?.status === "ready" && generation.execution_target.device_serial === serial
    && generation.execution_target.app_id === target && !versionChanged;
  const runIsTerminal = !!run && terminalRun(run.state);
  const elapsed = run?.started_at
    ? Math.max(0, Math.floor(((run.ended_at ? Date.parse(run.ended_at) : now) - Date.parse(run.started_at)) / 1000))
    : null;
  const activeTarget = run?.device_id ?? run?.execution_target?.device_serial;
  const visibleEvents = events && events.runId === runId ? events.items : [];
  const latestDecision = visibleEvents.reduce<RunEvent | null>((latest,event) => event.type === "repair.proposed" || event.type === "repair.decided" ? event : latest,null);
  const awaitingDecision = !runIsTerminal && latestDecision?.type === "repair.proposed" ? latestDecision : null;
  const evidenceRevision = visibleEvents.reduce((latest,event)=>event.entity_id===runCaseId && (event.type === "attempt.finished" || event.type?.startsWith("repair.")) ? Math.max(latest,event.sequence):latest,0);

  useEffect(() => {
    if (!active || !native) return;
    let current = true;
    let checking = false;
    const check = () => {
      if (checking) return;
      checking = true;
      setCheckingService(true);
      void maestro.config().then(url => maestro.connect(url, false, serialRef.current))
        .then(() => { if (current) setConnected(true); })
        .catch(() => { if (current) setConnected(false); })
        .finally(() => {
          checking = false;
          if (current) setCheckingService(false);
        });
    };
    check();
    window.addEventListener(MAESTRO_CONNECTED, check);
    window.addEventListener("focus", check);
    return () => {
      current = false;
      window.removeEventListener(MAESTRO_CONNECTED, check);
      window.removeEventListener("focus", check);
    };
  }, [active, native]);

  useEffect(() => {
    if (!native) return;
    let current = true;
    let updateSeen = false;
    const onUpdate = maestro.updates(next => {
      if (!current) return;
      if (!updateSeen) setStage(previous => previous === 0 && !next.released ? 2 : previous);
      updateSeen = true;
      setSession(next);
    });
    const onEvent = maestro.events(({ runId, event }) => {
      if (!current) return;
      setEvents(previous => {
        const items = previous?.runId === runId ? previous.items : [];
        if ((items[items.length - 1]?.sequence ?? 0) >= event.sequence) return previous;
        return { runId, items: [...items, event].slice(-120) };
      });
    });
    void onUpdate.then(() => maestro.snapshot()).then(snapshot => {
      if (!current || updateSeen || !snapshot) return;
      setSession(snapshot);
      if (snapshot.run || !snapshot.released) setStage(snapshot.released ? 3 : 2);
    }).catch(() => {});
    return () => {
      current = false;
      void onUpdate.then(stop => stop()).catch(() => {});
      void onEvent.then(stop => stop()).catch(() => {});
    };
  }, [native]);

  useEffect(() => {
    if (!generation || !flowId) return;
    let current = true;
    void maestro.flow(generation.generation_id, flowId).then(detail => {
      if (current) setFlow({ id: flowId, detail });
    }).catch(failure => { if (current) setError(toAppError(failure)); });
    return () => { current = false; };
  }, [generation, flowId]);

  useEffect(() => {
    if (!runId || !runCaseId) return;
    let current = true;
    void maestro.case(runId, runCaseId).then(detail => { if (current) setCaseDetail({ runId, id: runCaseId, detail }); })
      .catch(failure => { if (current) setError(toAppError(failure)); });
    return () => { current = false; };
  }, [runId, runCaseId, runIsTerminal, run?.case_states?.[runCaseId], evidenceRevision]);

  useEffect(() => {
    if (!runId) return;
    let current = true;
    void maestro.timeline(runId).then(recent => {
      if (!current) return;
      setEvents(previous => {
        const existing = previous?.runId === runId ? previous.items : [];
        const unique = new Map([...recent, ...existing].map(event => [event.sequence, event]));
        return { runId, items: [...unique.values()].sort((a, b) => a.sequence - b.sequence).slice(-120) };
      });
    }).catch(() => {});
    return () => { current = false; };
  }, [runId, runIsTerminal]);

  useEffect(() => { if (confirmStop) stopDialog.current?.showModal(); }, [confirmStop]);
  useEffect(() => { setPickerSerial(null); }, [serial]);
  useEffect(() => {
    if (!active || !pendingRun) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, pendingRun]);

  async function perform(label: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(label);
    setError(null);
    try { await action(); }
    catch (failure) { setError(toAppError(failure)); }
    finally { setBusy(""); }
  }

  function clearGeneration() {
    setGeneration(null);
    setFlowId("");
    setFlow(null);
  }

  function importWorkbook() {
    return perform(p.busy, async () => {
      const result = await maestro.upload();
      if (!result) return;
      setImportChanges(workbook ? await maestro.compareWorkbooks(result.workbook_id,workbook.workbook_id) : null);
      setSession(previous => previous?.released ? null : previous);
      clearGeneration();
      setWorkbook(result);
      setValid(false);
      setIssues([]);
      setChosen(null);
      setUseInstalled(false);
      setCaseId(result.desktop?.cases[0]?.case_id ?? "");
      setSelectedCases(result.desktop?.cases.map(item => item.case_id) ?? []);
      setStage(0);
      const validation = await maestro.validation(result.workbook_id);
      setValid(validation.valid && !!result.desktop);
      setIssues(validation.issues);
    });
  }

  function generate() {
    if (!readyApp || !workbook || !serial || !installed || !selectedCases.length) return;
    const payload: ExecutionTarget = {
      device_serial: serial, app_id: installed.packageName,
      app_choice: !excelApp ? "desktop_selection" : excelApp === target ? "excel_match" : "confirmed_override",
      apk_policy: "use_installed", confirm_installed: useInstalled, version_code: installed.versionCode || null,
    };
    void perform(p.generating, async () => {
      clearGeneration();
      if(policy!=="strict") {
        const readiness=await maestro.repairPreflight(payload);
        setRepairReadiness(readiness.reason);
        if(!readiness.ready) throw new Error(readiness.reason);
      }
      const result = await maestro.generate(workbook.workbook_id, mode, payload, selectedCases, policy);
      if (serialRef.current !== payload.device_serial) return;
      setGeneration(result);
      setFlowId(result.flows.find(item => item.warning_count)?.flow_id ?? result.flows[0]?.flow_id ?? "");
    });
  }

  function approve(ids: string[]) {
    if (!generation || !ids.length) return;
    void perform(p.busy, async () => setGeneration(await maestro.approve(generation.generation_id, ids)));
  }

  function start(caseIds = selectedCases, visualTrial?:{baseline_run_id:string;initial_state_confirmed:true;max_steps:number;timeout_seconds:number}) {
    if (!readyScript || !generation || !installed || pendingRun) return;
    void perform(p.busy, async () => {
      setCaseDetail(null);
      setRunCaseId("");
      setComparison(null);
      setStage(2);
      try {
        const started = await maestro.start(generation, installed.versionCode || null, caseIds, visualTrial);
        setSession(current => current?.run?.run_id === started.run_id ? current : { run: started, released: false });
      } catch (failure) {
        const snapshot = await maestro.snapshot().catch(() => null);
        if (snapshot) setSession(snapshot);
        throw failure;
      }
    });
  }

  function loadHistory() {
    void perform(p.busy, async () => { const items=await maestro.history();setHistory(items);setMoreHistory(items.length===50);setShowHistory(true); });
  }

  function reuseRun(previous: import("@/lib/maestroTest").Run) {
    void perform(p.busy, async () => {
      const source = await maestro.workbook(previous.workbook_id);
      const scripts = await maestro.generation(previous.generation_id);
      setWorkbook(source); setGeneration(scripts); setChosen(scripts.execution_target.app_id);
      setPolicy(scripts.execution_policy ?? "strict");
      setSelectedCases(previous.selected_case_ids); setValid(true); setUseInstalled(true);
      setFlow(null); setFlowId(scripts.flows[0]?.flow_id ?? "");
      setSession(null); setRunCaseId(""); setCaseDetail(null); setEvents(null); setComparison(null);
      setStage(2); setShowHistory(false);
    });
  }

  const chooseApp = <button type="button" className={maestroButton} disabled={!serial || !!busy || pendingRun || inventory.state !== "ready"}
    onClick={() => setPickerSerial(serial)}><AppWindow size={15} />{target ? p.replaceApp : p.chooseApp}</button>;
  const targetPanel = <Panel title={p.target} meta={<div className="flex gap-2">{chooseApp}
    <button type="button" className={maestroButton} title={p.refresh} aria-label={p.refresh} disabled={!serial || !!busy || pendingRun}
      onClick={() => setRevision(revision + 1)}><RefreshCw size={15} /></button></div>}>
    <div className="space-y-2 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {installed ? <AppIdentity item={installed} /> : <code className="break-all">{target || p.chooseApp}</code>}
        {target && <span className="text-xs text-ink2">{target === excelApp ? p.fromExcel : excelApp ? p.override : p.selection}
          {inventory.state === "ready" && installed && <span className="ml-2 text-ok">{p.installed}</span>}</span>}
      </div>
      {!serial ? <p className="text-warn">{p.offline}</p> :
        inventory.state === "loading" ? <p className="text-ink2">{p.loadingApps}</p> :
        inventory.state === "error" ? <p role="alert" className="text-warn">{p.appListError}</p> :
        target && !installed ? <p role="alert" className="text-warn">{p.missing}</p> : null}
      {versionChanged && <p role="alert" className="text-warn">{p.versionChanged}</p>}
      {chosen && excelApp && chosen !== excelApp && <p className="text-ink2">{p.sourceApp} · <code>{excelApp}</code></p>}
      {draft?.has_apk && <label className="flex items-start gap-2">
        <input type="checkbox" checked={useInstalled} disabled={!!busy || pendingRun} onChange={event => { setUseInstalled(event.target.checked); clearGeneration(); }} />
        <span>{p.useInstalled}<span className="block text-ink2">{p.apkHint}</span></span>
      </label>}
    </div>
  </Panel>;

  return <div className="h-full min-h-0 overflow-auto">
    <div className="mx-auto max-w-6xl space-y-3 p-3 sm:p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-2xl font-semibold">{p.title}</h1>
        <button className={maestroButton} type="button" onClick={() => openSettings("maestrotest")}>
          <Settings size={15} />{connected ? p.connected : checkingService ? p.check : p.disconnected}
        </button>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex gap-2">{(["android","web"] as const).map(value=><button type="button" key={value} className={`${maestroButton} aria-pressed:bg-hover aria-pressed:font-semibold`} aria-pressed={platform===value} disabled={!!busy} onClick={()=>setPlatform(value)}>{value==="android"?p.androidMode:p.webMode}</button>)}</div><div className="flex flex-wrap gap-2">{platform === "android" && <button type="button" className={maestroButton} disabled={!!busy || pendingRun} onClick={loadHistory}>{p.history}</button>}<MaestroAnalytics disabled={!native || !!busy || pendingRun}/></div></div>
      {platform==="web"?<MaestroWebPage session={session} events={visibleEvents} now={now} onSession={setSession} onAuthoringBusy={value=>setBusy(value?p.busy:"")}/>:<>
      {showHistory && <Panel title={p.history} meta={<button type="button" className={maestroButton} onClick={() => setShowHistory(false)}>{p.close}</button>}>
        {!history.length && <p className="p-3">{p.noHistory}</p>}
        {history.map(item => <div key={item.run_id} className="flex flex-wrap items-center gap-3 border-b border-rule p-3 text-sm">
          <span>{new Date(item.created_at).toLocaleString()} · {item.app_id} · {item.engine === "vision" ? p.visualTag:item.engine === "playwright"?"PC Web":"Maestro"} · {maestroStateLabel(item.state, chinese)}</span>
          <button type="button" className={maestroButton} disabled={pendingRun || !!busy} onClick={() => {
            setSession({run:item,released:true}); setRunCaseId(""); setCaseDetail(null); setStage(3);
          }}>{p.results}</button>
          <button type="button" className={maestroButton} disabled={pendingRun || !!busy || !item.execution_target} onClick={() => reuseRun(item)}>{p.reuse}</button>
          {run && item.run_id !== run.run_id && item.app_id === run.app_id && <button type="button" className={maestroButton} onClick={() => setComparison(item)}>{p.compare}</button>}
        </div>)}
        {moreHistory && <button type="button" className={`${maestroButton} m-3`} disabled={!!busy || pendingRun} onClick={()=>void perform(p.busy,async()=>{
          const items=await maestro.history(history.length);setHistory([...history,...items]);setMoreHistory(items.length===50);
        })}>{p.historyMore}</button>}
      </Panel>}
      <nav aria-label={p.title} className="grid grid-cols-2 border border-rule bg-surface md:grid-cols-4">
        {p.steps.map((label, index) => <button type="button" key={label} aria-current={stage === index ? "step" : undefined}
          disabled={(index === 1 && !readyApp) || (index === 2 && !readyScript && !session) || (index === 3 && !run)}
          onClick={() => setStage(index)} className="min-h-10 border-b-2 border-transparent px-3 text-left text-sm hover:bg-hover aria-[current=step]:border-ink aria-[current=step]:bg-surface2 aria-[current=step]:font-semibold disabled:opacity-45">
          {label}
        </button>)}
      </nav>
      {error && <p role="alert" className="break-words border-l-2 border-err bg-err-band p-3 text-sm text-err">
        {errorText(error, t)} {error.detail}
      </p>}
      {stage === 0 && <>
        <Panel title={workbook?.source_filename ?? p.chooseExcel} meta={<button type="button" className={maestroButton}
          disabled={!native || !!busy || pendingRun} onClick={() => void importWorkbook()}>
          <FileSpreadsheet size={15} />{busy || (workbook ? p.replaceExcel : p.chooseExcel)}
        </button>}>
          <div className="p-3 text-sm">
            <p className="text-ink2">{native ? p.fileHint : p.nativeOnly}</p>
            {workbook && !busy && <p className={valid ? "text-ok" : "text-err"}>
              {valid ? p.valid : p.invalid} · {p.cases} {workbook.counts.enabled_cases} · {p.fixtures} {workbook.counts.enabled_fixtures}
            </p>}
            {!!issues.length && <ul className="mt-2 space-y-1">{issues.map((issue, index) => <li key={index}
              className={issue.severity === "error" ? "text-err" : "text-warn"}>
              {[issue.sheet, issue.row, issue.column].filter(Boolean).join(" · ")} · {issue.message}
            </li>)}</ul>}
          </div>
        </Panel>
        {importChanges && <Panel title={p.importChanges}><div className="space-y-2 p-3 text-sm">
          {!importChanges.changes.length && <p>{p.importNoChanges}</p>}
          {importChanges.config_changed && <p>{p.importConfigChanged}</p>}
          {importChanges.changes.map(item=><p key={`${item.kind}-${item.id}`}>{p.importChangeTypes[item.change]} · {item.title} · {item.id}</p>)}
        </div></Panel>}
        {workbook && <MaestroCaseAssistance workbook={workbook} inspectionTarget={serial && installed ? {device_serial:serial,app_id:installed.packageName,app_choice:"desktop_selection",apk_policy:"use_installed",confirm_installed:true,version_code:installed.versionCode||null}:undefined} disabled={!!busy || pendingRun} onBusy={value=>setBusy(value?p.busy:"")} onApplied={async value => {
          clearGeneration();setValid(false);setWorkbook(value);setChosen(null);setSelectedCases(value.desktop?.cases.map(item=>item.case_id)??[]);
          setCaseId(value.desktop?.cases[0]?.case_id??"");
          const validation = await maestro.validation(value.workbook_id);setValid(validation.valid&&!!value.desktop);setIssues(validation.issues);
        }}/>}
        {valid && <>
          {targetPanel}
          <div className={panels}>
            <Panel title={p.selectCases} meta={<button type="button" className={maestroButton} disabled={pendingRun || !!busy} onClick={()=>{setSelectedCases(draft?.cases.map(item=>item.case_id)??[]);clearGeneration();}}>{p.selectAll}</button>}>
              <div className="max-h-96 overflow-auto">{draft?.cases.map(item=><div key={item.case_id} className="flex items-center gap-2 border-b border-rule2 pl-3 last:border-0">
                <input type="checkbox" aria-label={`${p.selectCases} · ${item.title}`} disabled={pendingRun || !!busy} checked={selectedCases.includes(item.case_id)} onChange={event=>{
                  setSelectedCases(previous=>event.target.checked?[...previous,item.case_id]:previous.filter(id=>id!==item.case_id));clearGeneration();
                }}/><button type="button" className={listRow} aria-pressed={caseId===item.case_id} onClick={()=>setCaseId(item.case_id)}>
                  <span>{item.title}</span><code className="text-xs text-ink2">{item.case_id}</code></button></div>)}</div>
            </Panel>
            <Panel title={p.caseDetail}><div className="space-y-2 p-3 text-sm">{workbookCase ? <>
              <strong>{workbookCase.title}</strong>
              <ol className="list-decimal space-y-1 pl-5">{workbookCase.steps.map(step => <li key={step.ordinal}>{step.text}</li>)}</ol>
              <strong>{p.expected}</strong><ol className="list-decimal space-y-1 pl-5">{workbookCase.expected_results.map(step => <li key={step.ordinal}>{step.text}</li>)}</ol>
              {!!workbook?.fixture_plans[workbookCase.case_id]?.length && <><strong>{p.fixtureOrder}</strong>
                <ol className="list-decimal pl-5">{workbook.fixture_plans[workbookCase.case_id].map(id => {
                  const fixture = draft?.fixtures.find(item => item.fixture_id === id);
                  return <li key={id}>{fixture ? `${fixture.phase === "setup" ? p.setup : p.teardown} · ${fixture.title}` : id}</li>;
                })}</ol></>}
            </> : p.selectCase}</div></Panel>
          </div>
          <div className="flex justify-end"><button type="button" className={maestroPrimary} disabled={!readyApp || !!busy}
            onClick={() => setStage(1)}>{p.next} · {p.steps[1]}</button></div>
        </>}
      </>}
      {stage === 1 && <>
        {targetPanel}
        <details className="border border-rule bg-surface2 p-3 text-sm"><summary className="cursor-pointer">{p.executionOptions}</summary>
        <label className="mt-3 block">{p.executionPolicy}
          <select className="ml-3 border border-rule bg-background p-2" value={policy} disabled={!!busy || pendingRun} onChange={event=>{setPolicy(event.target.value as "strict"|"assisted"|"auto_locator");setRepairReadiness("");clearGeneration();}}>
            <option value="strict">{p.strictPolicy}</option><option value="assisted">{p.assistedPolicy}</option><option value="auto_locator">{p.autoPolicy}</option>
          </select><p className="mt-2 text-ink2">{p.policyHint}</p>
        </label>
          <fieldset className="mt-3 flex flex-wrap gap-3" disabled={!!busy || pendingRun}>
            {(["review", "unattended"] as const).map(value => <label key={value} className="flex items-center gap-2">
              <input type="radio" name="maestro-review-mode" checked={mode === value} onChange={() => { setMode(value); clearGeneration(); }} />
              {p[value]}
            </label>)}
          </fieldset>
        </details>
        {repairReadiness && <p role="status" className="text-sm">{repairReadiness}</p>}
        <div className="flex justify-end">
          <button type="button" className={maestroPrimary} disabled={!readyApp || !selectedCases.length || !!busy || pendingRun} onClick={generate}>{busy || p.generate}</button>
        </div>
        {generation && <>
          <p className="text-sm text-ink2">{p.generationMetrics(generation.duration_seconds ?? 0, generation.cache_hits ?? 0)}</p>
          {generation.terminal_reason && <p className="text-sm text-warn">{generation.terminal_reason}</p>}
          <div className={panels}>
            <Panel title={p.steps[1]} meta={<span className="font-mono text-xs">{generation.approved_flow_count} / {generation.flow_count}</span>}>
              <div className="max-h-96 overflow-auto">{generation.flows.map(item => <button type="button" className={listRow} key={item.flow_id}
                aria-pressed={flowId === item.flow_id} onClick={() => { if (flowId !== item.flow_id) { setFlow(null); setFlowId(item.flow_id); } }}>
                <span>{item.name}<span className="block font-mono text-xs text-ink2">{item.flow_id} · {item.flow_kind === "case" ? p.cases : p.fixtures}</span></span>
                <span className={item.approved ? "text-ok" : "text-warn"}>{item.approved ? p.approved : item.syntax_valid ? p.reviewRequired : p.syntaxFail}</span>
              </button>)}</div>
            </Panel>
            <Panel title={p.readableScript}><div className="space-y-3 p-3 text-sm">{preview && selectedFlow ? <>
              <p className={selectedFlow.syntax_valid ? "text-ok" : "text-err"}>{selectedFlow.syntax_valid ? p.syntaxOk : p.syntaxFail}</p>
              {preview.warnings.map((warning, index) => <p key={index} className="text-warn">{warning}</p>)}
              <ol className="divide-y divide-rule">{preview.mappings.map((item,index)=><li key={index} className="space-y-1 py-2">
                <p className="text-xs text-ink2">{p.webSource(item.source_field,item.source_ordinal)} · {describeCommand(item.command_type,p)}</p>
                <p className="whitespace-pre-wrap">{item.source_text}</p></li>)}</ol>
              <details><summary className="cursor-pointer">{p.scriptTechnical}</summary>
                <pre className={`${pre} mt-2 max-h-60`}>{preview.yaml}</pre>
                <details><summary>IR</summary><pre className={`${pre} max-h-48`}>{JSON.stringify(preview.ir, null, 2)}</pre></details>
              </details>
              {preview.syntax_output && <details><summary>Maestro CLI</summary><pre className={`${pre} max-h-48`}>{preview.syntax_output}</pre></details>}
              <button type="button" className={maestroButton} disabled={!!busy || pendingRun || selectedFlow.approved || !selectedFlow.syntax_valid}
                onClick={() => approve([selectedFlow.flow_id])}>{p.approve}</button>
            </> : <p className="text-ink2">{p.scriptEmpty}</p>}</div></Panel>
          </div>
          <div className="flex flex-wrap justify-between gap-2">
            <button type="button" className={maestroButton} disabled={!!busy || pendingRun || !generation.flows.some(item => item.syntax_valid && !item.approved && !item.warning_count)}
              onClick={() => approve(generation.flows.filter(item => item.syntax_valid && !item.approved && !item.warning_count).map(item => item.flow_id))}>{p.approveSafe}</button>
            <button type="button" className={maestroPrimary} disabled={!readyScript || !!busy} onClick={() => setStage(2)}>{p.next} · {p.steps[2]}</button>
          </div>
        </>}
      </>}
      {stage === 2 && <>
        {awaitingDecision && <div role="status" className="flex flex-wrap items-center justify-between gap-3 border-l-2 border-warn bg-surface2 p-4 text-sm">
          <p>{p.repairAttention}</p><button type="button" className={maestroPrimary} onClick={()=>{setRunCaseId(awaitingDecision.entity_id ?? "");setStage(3);}}>{p.repairOpen}</button>
        </div>}
        <Panel title={run ? maestroStateLabel(run.state, chinese) : pendingRun ? p.waiting : p.steps[2]}
          meta={pendingRun ? <button type="button" className={maestroButton} disabled={!!busy || !!run?.cancel_requested || runIsTerminal}
            onClick={() => setConfirmStop(true)}>{run?.cancel_requested ? p.stopping : p.stop}</button> :
            <button type="button" className={maestroPrimary} disabled={!readyScript || !selectedCases.length || !!busy} onClick={() => start()}>{p.start}</button>}>
          <div className="space-y-2 p-3 text-sm">
            <p className="break-all font-mono text-xs">{activeTarget ?? generation?.execution_target.device_serial} · {run?.app_id ?? generation?.execution_target.app_id}{elapsed !== null && ` · ${elapsed}s`}</p>
            {run?.engine === "vision" && <p>{p.visualTag} · {p.visualModelJudgement}</p>}
            {!pendingRun && !run && draft?.clear_state && <p className="text-warn">{p.sideEffect}</p>}
            {!pendingRun && versionChanged && <p role="alert" className="text-warn">{p.versionChanged}</p>}
            {activeTarget && serial !== activeTarget && <p className="text-warn">{p.logcatElsewhere}</p>}
            {session?.disconnected && <p role="status" className="text-warn">{p.reconnect}</p>}
            {pendingRun && runIsTerminal && <p role="status">{p.release}</p>}
            {run && <p>{p.cases} {run.selected_case_ids.length} · {Object.entries(run.case_counts).map(([state, count]) =>
              `${maestroStateLabel(state, chinese)} ${count}`).join(" · ")}</p>}
            {run?.terminal_reason && <p>{run.terminal_reason}</p>}
          </div>
        </Panel>
        {run && <Panel title={p.cases}>
          <ul className="max-h-72 overflow-auto">{run.selected_case_ids.map(id =>
            <li key={id} className="flex justify-between gap-2 border-b border-rule2 px-3 py-2 text-sm last:border-0">
              <span>{draft?.cases.find(item => item.case_id === id)?.title ?? id}</span>
              <span>{maestroStateLabel(run.case_states?.[id] ?? "PENDING", chinese)}</span>
            </li>)}</ul>
        </Panel>}
        {run && <Panel title={p.currentProgress}><MaestroProgress run={run} events={visibleEvents} now={now} disconnected={!!session?.disconnected} /></Panel>}
      </>}
      {stage === 3 && (run ? <>
        {runIsTerminal && <MaestroVisualTrial run={run} disabled={pendingRun || !!busy || !readyScript || generation?.generation_id !== run.generation_id} onStart={trial=>start(run.selected_case_ids,trial)}/>}
        {comparison && <Panel title={p.compare} meta={<button type="button" className={maestroButton} onClick={() => setComparison(null)}>{p.close}</button>}>
          <p className="p-3 text-xs text-ink2">{comparison.run_id} → {run.run_id}</p>
          {run.selected_case_ids.filter(id => id in comparison.case_states).map(id => <p key={id} className="px-3 pb-2 text-sm">{draft?.cases.find(item => item.case_id === id)?.title ?? id} · {maestroStateLabel(comparison.case_states[id], chinese)} → {maestroStateLabel(run.case_states[id], chinese)}</p>)}
        </Panel>}
        {run.engine !== "vision" && generation?.generation_id === run.generation_id && readyScript && <button type="button" className={maestroButton} disabled={!!busy || pendingRun || !run.selected_case_ids.some(id => run.case_states[id] !== "PASSED")} onClick={() => start(run.selected_case_ids.filter(id => run.case_states[id] !== "PASSED"))}>{p.rerunFailed}</button>}
        <Panel title={maestroStateLabel(run.state, chinese)} meta={<div className="flex flex-wrap gap-2">
          {run.html_report_artifact_id && <button type="button" className={maestroButton} disabled={!!busy} onClick={() =>
            void perform(p.busy, () => maestro.openReport(run.run_id))}>{p.report}</button>}
          {run.result_workbook_available && <button type="button" className={maestroPrimary} disabled={!!busy} onClick={() =>
            void perform(p.busy, async () => { await maestro.download(run.run_id, "result.xlsx"); })}>{p.download}</button>}
        </div>}><div className="space-y-1 p-3 text-sm">
          <p className="break-all font-mono text-xs">{activeTarget} · {run.app_id} · {run.run_id}</p>
          {run.execution_target?.version_code && <p>versionCode · {run.execution_target.version_code}</p>}
          <p>{p.export} · {run.export_status === "completed" ? p.exportDone : run.export_status === "failed" ? p.exportFailed : run.export_status === "pending" ? p.exportPending : "—"}</p>
          {run.export_error && <p className="text-err">{run.export_error}</p>}
          {run.terminal_reason && <p>{run.terminal_reason}</p>}
        </div></Panel>
        <div className={panels}>
          <Panel title={p.results}>{run.selected_case_ids.map(id => <button type="button" className={listRow}
            key={id} aria-pressed={runCaseId === id} onClick={() => setRunCaseId(id)}>
            <span>{draft?.cases.find(item => item.case_id === id)?.title ?? id}</span>
            <span>{maestroStateLabel(run.case_states?.[id] ?? "PENDING", chinese)}</span>
          </button>)}</Panel>
          <Panel title={p.evidence}><div className="p-3 text-sm">{runEvidence ? <MaestroEvidence runId={run.run_id} caseId={runCaseId} detail={runEvidence} /> : p.noDetail}</div></Panel>
        </div>
      </> : <Panel title={p.steps[3]}><p className="p-3 text-sm"><ClipboardCheck className="mr-2 inline" size={15} />{p.noRun}</p></Panel>)}
      </>}
    </div>
    {pickerSerial && pickerSerial === serial && <AppPicker serial={pickerSerial} apps={inventory.apps} selected={target}
      excel={excelApp} generated={!!generation} onClose={() => setPickerSerial(null)}
      onChange={item => { if (item.packageName !== target) clearGeneration(); setChosen(item.packageName); setPickerSerial(null); }} />}
    {confirmStop && <dialog ref={stopDialog} onClose={() => setConfirmStop(false)} aria-label={p.stop}
      className="m-auto max-w-[90vw] space-y-3 border border-rule bg-background p-4 text-ink backdrop:bg-black/40">
      <p>{p.stopHint}</p><div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={maestroButton} onClick={() => setConfirmStop(false)}>{p.cancel}</button>
        <button type="button" className={maestroPrimary} onClick={() => {
          setConfirmStop(false); void perform(p.stopping, async () => { await maestro.cancel(); });
        }}>{p.stop}</button>
      </div>
    </dialog>}
  </div>;
}
