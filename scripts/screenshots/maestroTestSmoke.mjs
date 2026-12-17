import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";

const server = await preview({ preview: { host: "127.0.0.1", port: 5199, strictPort: true } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const mock = await readFile(new URL("./mock-tauri.js", import.meta.url), "utf8");
  await page.addInitScript({ content: mock + `
    localStorage.setItem("locale", "en");
    const native = window.__TAURI_INTERNALS__.invoke;
    const serial = "emulator-5554";
    const app = (name, id, versionCode) => ({
      appName:name, packageName:id, versionName:"4.0", versionCode, firstInstallTime:0,
      lastUpdateTime:1, apkSize:0, icon:""
    });
    const apps = [app("aippt","aippt.com.mm",4), app("aippt beta","aippt.com.mm.beta",5)];
    let target;
    let approvals = false;
    let webPlan;
    let modelConfig={enabled:false,url:"",model:"",keySaved:false};
    window.__MAESTRO_MOCK__ = {};
    window.__MAESTRO_MOCK__.publish = (event, payload) => native("plugin:event|emit", {event, payload});
    const generation = () => ({
      generation_id:"generation-1", status:approvals?"ready":"awaiting_review",
      flow_count:1, approved_flow_count:approvals?1:0, terminal_reason:null, execution_target:target,
      flows:[{flow_id:"CASE-01",flow_kind:"case",name:"Check home",warning_count:0,syntax_valid:true,approved:approvals}]
    });
    const run = {
      generation_id:"generation-1",workbook_id:"workbook-1",created_at:"2026-11-30T12:00:00Z",
      run_id:"run-1", state:"COMPLETED_WITH_FAILURES", device_id:serial, app_id:"aippt.com.mm.beta",
      selected_case_ids:["CASE-01"], case_counts:{FAILED:1}, case_states:{"CASE-01":"FAILED"}, cancel_requested:false,
      result_workbook_available:true, html_report_artifact_id:"report", export_status:"completed",
    };
    window.__MAESTRO_MOCK__.run=run;
    window.__TAURI_INTERNALS__.invoke = async (cmd,args={}) => {
      switch (cmd) {
        case "list_devices": return [];
        case "refresh_devices":
          window.__MAESTRO_MOCK__.refreshed = true;
          return [{serial,state:"device",is_network:true,model:"MuMu Player",transport_id:"8"}];
        case "get_installed_apps": return apps;
        case "get_installed_app_icons": case "read_app_info_cache": return [];
        case "maestro_config": return "http://127.0.0.1:8000";
        case "maestro_connect": return {tools:[]};
        case "maestro_snapshot": return null;
        case "plugin:dialog|open": return "D:/test.xlsx";
        case "plugin:dialog|save": return "D:/" + args.options.defaultPath;
        case "plugin:opener|open_path": window.__MAESTRO_MOCK__.directOpen = true; throw new Error("opener.open_path not allowed");
        case "maestro_model":
          if(args.action==="save") { modelConfig={...args.update,keySaved:!!args.update.key};delete modelConfig.key; }
          return args.action==="test"?{connected:true}:modelConfig;
        case "maestro_upload": window.__MAESTRO_MOCK__.editorCopy=false;return window.__MAESTRO_MOCK__.workbook = {
          workbook_id:"workbook-1",source_filename:"test.xlsx",counts:{enabled_cases:1,enabled_fixtures:0},
          fixture_plans:{"CASE-01":[]}, desktop:{app_id:"aippt.com.mm",android_device_id:"127.0.0.1:16384",has_apk:false,clear_state:false,
            cases:[{case_id:"CASE-01",title:"Check home",module:"Home",steps:[{ordinal:1,text:"Open home"}],expected_results:[]}],fixtures:[]}
        };
        case "maestro_query":
          switch (args.action) {
            case "analytics": return {run_count:2,limit:200,median_seconds:20,p95_seconds:30,phases:{setup:2,case:20,teardown:3},generation_count:2,cache_hits:1,rule_hits:3,model_calls:2,model_call_samples:1,reported_tokens:123,token_samples:1,cases:[{engine:"maestro",app_id:"example.app",case_id:"CASE-01",executions:2,passed:1,repaired_passed:1,duration_seconds:40,duration_samples:2}]};
            case "accounts": return window.__MAESTRO_MOCK__.accounts||[];
            case "accountSave": window.__MAESTRO_MOCK__.accounts=[{alias:args.body.alias,username:args.body.username}];return {saved:true};
            case "workbookCompare": return {changes:[{kind:"cases",id:"CASE-01",change:"modified",title:"Check home",fields:["steps"]}],config_changed:false};
            case "repairDecision": window.__MAESTRO_MOCK__.repairDecision=args.body;window.__MAESTRO_MOCK__.pendingRepair=null;return {accepted:true};
            case "deviceInspection": {
              const canvas=document.createElement("canvas");canvas.width=360;canvas.height=640;
              const ctx=canvas.getContext("2d");ctx.fillStyle="#f5f6f8";ctx.fillRect(0,0,360,640);ctx.fillStyle="#192c4f";ctx.fillRect(20,100,320,80);ctx.fillStyle="white";ctx.font="24px sans-serif";ctx.fillText("Home",140,150);
              window.__MAESTRO_MOCK__.screen=canvas.toDataURL("image/png");
              return {image:window.__MAESTRO_MOCK__.screen,width:360,height:640,elements:[{id:"app:id/home",text:"Home",description:"",bounds:[20,100,340,180]}]};
            }
            case "repairPreflight": return {ready:true,reason:"MCP diagnostics ready"};
            case "editor": return {rows:[{sheet:"Cases",row:6,id:"CASE-01",fields:{title:"Check home",steps:"Click the Home tab",expected_results:"See Home",pre_fixture_ids:"",post_fixture_ids:""}},{sheet:"Fixtures",row:6,id:"FX-LOGOUT",fields:{title:"Sign out",steps:"Click [Sign out]",expected_results:"See [Sign in]",retry_safe:"false"}},...(window.__MAESTRO_MOCK__.editorCopy?[{sheet:"Cases",row:7,id:"CASE-02",fields:{title:"Check home copy",steps:"Click the Home tab",expected_results:"See Home",pre_fixture_ids:"",post_fixture_ids:""}}]:[])]};
            case "editorAction": {
              window.__MAESTRO_MOCK__.editorCopy=true;
              const value=structuredClone(window.__MAESTRO_MOCK__.workbook);value.workbook_id="copied-workbook";
              value.desktop.cases.push({...value.desktop.cases[0],case_id:"CASE-02",title:"Check home copy"});return value;
            }
            case "assistance": return {suggestions:[{sheet:"Cases",row:6,field:"steps",before:"Open home",kind:"ambiguous_step"}],issues:[]};
            case "revise": {
              window.__MAESTRO_MOCK__.revision=args.body;
              const value=structuredClone(window.__MAESTRO_MOCK__.workbook);value.workbook_id="revised-workbook-"+(window.__MAESTRO_MOCK__.revisionCount=(window.__MAESTRO_MOCK__.revisionCount||0)+1);
              value.desktop.cases[0].steps=[{ordinal:1,text:args.body.edits[0].after}];return value;
            }
            case "webGenerate": webPlan={...args.body,plan_id:"web-plan-1",approved:false,cases:[{case_id:"CASE-01",title:"Check home",setup:[{flow_id:"LOGIN",title:"Login",phase:"setup",scope:"session",commands:[{action:"wait",strategy:"text",target:"Ready",value:"",source_field:"steps",source_ordinal:1}]}],teardown:[],body:{flow_id:"CASE-01",title:"Check home",phase:"case",commands:[{action:"click",strategy:"text",target:"Continue",value:"",source_field:"steps",source_ordinal:1}]}}]};return webPlan;
            case "webDiscover": window.__MAESTRO_MOCK__.discoveryInput=args.body;return {id:"discovery-1",state:"running",phase:"browser",pages:[],draft:null,error:null,duration_seconds:0,model_calls:0,reported_tokens:null};
            case "webDiscovery": return {id:"discovery-1",state:"ready",phase:"review",pages:[{url:"http://127.0.0.1:9999",title:"Welcome"}],draft:{title:"Help page",steps:["Click [Help]"]},error:null,duration_seconds:2,model_calls:1,reported_tokens:99};
            case "webDiscoveryApply": {
              window.__MAESTRO_MOCK__.appliedDraft=args.body;
              const value=structuredClone(window.__MAESTRO_MOCK__.workbook);value.workbook_id="discovered-workbook";value.desktop.cases.push({case_id:"WEB-01",title:args.body.title,module:"Web",steps:[{ordinal:1,text:args.body.steps[0]}],expected_results:[{ordinal:1,text:"See [Help]"}]});return value;
            }
            case "visualComparison": return {baseline:run,trial:window.__MAESTRO_MOCK__.visualRun,metrics:{model_calls:3,model_seconds:2,reported_tokens:120,token_usage_complete:true,actions:4},cases:[{case_id:"CASE-01",baseline_seconds:10,trial_seconds:15,baseline_state:"FAILED",trial_state:"PASSED"}]};
            case "webApprove": webPlan.approved=true;return webPlan;
            case "history":
              window.__MAESTRO_MOCK__.historyOffset=args.offset;
              if(window.__MAESTRO_MOCK__.pagedHistory && !window.__MAESTRO_MOCK__.webRun) return Array.from({length:args.offset?1:50},(_,index)=>({...run,run_id:"paged-"+((args.offset||0)+index)}));
              return window.__MAESTRO_MOCK__.webRun ? [{...window.__MAESTRO_MOCK__.webRun,run_id:"web-old"}] : [{...run,run_id:"run-old",created_at:"2026-11-29T12:00:00Z"}];
            case "webPlan": return webPlan;
            case "workbook": window.__MAESTRO_MOCK__.restoredWorkbook=args.id; return {...window.__MAESTRO_MOCK__.workbook,workbook_id:args.id};
            case "validation": return {valid:true,issues:[]};
            case "generate": target=args.body.execution_target; return generation();
            case "flow": return {yaml:"appId: " + target.app_id,ir:{},mappings:[{source_text:"Click the Home tab",command_type:"tap_on",source_field:"steps",source_ordinal:1,assertion:false}],warnings:[],syntax_output:null};
            case "approve": approvals=true; return generation();
            case "events": return [];
            case "case":
              if(args.id === "visual-run") return {title:"Check home",expected_results:[{ordinal:1,text:"Home is visible"}],state:"PASSED",business_result:"passed",cleanup_result:"passed",attempts:[{attempt_id:"CASE-01-a1",ordinal:1,state:"PASSED",failure_type:null,failure_reason:null,artifact_ids:[]}],repairs:[],artifacts:[]};
              if(args.id === "web-run-1") return {title:"Check home",expected_results:[{ordinal:1,text:window.__MAESTRO_MOCK__.webDetailText || "Web details initial"}],state:"PASSED",business_result:"passed",cleanup_result:"pending",attempts:[],repairs:[],artifacts:[]};
              return {pending_repair:window.__MAESTRO_MOCK__.pendingRepair,title:"Check home",expected_results:[{ordinal:1,text:"The home page is visible"}],state:"FAILED",business_result:"failed",cleanup_result:"passed",
              attempts:[{attempt_id:"CASE-01-a1",ordinal:1,state:"FAILED",failure_type:"LOCATOR",failure_reason:"Raw failure diagnostics",failed_selector:"Home",artifact_ids:["shot"]}],repairs:[],
              step_results:[{highlights:[{artifact_id:"shot",rect:[20/360,100/640,320/360,80/640]}],highlight_status:"matched",source_text:"Click the Home tab",flow_id:"CASE-01",phase:"case",attempt_id:"CASE-01-a1",source_field:"steps",source_ordinal:1,command_ordinal:1,action:"tap_on",state:"FAILED",artifact_ids:["shot"]}],
              artifacts:[{artifact_id:"shot",kind:"screenshot",relative_path:"failure.png",media_type:"image/png",attempt_id:"CASE-01-a1",created_at:"2026-11-30T12:00:00Z"}]};
          }
          break;
        case "maestro_start": {
          window.__MAESTRO_MOCK__.startCount = (window.__MAESTRO_MOCK__.startCount || 0) + 1;
          window.__MAESTRO_MOCK__.start=args;
          const value=args.visualTrial?{...run,run_id:"visual-run",engine:"vision",state:"COMPLETED",case_states:{"CASE-01":"PASSED"},case_counts:{PASSED:1},visual_trial:{...args.visualTrial,model:"test-vlm"}}:run;
          if(args.visualTrial)window.__MAESTRO_MOCK__.visualRun=value;
          setTimeout(() => { window.__MAESTRO_MOCK__.startDelivered=(window.__MAESTRO_MOCK__.startDelivered||0)+1;native("plugin:event|emit", {event:"maestro-run-updated",payload:{run:value,released:true}}); }, 200);
          return {...value,state:"RUNNING"};
        }
        case "maestro_web_start": {
          const value={...run,run_id:"web-run-1",engine:"playwright",app_id:webPlan.base_url,generation_id:webPlan.plan_id,state:"COMPLETED",case_states:{"CASE-01":"PASSED"},case_counts:{PASSED:1}};
          window.__MAESTRO_MOCK__.webStart=args;
          window.__MAESTRO_MOCK__.webRun=value;
          setTimeout(()=>native("plugin:event|emit",{event:"maestro-run-updated",payload:{run:value,released:true}}),200);
          return {...value,state:"RUNNING"};
        }
        case "maestro_download": window.__MAESTRO_MOCK__.download=args; return null;
        case "maestro_export_workbook": window.__MAESTRO_MOCK__.workbookExport=args;return null;
        case "maestro_preview": return {kind:"image",content:window.__MAESTRO_MOCK__.screen,truncated:false};
        case "maestro_open_report": window.__MAESTRO_MOCK__.report=args; return null;
      }
      return native(cmd,args);
    };
  ` });
  await page.goto("http://127.0.0.1:5199/");
  await page.getByRole("button", { name:"Refresh devices", exact:true }).click();
  await page.getByText("MuMu Player", { exact: true }).first().waitFor();
  await page.locator("#pane-nav-maestrotest").click();
  const workspace = page.locator('[aria-labelledby="pane-nav-maestrotest"]');
  await workspace.getByRole("button", { name:"Local service connected" }).waitFor();
  await mkdir("artifacts/maestro",{recursive:true});
  await workspace.getByRole("button",{name:"Performance and stability",exact:true}).click();
  const analytics=page.getByRole("dialog",{name:"Performance and stability",exact:true});
  await analytics.getByText("Recent 2 runs (up to 200)",{exact:true}).waitFor();
  await analytics.getByText(/Recorded model calls: 2/).waitFor();
  await analytics.getByRole("button",{name:"Close",exact:true}).click();
  await workspace.getByRole("button", { name:"Choose Excel", exact:true }).click();
  await workspace.getByText("Workbook validated", { exact:false }).waitFor();
  await workspace.getByRole("button",{name:"Review case wording",exact:true}).click();
  await workspace.getByRole("textbox",{name:"Revised wording",exact:true}).fill("Click the Home tab");
  await workspace.getByRole("checkbox",{name:/Cases.*6.*Operation/}).check();
  await workspace.getByRole("button",{name:"Apply selected edits",exact:true}).click();
  await workspace.getByText("Click the Home tab",{exact:true}).waitFor();
  await workspace.getByRole("button",{name:"Edit cases and fixtures",exact:true}).click();
  const editor=page.getByRole("dialog",{name:"Edit cases and fixtures",exact:true});
  await editor.getByRole("button",{name:"Fixtures",exact:true}).click();
  await editor.getByRole("checkbox",{name:"This fixture can safely be executed again from the beginning",exact:true}).check();
  await editor.getByRole("checkbox",{name:"This fixture can safely be executed again from the beginning",exact:true}).uncheck();
  await editor.getByRole("button",{name:"Cases",exact:true}).click();
  await editor.getByRole("searchbox",{name:"Search title or ID",exact:true}).fill("no-match");
  await editor.getByText("No matching cases or fixtures.",{exact:true}).waitFor();
  await editor.getByRole("searchbox",{name:"Search title or ID",exact:true}).fill("");
  await editor.getByRole("textbox",{name:"Steps (one numbered step per line)",exact:true}).fill("Unsaved draft");
  await page.keyboard.press("Escape");
  await editor.getByText("You have unsaved changes.",{exact:true}).waitFor();
  await editor.getByRole("button",{name:"Keep editing",exact:true}).click();
  await editor.getByRole("textbox",{name:"Steps (one numbered step per line)",exact:true}).fill("Click the Home tab");
  await page.screenshot({path:"artifacts/maestro/workbook-editor.png",fullPage:true});
  await page.setViewportSize({width:720,height:800});
  assert.equal(await editor.evaluate(element=>element.scrollWidth <= element.clientWidth),true);
  await editor.getByRole("textbox",{name:"Steps (one numbered step per line)",exact:true}).waitFor();
  await page.screenshot({path:"artifacts/maestro/workbook-editor-narrow.png",fullPage:true});
  await page.setViewportSize({width:1200,height:800});
  await editor.locator("summary").filter({hasText:"Capture screen and select an element"}).click();
  await workspace.getByRole("button",{name:"Capture screen and select an element",exact:true}).click();
  const captured=workspace.getByRole("img",{name:"Select an element in the device screenshot",exact:true});
  const imageBox=await captured.boundingBox();
  await captured.click({position:{x:imageBox.width/2,y:imageBox.height*0.22}});
  await editor.getByRole("button",{name:"Home app:id/home",exact:true}).waitFor();
  assert.equal(await editor.getByRole("button",{name:"Home app:id/home",exact:true}).getAttribute("aria-pressed"),"true");
  assert.equal(await editor.locator('div.pointer-events-none[aria-hidden="true"]').isVisible(),true);
  await page.screenshot({path:"artifacts/maestro/element-picker.png",fullPage:true});
  await workspace.getByRole("button",{name:"Append click step",exact:true}).click();
  assert.match(await workspace.getByRole("textbox",{name:"Steps (one numbered step per line)",exact:true}).inputValue(),/Click element ID \[app:id\/home\]/);
  await workspace.getByRole("textbox",{name:"Steps (one numbered step per line)",exact:true}).fill("Click the Home tab again");
  await workspace.getByRole("button",{name:"Save as new version",exact:true}).click();
  await workspace.getByRole("listitem").filter({hasText:"Click the Home tab again"}).waitFor();
  await workspace.getByRole("button",{name:"Export current workbook",exact:true}).click();
  assert.equal(await page.evaluate(()=>!!window.__MAESTRO_MOCK__.workbookExport),true);
  await workspace.getByRole("button",{name:"Edit cases and fixtures",exact:true}).click();
  await editor.getByRole("button",{name:"Copy case",exact:true}).click();
  await editor.getByRole("heading",{name:"Check home copy",exact:true}).waitFor();
  assert.equal(await editor.getByRole("textbox",{name:"Title",exact:true}).inputValue(),"Check home copy");
  await editor.locator("footer").getByRole("button",{name:"Close",exact:true}).click();
  await workspace.getByRole("button",{name:"Replace Excel",exact:true}).click();
  await workspace.getByText("Changes from previous import",{exact:true}).waitFor();
  await workspace.getByText("Modified · Check home · CASE-01",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.__MAESTRO_MOCK__.revision.edits[0].field),"steps");
  await workspace.getByRole("button", { name:"Change app" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("searchbox").fill("aippt.com.mm.beta");
  await dialog.getByRole("radio").check();
  await dialog.getByRole("button", { name:"Choose app", exact:true }).click();
  await dialog.getByRole("button", { name:"Confirm", exact:true }).click();
  await workspace.getByRole("button", { name:"Next · Preview scripts" }).click();
  await workspace.getByRole("button", { name:"Generate test scripts" }).click();
  await workspace.getByText("Click the Home tab",{exact:true}).waitFor();
  assert.equal(await workspace.getByText("appId: aippt.com.mm.beta",{exact:true}).isVisible(),false);
  await page.screenshot({path:"artifacts/maestro/script-preview.png",fullPage:true});
  await workspace.getByText("Script and technical details",{exact:true}).click();
  await workspace.getByText("appId: aippt.com.mm.beta", { exact:true }).waitFor();
  await workspace.getByRole("button", { name:"Approve flows without warnings" }).click();
  await workspace.getByRole("button", { name:"Next · Monitor run" }).click();
  await workspace.getByRole("button", { name:"Start run" }).click();
  await page.waitForFunction(()=>window.__MAESTRO_MOCK__.startDelivered===1);
  await workspace.getByRole("button", { name:"Results and evidence", exact:true }).click();
  await workspace.getByRole("button", { name:"Open HTML report" }).click();
  await page.waitForFunction(() => !!window.__MAESTRO_MOCK__.report);
  await workspace.getByRole("button", { name:"Download result Excel" }).click();
  await page.waitForFunction(() => !!window.__MAESTRO_MOCK__.download);
  const calls = await page.evaluate(() => window.__MAESTRO_MOCK__);
  assert.equal(calls.refreshed, true);
  assert.equal(calls.start.appId, "aippt.com.mm.beta");
  assert.equal(calls.start.serial, "emulator-5554");
  assert.deepEqual(calls.start.caseIds,["CASE-01"]);
  assert.equal(calls.report.runId, "run-1");
  assert.equal(calls.report.path, "D:/maestro-report.html");
  assert.equal(calls.directOpen, undefined);
  assert.equal(calls.download.runId, "run-1");
  await workspace.getByRole("button", {name:"Check home failed"}).click();
  await workspace.getByText("The target element was not found.", {exact:false}).waitFor();
  await workspace.getByText("The home page is visible", {exact:true}).waitFor();
  await page.evaluate(()=>{
    const mock=window.__MAESTRO_MOCK__;
    mock.pendingRepair={proposal_id:"repair-1",before_selector:"Home",after_selector:"Home page",diff:"- Home\n+ Home page",expires_at:new Date(Date.now()+600000).toISOString()};
    mock.publish("maestro-run-updated",{run:{...mock.run,state:"REPAIRING"},released:false});
    mock.publish("maestro-event",{runId:"run-1",event:{sequence:3,entity_id:"CASE-01",type:"repair.proposed",message:"Review repair",occurred_at:new Date().toISOString()}});
  });
  await workspace.locator('nav button').nth(2).click();
  await workspace.getByText("Execution is waiting for your decision on a locator repair.",{exact:true}).waitFor();
  await workspace.getByRole("button",{name:"Review and decide",exact:true}).click();
  await workspace.getByRole("button",{name:"Approve and rerun",exact:true}).click();
  assert.equal(await page.evaluate(()=>window.__MAESTRO_MOCK__.repairDecision.approve),true);
  await page.evaluate(()=>{
    const mock=window.__MAESTRO_MOCK__;
    mock.publish("maestro-event",{runId:"run-1",event:{sequence:4,entity_id:"CASE-01",type:"repair.decided",message:"Decision accepted",occurred_at:new Date().toISOString()}});
    mock.publish("maestro-run-updated",{run:mock.run,released:true});
  });
  assert.equal(await workspace.getByText("Raw failure diagnostics",{exact:false}).isVisible(), false);
  assert.equal(await workspace.getByRole("button",{name:"Preview",exact:true}).count(),1);
  await workspace.getByRole("button",{name:"Preview",exact:true}).click();
  await workspace.getByText("CASE-01 · Source step 1",{exact:true}).waitFor();
  await workspace.getByRole("img",{name:"Evidence",exact:true}).waitFor();
  await workspace.getByRole("img",{name:"Target from this step's captured hierarchy",exact:true}).waitFor();
  assert.equal(await workspace.getByRole("img",{name:"Target from this step's captured hierarchy",exact:true}).evaluate(element=>getComputedStyle(element).outlineWidth),"2px");
  await page.screenshot({path:"artifacts/maestro/failure-highlight.png",fullPage:true});
  await workspace.getByRole("button",{name:"Rerun failed cases",exact:true}).click();
  await page.waitForFunction(() => window.__MAESTRO_MOCK__.startCount === 2);
  await page.waitForFunction(() => window.__MAESTRO_MOCK__.startDelivered === 2);
  await workspace.getByRole("button",{name:"Results and evidence",exact:true}).click();
  await workspace.getByRole("button",{name:"Run history",exact:true}).click();
  await workspace.getByRole("heading",{name:"Run history",exact:true}).waitFor();
  await workspace.getByRole("button",{name:"Compare with previous run",exact:true}).click();
  await workspace.getByText("run-old → run-1",{exact:true}).waitFor();
  await page.evaluate(()=>window.__MAESTRO_MOCK__.pagedHistory=true);
  await workspace.getByRole("button",{name:"Run history",exact:true}).click();
  await workspace.getByRole("button",{name:"Load earlier runs",exact:true}).click();
  await page.waitForFunction(()=>window.__MAESTRO_MOCK__.historyOffset===50);
  await workspace.getByRole("heading",{name:"Run history",exact:true}).locator("..").getByRole("button",{name:"Close",exact:true}).click();
  await page.evaluate(() => {
    const fixture = window.__MAESTRO_MOCK__;
    fixture.publish("maestro-run-updated", {run:{run_id:"run-1",state:"RUNNING",device_id:"emulator-5554",app_id:"aippt.com.mm.beta",selected_case_ids:["CASE-01"],case_counts:{FAILED:1},case_states:{"CASE-01":"FAILED"},cancel_requested:false},released:false});
    fixture.publish("maestro-event", {runId:"run-1",event:{sequence:5,type:"execution.command",occurred_at:new Date(Date.now()-45000).toISOString(),message:"raw engine event",data:{phase:"case",entity_title:"Check home",command_label:'Tap on "Home"',command_status:"RUNNING",command_ordinal:1,tab_name:"help",frame_path:["#payment"]}}});
  });
  await workspace.locator('nav button').nth(2).click();
  await workspace.getByText('Tap "Home" · running',{exact:true}).first().waitFor();
  await workspace.getByText("No new step progress has arrived.",{exact:false}).waitFor();
  await workspace.getByText("Tab · help · Frame path · #payment",{exact:true}).waitFor();
  assert.equal(await workspace.getByRole("button",{name:"Preview",exact:true}).count(),0);
  await workspace.locator('nav button').nth(3).click();
  await workspace.getByRole("button",{name:"Check home failed",exact:true}).click();
  await workspace.getByText("The target element was not found.",{exact:false}).waitFor();
  await mkdir("artifacts/maestro",{recursive:true});
  await page.screenshot({path:"artifacts/maestro/readable-progress.png",fullPage:true});
  await page.evaluate(()=>window.__MAESTRO_MOCK__.publish("maestro-run-updated",{run:{run_id:"run-1",state:"COMPLETED_WITH_FAILURES",device_id:"emulator-5554",app_id:"aippt.com.mm.beta",selected_case_ids:["CASE-01"],case_states:{"CASE-01":"FAILED"},case_counts:{FAILED:1}},released:true}));
  await workspace.getByRole("button",{name:"Local service connected",exact:true}).click();
  const settings=page.locator('#settings-section-maestrotest');
  await settings.getByRole("textbox",{name:"API base URL",exact:true}).fill("https://fixture.invalid/v1");
  await settings.getByRole("textbox",{name:"Model name",exact:true}).fill("fixture-model");
  await settings.getByLabel("API Key",{exact:true}).fill("fixture-model-key");
  await settings.getByRole("checkbox",{name:"Use an OpenAI-compatible model",exact:true}).check();
  await settings.getByRole("button",{name:"Test model",exact:true}).click();
  await settings.getByText("Model connection passed",{exact:true}).waitFor();
  await settings.getByRole("button",{name:"Save model settings",exact:true}).click();
  await settings.getByText("Model settings saved",{exact:true}).waitFor();
  await settings.getByRole("button",{name:"Manage test accounts",exact:true}).click();
  await settings.getByRole("textbox",{name:"Account alias (A–Z, 0–9, underscore)",exact:true}).fill("DEMO");
  await settings.getByRole("textbox",{name:"Username",exact:true}).fill("demo");
  await settings.getByLabel("Password (blank keeps saved value)",{exact:true}).fill("synthetic-account-password");
  await settings.getByRole("button",{name:"Save account",exact:true}).click();
  await settings.getByText('${MAESTRO_ACCOUNT_DEMO_PASSWORD}',{exact:true}).waitFor();
  assert.equal(await settings.getByLabel("Password (blank keeps saved value)",{exact:true}).inputValue(),"");
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes("synthetic-account-password")),false);
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes("fixture-model-key")),false);
  await page.locator('#settings-dialog').getByRole("button",{name:"Close settings",exact:true}).click();
  await workspace.getByRole("button",{name:"PC Web",exact:true}).click();
  await workspace.getByRole("button",{name:"Choose Excel",exact:true}).click();
  await workspace.getByRole("textbox",{name:"Website URL",exact:true}).fill("http://127.0.0.1:9999");
  await workspace.getByText("Explore website and draft a case",{exact:true}).click();
  await workspace.getByRole("textbox",{name:"What should this case cover?",exact:true}).fill("Open the help page");
  await workspace.getByRole("textbox",{name:"Expected results",exact:true}).fill("See [Help]");
  await workspace.getByRole("button",{name:"Explore and draft",exact:true}).click();
  await workspace.getByRole("button",{name:"Add reviewed draft",exact:true}).waitFor();
  await page.screenshot({path:"artifacts/maestro/web-authoring.png",fullPage:true});
  await workspace.getByRole("button",{name:"Add reviewed draft",exact:true}).click();
  await workspace.getByRole("checkbox",{name:"Help page",exact:true}).uncheck();
  assert.equal(await page.evaluate(()=>window.__MAESTRO_MOCK__.appliedDraft.title),"Help page");
  await workspace.getByRole("button",{name:"Generate Web script",exact:true}).click();
  await workspace.getByText(/Login.*Session scope/).waitFor();
  await workspace.getByRole("button",{name:"Run Web cases",exact:true}).waitFor();
  assert.equal(await workspace.getByRole("button",{name:"Run Web cases",exact:true}).isEnabled(),false);
  await workspace.getByRole("button",{name:"Approve previewed script",exact:true}).click();
  await workspace.getByRole("button",{name:"Run Web cases",exact:true}).click();
  await workspace.getByRole("button",{name:"Download result Excel",exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.__MAESTRO_MOCK__.webStart.planId),"web-plan-1");
  await workspace.getByText("Web details initial",{exact:true}).waitFor();
  await page.evaluate(() => {
    const mock = window.__MAESTRO_MOCK__;
    mock.publish("maestro-run-updated",{run:{...mock.webRun,state:"RUNNING"},released:false});
    mock.webDetailText="Shared cleanup refreshed";
    mock.publish("maestro-event",{runId:"web-run-1",event:{sequence:1,entity_id:"CASE-01",type:"execution.case_updated",message:"cleanup complete",occurred_at:new Date().toISOString()}});
  });
  await workspace.getByText("Shared cleanup refreshed",{exact:true}).waitFor();
  await page.evaluate(() => {
    const mock = window.__MAESTRO_MOCK__;
    mock.webDetailText="Shared cleanup evidence refreshed";
    for(let sequence=2;sequence<=122;sequence++) mock.publish("maestro-event",{runId:"web-run-1",event:{sequence,entity_id:"OTHER",type:"execution.command",message:"other case",occurred_at:new Date().toISOString()}});
    mock.publish("maestro-event",{runId:"web-run-1",event:{sequence:123,entity_id:"CASE-01",type:"execution.case_updated",message:"cleanup evidence",occurred_at:new Date().toISOString()}});
  });
  await workspace.getByText("Shared cleanup evidence refreshed",{exact:true}).waitFor();
  await page.evaluate(() => {
    const mock = window.__MAESTRO_MOCK__;
    mock.webDetailText="Final details refreshed";
    mock.publish("maestro-run-updated",{run:mock.webRun,released:true});
  });
  await workspace.getByText("Final details refreshed",{exact:true}).waitFor();
  await page.screenshot({path:"artifacts/maestro/web-workspace.png",fullPage:true});
  await workspace.getByRole("button",{name:"Run history",exact:true}).click();
  await workspace.getByRole("button",{name:"Reuse reviewed scripts",exact:true}).click();
  await page.waitForFunction(()=>!!window.__MAESTRO_MOCK__.restoredWorkbook);
  await page.locator("#pane-nav-phoneagent").click();
  await page.getByRole("heading", { name:"PhoneAgent", exact:true }).waitFor();
  await page.locator("#pane-nav-mobilerunagent").click();
  await page.getByRole("heading", { name:"MobileRunAgent", exact:true }).waitFor();
  await page.locator("#pane-nav-maestrotest").click();
  await workspace.getByRole("button",{name:"Local service connected",exact:true}).click();
  await page.locator("#settings-nav-general").click();
  await page.getByRole("radio",{name:"简体中文",exact:true}).click();
  await page.keyboard.press("Escape");
  await workspace.getByRole("button",{name:"Android",exact:true}).click();
  await workspace.locator("nav button").nth(0).click();
  await workspace.getByRole("button",{name:"编辑用例与夹具",exact:true}).click();
  const chineseEditor=page.getByRole("dialog",{name:"编辑用例与夹具",exact:true});
  await chineseEditor.getByRole("textbox",{name:"操作步骤（每行一条，保留编号）",exact:true}).waitFor();
  await page.screenshot({path:"artifacts/maestro/workbook-editor-zh.png",fullPage:true});
  await chineseEditor.locator("footer").getByRole("button",{name:"关闭",exact:true}).click();
  await workspace.locator("nav button").nth(1).click();
  await workspace.getByText("将要执行的步骤",{exact:true}).waitFor();
  await page.screenshot({path:"artifacts/maestro/script-preview-zh.png",fullPage:true});
  await page.evaluate(()=>window.__MAESTRO_MOCK__.publish("maestro-run-updated",{run:window.__MAESTRO_MOCK__.run,released:true}));
  await workspace.locator("nav button").nth(3).click();
  await workspace.getByText("与视觉执行对照",{exact:true}).click();
  assert.equal(await workspace.getByRole("button",{name:"开始视觉对照",exact:true}).isEnabled(),false);
  await workspace.getByRole("checkbox",{name:"我已将应用恢复为与基线相同的初始状态。",exact:true}).check();
  await workspace.getByRole("button",{name:"开始视觉对照",exact:true}).click();
  await page.waitForFunction(()=>!!window.__MAESTRO_MOCK__.visualRun);
  assert.equal(await page.evaluate(()=>window.__MAESTRO_MOCK__.start.visualTrial.baseline_run_id),"run-1");
  await workspace.getByText("视觉试验 · 结果由视觉模型判断",{exact:true}).waitFor();
  await page.waitForFunction(()=>window.__MAESTRO_MOCK__.startDelivered===3);
  await workspace.locator("nav button").nth(3).click();
  await workspace.getByText("视觉对照结果",{exact:true}).click();
  await workspace.getByRole("button",{name:"读取对照结果",exact:true}).click();
  await workspace.getByText("模型请求 3 次 · 已报告 Token 120 · 2.0s",{exact:true}).waitFor();
  await page.screenshot({path:"artifacts/maestro/visual-comparison-zh.png",fullPage:true});
  assert.deepEqual(errors, []);
  console.log("PASS Maestro import, selected cases, app override, generation, execution, export, readable failure evidence, screenshot preview, history comparison, live progress, quiet-stage notice and agent navigation.");
} finally {
  await browser?.close();
  server.httpServer.closeAllConnections();
  await new Promise(resolve => server.httpServer.close(resolve));
}
