// Isolated browser worker. Inputs are validated WebPlan JSON from the local service.
import { createHash } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright";

const input = createInterface({ input: process.stdin });
const line = await new Promise((resolve) => input.once("line", resolve));
const { plan, root } = JSON.parse(line);
const evidence = join(root, "artifacts");
await mkdir(evidence, { recursive: true });
const emit = async (event) =>
  appendFile(
    join(root, "web-events.jsonl"),
    JSON.stringify({
      occurred_at: new Date().toISOString(),
      event: event.kind,
      ...event,
    }) + "\n",
    "utf8",
  );
let browser;
let context;
let page;
let activeTab = "main";
let frames = [];
const tabs = new Map();
const setupStates = new Map();
const cleanupEntries = new Map();
const results = new Map();
const accountInput = JSON.stringify(plan).includes("${MAESTRO_ACCOUNT_");
const ordinals = new Map();
const shared = plan.cases.some((test) =>
  [...test.setup, ...test.teardown].some(
    (flow) => flow.scope && flow.scope !== "function",
  ),
);
const scopeKey = (flow, test) =>
  JSON.stringify([
    flow.flow_id,
    flow.scope === "session"
      ? "session"
      : flow.scope === "module"
        ? test.module
        : test.case_id,
  ]);

for (const test of plan.cases) {
  for (const flow of test.teardown.filter(
    (flow) => flow.scope && flow.scope !== "function",
  )) {
    const key = scopeKey(flow, test);
    if (!cleanupEntries.has(key))
      cleanupEntries.set(key, { flow, test, users: new Set(), result: null });
    cleanupEntries.get(key).users.add(test.case_id);
  }
}

function currentScope() {
  return frames.reduce((scope, selector) => scope.frameLocator(selector), page);
}

function locator(scope, command) {
  if (command.strategy === "css") return scope.locator(command.target);
  if (command.strategy === "label")
    return scope.getByLabel(command.target, { exact: true });
  if (command.strategy === "placeholder")
    return scope.getByPlaceholder(command.target, { exact: true });
  if (command.strategy === "test_id") return scope.getByTestId(command.target);
  return scope.getByText(command.target, { exact: true });
}

