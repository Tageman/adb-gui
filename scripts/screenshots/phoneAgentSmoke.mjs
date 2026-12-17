// Deterministic IPC fixture only: no model API and no physical device operations.
// Starts a private Vite server; optionally set PHONE_AGENT_URL to use an existing one.
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { preview } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const output = path.join(root, 'artifacts/phoneagent');
await mkdir(output, { recursive: true });
let server;
if (!process.env.PHONE_AGENT_URL) {
  const production = await preview({ root, configFile: path.join(root, 'vite.config.ts'), preview: { host: '127.0.0.1', port: 5198, strictPort: true } });
  server = { close: () => new Promise((resolve) => { production.httpServer.closeAllConnections(); production.httpServer.close(resolve); }) };
}
const browser = await chromium.launch({ headless: true, args: ['--no-proxy-server'], executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined }).catch(async (error) => { await server?.close(); throw error; });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
try {
  await page.addInitScript({ path: path.join(root, 'scripts/screenshots/mock-tauri.js') });
  await page.addInitScript(() => {
    localStorage.setItem('locale', 'zh-CN');
    localStorage.setItem('adb-gui-ui', JSON.stringify({ state: { activePane: 'phoneagent', logOpenByPane: { phoneagent: false } }, version: 0 }));
    const native = window.__TAURI_INTERNALS__.invoke;
    let configured = false, current = null, counter = 0;
    const calls = [];
    function publish(change) {
      current = { ...current, ...change, seq: current.seq + 1 };
      native('plugin:event|emit', { event: 'phone-agent-updated', payload: current });
      return structuredClone(current);
    }
    window.__PHONE_AGENT_FIXTURE__ = { calls, publish };
    window.__TAURI_INTERNALS__.invoke = async (cmd, args = {}) => {
      if (!cmd.startsWith('phone_agent_')) return native(cmd, args);
      calls.push({ cmd, ...args });
      switch (cmd) {
        case 'phone_agent_config': return { configured, remembered: false, credential_available: true };
        case 'phone_agent_save_config': configured = true; return { configured, remembered: false, credential_available: true };
        case 'phone_agent_clear_config': configured = false; return { configured, remembered: false, credential_available: true };
        case 'phone_agent_snapshot': return current;
        case 'phone_agent_start': {
          current = { task_id: `fixture-${++counter}`, request_id: args.requestId, serial: args.serial, task: args.task, limits: structuredClone(args.limits), status: 'preparing', phase: 'preparing', seq: 0, started_at: Date.now(), ended_at: null, steps: [], result: null, error: null, intervention: null };
          return publish({ status: 'running', phase: 'model' });
        }
        case 'phone_agent_stop': return publish({ status: 'stopping', intervention: null });
        case 'phone_agent_respond':
          assertCurrent(args);
          return publish({ status: args.decision ? 'running' : 'stopping', phase: 'observing', intervention: null });
        default: throw { code: 'phoneAgent.protocol' };
      }
    };
    function assertCurrent(args) {
      if (args.taskId !== current.task_id || args.interventionId !== current.intervention?.id) throw { code: 'phoneAgent.stale' };
    }
  });
  await page.goto(process.env.PHONE_AGENT_URL || 'http://127.0.0.1:5198/', { waitUntil: 'domcontentloaded' });
  await page.locator('#pane-nav-phoneagent').click();
  const pane = page.locator('[aria-labelledby="pane-nav-phoneagent"]');
  await pane.getByRole('heading', { name: 'PhoneAgent', exact: true }).waitFor();
  assert.equal(await pane.getByRole('button', { name: '模型设置' }).count(), 0);
  await pane.getByRole('button', { name: '打开设置', exact: true }).click();
  const dialog = page.locator('#settings-dialog');
  const phoneSettings = dialog.locator('#settings-section-phoneagent');
  const stepLimit = phoneSettings.getByRole('spinbutton', { name: '最大任务步数', exact: true });
  const timeLimit = phoneSettings.getByRole('spinbutton', { name: '任务最长时长（分钟）', exact: true });
  assert.equal(await stepLimit.inputValue(), '30');
  assert.equal(await timeLimit.inputValue(), '10');
  await stepLimit.fill('0');
  await stepLimit.press('Enter');
  await dialog.getByText('请输入 1–500 的整数。', { exact: true }).waitFor();
  await stepLimit.fill('85');
  await stepLimit.press('Enter');
  await timeLimit.fill('20');
  await timeLimit.press('Enter');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('adb-gui-settings')).settings.phoneAgent), { maxSteps: 85, timeoutSeconds: 1200 });
  await dialog.getByLabel('智谱 API Key', { exact: true }).fill('fixture-key-never-use-as-real-key');
  await dialog.getByRole('button', { name: '保存密钥', exact: true }).click();
  await dialog.getByText('密钥已保存', { exact: true }).waitFor();
  await stepLimit.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, 'settings-task-limits.png') });
  await page.screenshot({ path: path.join(output, 'settings.png') });
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await dialog.locator('#settings-nav-phoneagent').click();
  assert.equal(await stepLimit.inputValue(), '85');
  await dialog.locator('#settings-section-phoneagent').getByRole('button', { name: '恢复默认', exact: true }).click();
  await page.waitForFunction(() => {
    const section = document.getElementById('settings-section-phoneagent');
    return section?.querySelector('input[aria-label="最大任务步数"]')?.value === '30'
      && section.querySelector('input[aria-label="任务最长时长（分钟）"]')?.value === '10';
  });
  assert.equal(await stepLimit.inputValue(), '30');
  assert.equal(await timeLimit.inputValue(), '10');
  await dialog.locator('#settings-section-phoneagent').getByText('已配置', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.calls.filter(c => c.cmd === 'phone_agent_clear_config').length), 0);
  await stepLimit.fill('85');
  await stepLimit.press('Enter');
  await timeLimit.fill('20');
  await timeLimit.press('Enter');
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  const input = pane.getByRole('textbox', { name: '输入手机任务' });
  await pane.getByRole('button', { name: '打开京东，搜索降噪耳机，停留在搜索结果页。', exact: true }).click();
  assert.match(await input.inputValue(), /降噪耳机/);
  await pane.getByRole('button', { name: '发送', exact: true }).click();
  await pane.getByText('正在执行任务').waitFor();
  const started = await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.calls.find(c => c.cmd === 'phone_agent_start'));
  assert.equal(started.serial, '9A271FFAZ004TR');
  assert.deepEqual(started.limits, { maxSteps: 85, timeoutSeconds: 1200 });
  await pane.getByText('任务限制：最多 85 步 / 20 分钟', { exact: true }).waitFor();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await dialog.locator('#settings-nav-phoneagent').click();
  await stepLimit.fill('2');
  await stepLimit.press('Enter');
  await timeLimit.fill('1');
  await timeLimit.press('Enter');
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await pane.getByText('任务限制：最多 85 步 / 20 分钟', { exact: true }).waitFor();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ status: 'awaiting_takeover', phase: 'waiting', steps: [{ index: 1, action: 'Launch', status: 'completed', message: null }], intervention: { id: 'login-1', kind: 'takeover', message: '请在手机上完成登录。' } }));
  await pane.getByText('需要你在手机上操作').waitFor();
  await page.screenshot({ path: path.join(output, 'takeover.png') });
  await pane.getByRole('button', { name: '已完成，继续', exact: true }).click();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ status: 'completed', result: '已搜索“降噪耳机”，并停留在搜索结果页。', ended_at: Date.now(), intervention: null }));
  await pane.getByText('执行已结束').waitFor();
  await page.screenshot({ path: path.join(output, 'completed-light.png') });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.setViewportSize({ width: 900, height: 600 });
  await page.screenshot({ path: path.join(output, 'completed-dark-900.png') });
  const inputBox = await input.boundingBox();
  assert.ok(inputBox && inputBox.y + inputBox.height <= 600, 'Composer must remain visible');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await pane.getByRole('button', { name: '新任务', exact: true }).click();
  await input.fill('<img src=x onerror=alert(1)>');
  await pane.getByRole('button', { name: '发送', exact: true }).click();
  await pane.getByText('<img src=x onerror=alert(1)>').waitFor();
  assert.equal(await pane.locator('img').count(), 0);
  await pane.getByRole('button', { name: '停止任务', exact: true }).click();
  await pane.getByRole('button', { name: '正在停止…', exact: true }).waitFor();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ status: 'stopped', ended_at: Date.now() }));
  await pane.getByText('任务已停止').waitFor();
  await pane.getByRole('button', { name: '新任务', exact: true }).click();
  await input.fill('fixture diagnostic task');
  await pane.getByRole('button', { name: '发送', exact: true }).click();
  await pane.getByText('正在执行任务').waitFor();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ status: 'failed', phase: 'model', ended_at: Date.now(), steps: [{ index: 1, action: 'Swipe', status: 'completed', message: null }], error: { code: 'phoneAgent.model', params: { workerCode: 'model_failed', reason: 'model_request', httpStatus: 400, serviceCode: 'invalid_image', exception: 'BadRequestError' } } }));
  await pane.getByText('失败阶段：请求模型', { exact: true }).waitFor();
  await pane.getByText('已完成', { exact: true }).waitFor();
  await pane.getByText('诊断信息', { exact: true }).click();
  await pane.getByText('HTTP 状态：400', { exact: true }).waitFor();
  await pane.getByText('服务错误码：invalid_image', { exact: true }).waitFor();
  await pane.getByText('HTTP 状态：400', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, 'failure-diagnostics.png') });
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ error: null, status: 'running', phase: 'retrying', ended_at: null }));
  await pane.getByText('网络连接中断，正在重试模型请求', { exact: true }).waitFor();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ phase: 'protocol_retrying' }));
  await pane.getByText('响应格式有误，正在请求模型重新判断并按格式返回', { exact: true }).waitFor();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ status: 'failed', phase: 'model', ended_at: Date.now(), error: { code: 'phoneAgent.model', params: { workerCode: 'model_failed', reason: 'model_request', exception: 'APIConnectionError', attempt: 3, networkCause: 'connection_reset', causeException: 'ConnectionResetError', osCode: 10054 } } }));
  await pane.getByText('诊断信息', { exact: true }).click();
  await pane.getByText('网络原因：连接被重置', { exact: true }).waitFor();
  await pane.getByText('请求次数：3', { exact: true }).waitFor();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ status: 'failed', phase: 'executing', steps: [{ index: 1, action: 'Launch', status: 'failed', message: null }], error: { code: 'phoneAgent.action', params: { workerCode: 'action_failed', reason: 'app_not_installed', appName: '多邻国', package: 'com.duolingo' } } }));
  await pane.getByText('目标应用未安装在当前设备上', { exact: true }).waitFor();
  await pane.getByText('目标应用：多邻国', { exact: true }).waitFor();
  await pane.getByText('应用包名：com.duolingo', { exact: true }).waitFor();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ phase: 'parsing', steps: [], error: { code: 'phoneAgent.protocol', params: { workerCode: 'parse_failed', reason: 'action_parameter_invalid', actionName: 'Tap', parameter: 'element' } } }));
  await pane.getByText('模型动作的参数缺失、类型错误或超出范围', { exact: true }).waitFor();
  await pane.getByText('模型动作：点击', { exact: true }).waitFor();
  await pane.getByText('无效参数：点击坐标', { exact: true }).waitFor();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ error: { code: 'phoneAgent.protocol', params: { workerCode: 'parse_failed', reason: 'response_syntax', actionName: 'Finish', exception: 'SyntaxError' } } }));
  await pane.getByText('模型动作：结束任务', { exact: true }).waitFor();
  await pane.getByText('模型动作语法不完整或无法解析', { exact: true }).waitFor();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ error: { code: 'phoneAgent.protocol', params: { workerCode: 'parse_failed', reason: 'finish_incomplete', actionName: 'Finish', exception: 'SyntaxError' } } }));
  await pane.getByText('模型返回了结束响应，但说明文字的引号或外层括号未闭合，格式纠正后仍不完整', { exact: true }).waitFor();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ status: 'running', phase: 'capture_retrying', error: null, ended_at: null }));
  await pane.getByText('截图暂时不可用，正在重新获取手机画面', { exact: true }).waitFor();
  await page.evaluate(() => window.__PHONE_AGENT_FIXTURE__.publish({ status: 'failed', phase: 'observing', error: { code: 'phoneAgent.action', params: { reason: 'screenshot_empty', attempt: 3, captureMethod: 'shell-T', imageBytes: 0, payloadKind: 'empty' } }, ended_at: Date.now() }));
  await pane.getByText('诊断信息', { exact: true }).click();
  await pane.getByText('截图方式：shell-T', { exact: true }).waitFor();
  await pane.getByText('数据字节数：0', { exact: true }).waitFor();
  await pane.getByText('返回数据类型：空数据', { exact: true }).waitFor();
  const storage = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  assert.ok(!storage.includes('fixture-key-never-use-as-real-key'), 'Key must not enter web storage');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await pane.getByRole('button', { name: '打开设置', exact: true }).click();
  assert.equal(await stepLimit.inputValue(), '2');
  assert.equal(await timeLimit.inputValue(), '1');
  assert.deepEqual(errors, []);
  console.log('PASS PhoneAgent browser fixture: settings, fixed provider, raw input, send, takeover/resume, terminal result, new task, stopping, dark/minimum layout and no key storage.');
} catch (error) {
  await page.screenshot({ path: path.join(output, 'failure.png') });
  throw error;
} finally {
  await browser.close();
  await server?.close();
}
