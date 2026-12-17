// Production UI with deterministic IPC. No phone actions or model requests.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { preview } from "vite";

const server = await preview({ preview: { host: "127.0.0.1", port: 5201, strictPort: true } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript({ path: fileURLToPath(new URL("./mock-tauri.js", import.meta.url)) });
  await page.addInitScript(() => {
    localStorage.setItem("locale", "zh-CN");
    localStorage.setItem("adb-gui-ui", JSON.stringify({ state: { activePane: "mobilerunagent", logOpenByPane: { mobilerunagent: false } }, version: 0 }));
    const native = window.__TAURI_INTERNALS__.invoke;
    const calls = [];
    let detailSeq = 3;
    let current = { id: "trace-task", serial: "emulator-5554", goal: "打开京东，搜索降噪耳机。", status: "running",
      startedAt: Date.now() - 612000, endedAt: null, timeoutSeconds: 3600, maxSteps: 500, seq: 1,
      phase: "model", phaseStartedAt: Date.now() - 9000, result: null, error: null,
      steps: Array.from({ length: 45 }, (_, i) => ({ number: i + 1, actions: ["click:ok"], callId: `call-${i + 1}`, state: "succeeded" })) };
    function publish(change) {
      current = { ...current, ...change, seq: current.seq + 1 };
      void native("plugin:event|emit", { event: "mobile-run-updated", payload: current });
    }
    window.__MOBILE_RUN_TRACE_FIXTURE__ = { calls, publish,
      detailChanged: () => native("plugin:event|emit", { event: "mobile-run-detail-updated", payload: { taskId: current.id, callId: "call-1", seq: ++detailSeq } }) };
    window.__TAURI_INTERNALS__.invoke = async (cmd, args = {}) => {
      if (!cmd.startsWith("mobile_run_")) return native(cmd, args);
      calls.push({ cmd, ...args });
      switch (cmd) {
        case "mobile_run_snapshot": return structuredClone(current);
        case "mobile_run_step_detail":
          if (args.callId === "call-500") await new Promise((resolve) => setTimeout(resolve, 100));
          return {
          requestId: args.callId === "call-3" ? null : "request-2",
          callId: args.callId, roundId: "round-1", tool: "click", arguments: args.callId === "call-500" ? JSON.stringify({text:"执行参数。".repeat(300)}) : '{"index":12}',
          analysis: args.callId === "call-2" ? "" : args.callId === "call-500" ? "界面分析。".repeat(300) : "搜索入口位于首页顶部，点击后读取搜索页面。", plan: "搜索降噪耳机", role: "Executor",
          state: "succeeded", startedAt: Date.now() - 1000, endedAt: Date.now() - 700,
          durationMs: 300, summary: "点击请求返回成功。", truncated: false, seq: detailSeq,
        };
        case "mobile_run_request_detail": return {
          requestId:"request-2", messages:[
            {role:"system",text:"按界面信息执行手机任务。",images:[],extra:""},
            {role:"user",text:"打开京东，搜索降噪耳机。",images:[],extra:""},
            {role:"assistant",text:"",images:[],extra:'{"tool_calls":[{"id":"previous-call"}]}'},
            {role:"tool",text:"输入成功。",images:[],extra:'{"tool_call_id":"previous-call"}'},
            {role:"user",text:args.callId === "call-500" ? "手机界面摘要。".repeat(300) : "搜索框内容：降噪耳机；[8] 搜索按钮。",images:["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7YQAAAAASUVORK5CYII="],extra:""},
          ],tools:'[{"type":"function","function":{"name":"click"}}]',
          parameters:'{"model":"fixture","stream":false}', json:'{"model":"fixture","messages":[{"role":"user","image_url":"[image 1]"}]}',
        };
        case "mobile_run_stop": publish({ status: "stopped", endedAt: Date.now() }); return structuredClone(current);
        case "mobile_run_config": return { url: "https://fixture.invalid/v1", model: "fixture", keySaved: true,
          maxSteps: 500, timeoutSeconds: 3600, vision: true, reasoning: true, runtimeReady: true };
        default: return null;
      }
    };
  });
  await page.goto("http://127.0.0.1:5201/");
  await page.locator("#pane-nav-mobilerunagent").click();
  const pane = page.locator('[aria-labelledby="pane-nav-mobilerunagent"]');
  const summary = pane.locator("summary").filter({ hasText: "执行步骤 · 45 条记录" });
  await summary.waitFor();
  assert.equal(await pane.getByRole("button", { name: "思考过程", exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => window.__MOBILE_RUN_TRACE_FIXTURE__.calls.filter((call) => call.cmd === "mobile_run_step_detail").length), 0);
  assert.equal(await pane.getByText(/开启视觉后还会发送屏幕截图/).count(), 0);
  await summary.click();
  for (const name of ["输入内容", "思考过程", "执行过程"]) {
    await pane.getByRole("button", { name, exact: true }).first().hover();
    await page.waitForTimeout(350);
    assert.equal(await page.getByRole("dialog").count(), 0);
  }
  assert.equal(await page.evaluate(() => window.__MOBILE_RUN_TRACE_FIXTURE__.calls.filter((call) => call.cmd === "mobile_run_step_detail").length), 0);
  await pane.getByRole("button", { name: "思考过程", exact: true }).first().click();
  const popup = page.getByRole("dialog").filter({ has: page.getByText("第 1 步 · 思考过程", { exact: true }) });
  await popup.getByText("搜索入口位于首页顶部，点击后读取搜索页面。", { exact: true }).waitFor();
  await popup.hover();
  await page.mouse.move(10, 10);
  await page.waitForTimeout(300);
  assert.equal(await popup.isVisible(), true);
  await pane.getByRole("button", { name: "思考过程", exact: true }).first().click();
  await popup.waitFor({ state: "hidden" });
  await pane.getByRole("button", { name: "思考过程", exact: true }).first().hover();
  await page.waitForTimeout(350);
  assert.equal(await page.getByRole("dialog").count(), 0);
  await pane.getByRole("button", { name: "思考过程", exact: true }).first().click();
  await popup.waitFor();
  await page.evaluate(() => window.__MOBILE_RUN_TRACE_FIXTURE__.publish({ phase: "action" }));
  await popup.waitFor();
  assert.equal(await summary.locator("..").getAttribute("open"), "");
  await pane.getByRole("button", { name: "执行过程", exact: true }).first().click();
  const execution = page.getByRole("dialog").filter({ has: page.getByText("第 1 步 · 执行过程", { exact: true }) });
  await execution.getByText("点击请求返回成功。", { exact: true }).waitFor();
  await execution.getByText("0.30 秒", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__MOBILE_RUN_TRACE_FIXTURE__.calls.filter((call) => call.cmd === "mobile_run_step_detail").length), 1);
  await page.evaluate(() => window.__MOBILE_RUN_TRACE_FIXTURE__.detailChanged());
  await page.waitForFunction(() => window.__MOBILE_RUN_TRACE_FIXTURE__.calls.filter((call) => call.cmd === "mobile_run_step_detail").length === 2);
  assert.equal(await summary.isVisible(), true);
  assert.equal(await page.evaluate(() => window.__MOBILE_RUN_TRACE_FIXTURE__.calls.filter((call) => call.cmd === "mobile_run_request_detail").length), 0);
  await pane.getByRole("button", { name: "输入内容", exact: true }).first().click();
  const input = page.getByRole("dialog").filter({has:page.getByText("第 1 步 · 输入内容",{exact:true})});
  await input.getByText("搜索框内容：降噪耳机；[8] 搜索按钮。",{exact:true}).waitFor();
  assert.equal(await input.getByRole("img").count(),0);
  await input.getByText("随请求发送的截图 · 1 张",{exact:true}).click();
  await input.getByRole("img",{name:"请求图片 1",exact:true}).waitFor();
  await input.getByText("系统提示词",{exact:true}).click();
  await input.getByText("按界面信息执行手机任务。",{exact:true}).waitFor();
  await input.getByText("历史消息 · 3 条",{exact:true}).click();
  await input.getByText("输入成功。",{exact:true}).waitFor();
  await input.getByRole("tab",{name:"请求 JSON",exact:true}).click();
  await input.getByText("JSON 中的图片以引用展示，可在易读内容中查看。",{exact:true}).waitFor();
  await input.getByRole("tabpanel").filter({hasText:'"model":"fixture"'}).waitFor();
  await input.getByRole("tab",{name:"易读内容",exact:true}).click();
  await mkdir("artifacts/mobilerun", {recursive:true});
  await page.screenshot({path:"artifacts/mobilerun/input-details.png",fullPage:true});
  await pane.getByRole("button",{name:"输入内容",exact:true}).first().click();
  await input.waitFor({state:"hidden"});
  await pane.getByRole("button",{name:"输入内容",exact:true}).nth(2).click();
  await page.getByRole("dialog").getByText("该步骤未记录请求内容，或请求记录已清理。",{exact:true}).waitFor();
  await pane.getByRole("button",{name:"执行过程",exact:true}).first().click();
  await mkdir("artifacts/mobilerun", { recursive: true });
  await page.screenshot({ path: "artifacts/mobilerun/step-details.png", fullPage: true });
  await page.keyboard.press("Escape");
  await execution.waitFor({ state: "hidden" });
  await pane.getByRole("button", { name: "思考过程", exact: true }).nth(1).click();
  await page.getByRole("dialog").getByText("本步未返回分析内容", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await pane.getByRole("button", { name: "执行过程", exact: true }).first().click();
  await pane.locator(".overflow-y-auto").first().evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await summary.click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  // Closing the native details element unmounts its reference buttons while
  // the task continues to publish snapshots. Reopened rows must get fresh anchors.
  for (let cycle = 0; cycle < 3; cycle += 1) {
    await page.evaluate((cycle) => window.__MOBILE_RUN_TRACE_FIXTURE__.publish({
      phase: "model", phaseStartedAt: Date.now() - (cycle + 1) * 1000,
    }), cycle);
    await page.waitForTimeout(120);
    await summary.click();
    await pane.getByRole("button", { name: "思考过程", exact: true }).first().click();
    await popup.getByText("搜索入口位于首页顶部，点击后读取搜索页面。", { exact: true }).waitFor({ timeout: 4000 });
    await pane.getByRole("button", { name: "执行过程", exact: true }).first().click();
    await execution.getByText("点击请求返回成功。", { exact: true }).waitFor({ timeout: 4000 });
    await pane.getByRole("button", {name:"输入内容",exact:true}).first().click();
    await input.getByRole("tab",{name:"易读内容",exact:true}).waitFor();
    await summary.click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
  }
  await page.evaluate(() => window.__MOBILE_RUN_TRACE_FIXTURE__.publish({
    phase: "model", steps: Array.from({ length: 500 }, (_, i) => ({ number: i + 1, actions: ["click:ok"], callId: `call-${i + 1}`, state: "succeeded" })),
  }));
  const largeSummary = pane.locator("summary").filter({ hasText: "执行步骤 · 500 条记录" });
  await largeSummary.waitFor();
  assert.equal(await pane.getByRole("button", { name: "思考过程", exact: true }).count(), 0);
  await largeSummary.click();
  await pane.getByRole("button", { name: "执行过程", exact: true }).last().waitFor();
  assert.equal(await pane.getByRole("button", { name: "执行过程", exact: true }).count(), 500);
  for (const height of [1000, 600]) {
    await page.setViewportSize({ width: 1200, height });
    for (const name of ["思考过程", "执行过程", "输入内容"]) {
      const trigger = pane.getByRole("button", { name, exact: true }).last();
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      await page.getByRole("dialog").waitFor();
      await page.waitForFunction(() => {
        const popup = document.querySelector('[role="dialog"]');
        return popup && popup.getBoundingClientRect().height >= 470;
      }, undefined, { timeout: 4000 });
      const bounds = await page.getByRole("dialog").boundingBox();
      assert.ok(bounds && bounds.y >= 11 && bounds.y + bounds.height <= height - 11, `${name} must remain inside the viewport`);
      const content = page.getByRole("dialog").locator(".overflow-y-auto");
      assert.ok(await content.evaluate((element) => element.clientHeight >= 300 && element.scrollHeight > element.clientHeight), `${name} must retain a readable scrolling area`);
      await content.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      assert.ok(await content.evaluate((element) => element.scrollTop > 0));
      if (name === "输入内容" && height === 600) {
        await page.screenshot({ path: "artifacts/mobilerun/bottom-step-details.png", fullPage: true });
      }
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
    }
  }
  await page.setViewportSize({ width: 1200, height: 1000 });
  await page.locator("#pane-nav-phoneagent").click();
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.locator("#pane-nav-mobilerunagent").click();
  await largeSummary.click();
  await page.evaluate(() => window.__MOBILE_RUN_TRACE_FIXTURE__.publish({ steps: [{ number: 1, actions: ["wait:ok"] }] }));
  await pane.locator("summary").filter({ hasText: "执行步骤 · 1 条记录" }).click();
  await pane.getByRole("button", { name: "思考过程", exact: true }).click();
  await page.getByRole("dialog").getByText("该步骤暂无详情", { exact: true }).waitFor();
  await page.setViewportSize({ width: 600, height: 950 });
  await page.waitForFunction(() => {
    const bounds = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
    return bounds && bounds.x >= 0 && bounds.right <= window.innerWidth;
  });
  const box = await page.getByRole("dialog").boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 600);
  assert.deepEqual(errors, []);
  console.log("PASS MobileRun production UI: click-only request input, readable/JSON views, message groups, images, missing snapshots, repeated collapse/reopen, 500 steps, bottom-edge popup sizing, pane switching and narrow layout.");
} finally {
  await browser?.close();
  server.httpServer.closeAllConnections();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