async function runFlow(flow, test) {
  const metadata = {
    case_id: test.case_id,
    case_title: test.title,
    entity_id: flow.flow_id,
    entity_type: flow.phase === "case" ? "case" : "fixture",
    entity_title: flow.title,
    phase: flow.phase,
    scope: flow.scope || "function",
    scope_key: scopeKey(flow, test),
  };
  await emit({ kind: "started", ...metadata });
  const begin = Date.now();
  for (const command of flow.commands) {
    const ordinal = (ordinals.get(test.case_id) || 0) + 1;
    ordinals.set(test.case_id, ordinal);
    const label =
      command.action === "fill"
        ? "Input text"
        : `${command.action} ${command.action === "goto" ? command.value : command.target}`;
    const event = {
      ...metadata,
      command_ordinal: ordinal,
      source_ordinal: command.source_ordinal,
      source_field: command.source_field,
      command_label: label,
      tab_name: activeTab,
      frame_path: [...frames],
    };
    await emit({ kind: "command", ...event, command_status: "RUNNING" });
    try {
      const scope = currentScope();
      if (command.action === "goto") {
        await page.goto(command.value, { waitUntil: "domcontentloaded" });
        frames = [];
      }
      if (command.action === "frame") {
        await scope.locator(command.target).waitFor({ state: "attached" });
        frames.push(command.target);
      }
      if (command.action === "main_frame") frames = [];
      if (command.action === "new_tab") {
        if (tabs.has(command.target)) throw new Error("WEB_TAB_EXISTS");
        const opened = await context.newPage();
        tabs.set(command.target, opened);
        page = opened;
        activeTab = command.target;
        frames = [];
        if (command.value)
          await page.goto(command.value, { waitUntil: "domcontentloaded" });
      }
      if (command.action === "switch_tab") {
        if (!tabs.has(command.target)) throw new Error("WEB_TAB_NOT_FOUND");
        page = tabs.get(command.target);
        activeTab = command.target;
        frames = [];
        await page.bringToFront();
      }
      if (command.action === "close_tab") {
        const name = command.target || activeTab;
        if (!tabs.has(name)) throw new Error("WEB_TAB_NOT_FOUND");
        if (tabs.size === 1) throw new Error("WEB_LAST_TAB");
        await tabs.get(name).close();
        tabs.delete(name);
        if (activeTab === name) {
          activeTab = tabs.has("main") ? "main" : tabs.keys().next().value;
          page = tabs.get(activeTab);
          frames = [];
        }
      }
      if (command.action === "click_new_tab") {
        if (tabs.has(command.value)) throw new Error("WEB_TAB_EXISTS");
        const [opened] = await Promise.all([
          page.waitForEvent("popup"),
          locator(scope, command).click(),
        ]);
        await opened.waitForLoadState("domcontentloaded");
        tabs.set(command.value, opened);
        page = opened;
        activeTab = command.value;
        frames = [];
      }
      if (command.action === "click") await locator(scope, command).click();
      if (command.action === "fill")
        await locator(scope, command).fill(
          command.value.replace(
            /\$\{(MAESTRO_ACCOUNT_[A-Z][A-Z0-9_]{0,31}_(?:USERNAME|PASSWORD))\}/g,
            (_, name) => {
              if (!(name in process.env)) throw new Error("ACCOUNT_MISSING");
              return process.env[name];
            },
          ),
        );
      if (command.action === "wait" || command.action === "assert_visible")
        await locator(scope, command).waitFor({ state: "visible" });
      if (command.action === "assert_not_visible")
        await locator(scope, command).waitFor({ state: "hidden" });
      if (command.action === "assert_url")
        await page.waitForURL((url) => url.href.includes(command.target));
      await emit({ kind: "command", ...event, command_status: "COMPLETED" });
    } catch (error) {
      const failure = {
        failure_type: command.action.startsWith("assert_")
          ? "ASSERTION"
          : ["click", "fill", "frame", "click_new_tab"].includes(command.action)
            ? "LOCATOR"
            : error.name === "TimeoutError"
              ? "TIMEOUT"
              : "ENVIRONMENT",
        reason: `${error.name}: ${label}${["switch_tab", "close_tab", "new_tab"].includes(command.action) ? " · " + error.message.split("\n")[0] : ""}`,
        selector: command.target || command.value,
        source_ordinal: flow.phase === "case" ? command.source_ordinal : null,
        phase: flow.phase,
      };
      const name = createHash("sha256")
        .update(test.case_id + flow.flow_id + ordinal)
        .digest("hex")
        .slice(0, 24);
      try {
        await page.screenshot({
          path: join(evidence, name + ".png"),
          fullPage: true,
          timeout: 5000,
        });
        failure.screenshot = "artifacts/" + name + ".png";
      } catch {
        /* Browser shutdown can prevent screenshot capture. */
      }
      await emit({
        kind: "command",
        ...event,
        command_status: "FAILED",
        screenshot: failure.screenshot,
      });
      await emit({
        kind: "finished",
        ...metadata,
        succeeded: false,
        reason: failure.reason,
        duration_seconds: (Date.now() - begin) / 1000,
      });
      return { succeeded: false, failure };
    }
  }
  await emit({
    kind: "finished",
    ...metadata,
    succeeded: true,
    duration_seconds: (Date.now() - begin) / 1000,
  });
  return { succeeded: true, failure: null };
}

async function publishCase(test, kind) {
  const result = results.get(test.case_id);
  const cleanup = [...cleanupEntries.values()].filter((entry) =>
    entry.users.has(test.case_id),
  );
  const failed = cleanup.find(
    (entry) => entry.result && !entry.result.succeeded,
  );
  const pending = cleanup.some((entry) => !entry.result);
  const cleanupResult =
    result.cleanupFailed || failed ? "failed" : pending ? "pending" : "passed";
  const primary = result.failure || failed?.result.failure;
  const failure =
    primary?.phase && primary.phase !== "case"
      ? { ...primary, failure_type: "FIXTURE" }
      : primary;
  const evidencePaths = [
    ...new Set(
      [
        result.failure?.screenshot,
        ...cleanup.map((entry) => entry.result?.failure?.screenshot),
      ].filter(Boolean),
    ),
  ];
  await emit({
    kind,
    case_id: test.case_id,
    entity_title: test.title,
    state:
      failure?.failure_type === "ENVIRONMENT"
        ? "ENV_ERROR"
        : cleanupResult === "failed" || result.business === "blocked"
          ? "FIXTURE_FAILED"
          : result.business === "passed"
            ? "PASSED"
            : "FAILED",
    business_result: result.business,
    cleanup_result: cleanupResult,
    duration_seconds: result.duration,
    ...failure,
    evidence_paths: evidencePaths,
  });
}

async function closeScope(scope, module) {
  for (const entry of [...cleanupEntries.values()].reverse()) {
    if (
      entry.result ||
      entry.flow.scope !== scope ||
      (scope === "module" && entry.test.module !== module)
    )
      continue;
    entry.result = await runFlow(entry.flow, entry.test);
    for (const test of plan.cases.filter(
      (test) => entry.users.has(test.case_id) && results.has(test.case_id),
    ))
      await publishCase(test, "case_updated");
  }
}

try {
  browser = await chromium.launch({
    headless: plan.headless,
    ...(plan.browser !== "chromium" ? { channel: plan.browser } : {}),
  });
  context = await browser.newContext();
  context.setDefaultTimeout(30000);
  if (!accountInput)
    await context.tracing.start({
      screenshots: true,
      snapshots: true,
      sources: false,
    });
  page = await context.newPage();
  tabs.set("main", page);
  for (const [index, test] of plan.cases.entries()) {
    const begin = Date.now();
    await emit({
      kind: "case_started",
      case_id: test.case_id,
      entity_title: test.title,
    });
    const result = {
      business: "blocked",
      failure: null,
      cleanupFailed: false,
      duration: 0,
    };
    try {
      if (!shared || index === 0) {
        if (!shared) {
          for (const [name, tab] of tabs)
            if (name !== "main") {
              await tab.close();
              tabs.delete(name);
            }
          if (!tabs.has("main")) tabs.set("main", await context.newPage());
          activeTab = "main";
          page = tabs.get("main");
          frames = [];
        }
        await page.goto(plan.base_url, { waitUntil: "domcontentloaded" });
      }
      let prepared = true;
      for (const flow of test.setup) {
        const key = scopeKey(flow, test);
        const existing =
          flow.scope && flow.scope !== "function" ? setupStates.get(key) : null;
        const execution = existing || (await runFlow(flow, test));
        if (flow.scope && flow.scope !== "function")
          setupStates.set(key, execution);
        if (!execution.succeeded) {
          result.failure = execution.failure;
          prepared = false;
          break;
        }
      }
      if (prepared) {
        const execution = await runFlow(test.body, test);
        result.business = execution.succeeded ? "passed" : "failed";
        result.failure = execution.failure;
      }
      for (const flow of test.teardown
        .filter((flow) => !flow.scope || flow.scope === "function")
        .reverse()) {
        const execution = await runFlow(flow, test);
        if (!execution.succeeded) {
          result.cleanupFailed = true;
          result.failure ??= execution.failure;
        }
      }
    } catch (error) {
      result.failure ??= {
        failure_type: "ENVIRONMENT",
        reason: error.name + ": browser navigation failed",
      };
    }
    result.duration = (Date.now() - begin) / 1000;
    results.set(test.case_id, result);
    await publishCase(test, "case_finished");
    if (plan.cases[index + 1]?.module !== test.module)
      await closeScope("module", test.module);
  }
  await closeScope("session");
} catch (error) {
  console.error(error.name + ": browser runtime unavailable");
  process.exitCode = 1;
} finally {
  if (context && !accountInput)
    await context.tracing
      .stop({ path: join(evidence, "web-trace.zip") })
      .catch(() => {});
  if (browser) await browser.close();
  input.close();
}
