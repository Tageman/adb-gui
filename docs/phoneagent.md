# PhoneAgent 使用与开发说明

PhoneAgent 已接入原项目 React 页面、原有设置弹窗和 Tauri 后端，执行引擎复用固定版本的 Open-AutoGLM。

## 使用流程

1. 使用原项目已有设备功能连接、授权并选择 Android 手机。
2. 在左下角 **设置 → PhoneAgent** 填写智谱 API Key。服务固定为智谱 AutoGLM Phone，无需选择模型或填写地址。
   Windows 上若希望关闭或重启应用后仍能使用，先开启“在此设备安全保存密钥”，再点击“保存密钥”；密钥由 Windows 凭据管理器保存。不勾选时仅在本次应用进程有效，重启后需重新填写。保存后输入框会清空，请通过“已配置”状态确认配置是否存在。
   同页可设置“最大任务步数”（1–500，默认 30）和“任务最长时长”（1–120 分钟，默认 10）。输入后按 Enter 或点击其他位置自动保存；这两项使用原有设置存储，重启后保留。PhoneAgent 的恢复默认只还原任务限制，不删除密钥。限制在发送任务时固定，修改只对新任务生效，消息中会显示该任务实际使用的限制。
3. 打开左侧性能下方的 PhoneAgent，输入任务并发送。点击示例仅填入草稿。
4. 页面展示阶段、动作步骤和模型最终结果。需要人工登录时，在手机完成操作后点击“已完成，继续”。
5. 运行时可以停止；停止只阻止后续操作。新任务清空当前会话视图，不会重置手机画面。

任务始终使用发送时的设备。切换原项目设备选择器不会改变已有任务目标。首期同一时刻只允许一个任务，同一手机上与任务冲突的操作会被拦截。

“执行已结束”表示模型以有效的 finish 动作结束执行，不是独立的任务目标达成证明。请结合最终回复与手机画面判断结果。结构错误、ADB 失败、超时等仍显示为失败或上限状态。

任务失败时，页面会显示失败阶段（预检、获取画面、请求模型、解析模型动作或执行手机动作），并自动展开步骤，标出已完成/失败/已中断。展开“诊断信息”可查看 Worker 错误代码，以及存在时的 HTTP 状态、服务错误码、异常类型或 ADB 操作/退出码。某一步已经出现不表示它执行失败，应同时看步骤状态和失败阶段；例如滑动已完成后，下一次模型请求仍可能失败。

诊断信息不记录 API Key、模型内部推理、截图、完整请求/响应、异常消息或原始命令参数。此次修改无法恢复此前已丢弃的异常详情，请重启开发进程后重新执行任务，若仍失败，提供新页面的失败阶段及诊断信息。

解析阶段现兼容 SDK 常见的 XML/代码块包装和多行指令，且优先读取明确的 answer，避免把推理中的动作示例当作要执行的指令。仍只执行一个经过类型和范围检查的字面量动作。解析失败会区分空回复、语法问题、回复结构、不支持的动作、参数错误；诊断中会显示识别到的模型动作和无效参数名。Interact 会等待用户在手机上选择并继续；Note/Call_API 是上游占位接口，当前执行器不提供，运行提示词已明确说明。

截图暂时为空或损坏时，最多重试两次；最后一次使用备用的 shell -T 截图通道。针对模拟器已复现的 PNG 换行转换，仅在命中已知文件头时恢复一次，并校验 PNG 完整性和像素解码。重试不重放已完成动作，所有截图只在内存中处理。若系统明确拒绝截图则停止；失败诊断会显示截图方式、次数、返回数据类型和字节数。未获取到有效图像时不会上传假图或旧图。

`APIConnectionError` 表示模型客户端遇到网络连接异常，不能仅凭该类型确定是代理、DNS、TLS 还是连接重置。页面现会在重试期间显示提示；最终失败时尽量补充请求次数、网络原因、底层异常类型和系统错误码。保留系统代理和 TLS 验证配置，无法确认原因时显示“未能进一步识别”。

打开应用前会检查名称映射、应用安装和启动入口。适配层支持“多邻国”中文别名（映射到上游 SDK 的 Duolingo / `com.duolingo`），也支持已知应用名称的大小写、前后空白以及 SDK 已知包名；不会模糊猜测其他应用。失败诊断会区分名称未知、未安装和无启动入口，并显示经过脱敏的目标应用及包名。上游 vendor 源文件保持不变。

ADB Keyboard 输入预热会发送空文本。已修复空字符串经 `adb shell` 丢失、导致 Android 报 `Argument expected after "msg"` 并退出 255 的问题。Worker 为这一个已知空参数保留远端引号，普通文字的 base64 数据保持原样；真实失败仍会终止任务。2026-11-03 在 emulator-5554 上对比验证原命令退出 255、修复后的 Worker 空广播退出 0，另有 35 项 Python 测试、536 项前端测试及构建通过；未发送实际文本或调用模型。更新后需重启开发进程，让新任务使用修复代码。

## 环境

- Android 手机需开启并授权 USB 调试，安装并启用 [ADB Keyboard](https://github.com/senzhk/ADBKeyBoard)。预检仅检查所选设备，不调用模型。
- 云端使用 `https://open.bigmodel.cn/api/paas/v4` 和 `autoglm-phone`；前端输入和环境变量不能替换它们。
- Windows 可以选择使用系统凭据管理器记住密钥。不勾选时只在当前应用进程内保存；macOS/Linux 当前使用会话密钥。
- 密钥不写入普通设置、浏览器持久化存储、任务快照或子进程命令行。
- 最大步数和任务总时长可在设置中修改，默认仍为 30 步 / 10 分钟。Python Agent 配置、执行循环和截止时间，以及 Rust 的步骤校验和任务监督均使用发送时的同一份限制。任务时长包含模型请求、重试、操作与人工等待；总时长先达到时会停止。每次模型 HTTP 请求仍为 60 秒、人工等待最多 5 分钟。遇到连接异常时最多额外重试两次（等待 1 秒和 2 秒），只重试当前模型请求，不重放已完成的手机动作。等待期间可停止；超时、证书验证失败或 HTTP 鉴权错误不会触发此重试。
- 执行需要上传手机截图到智谱服务。聊天结果仅保留在当前应用会话，重启后不保留。

## 开发启动

推荐 Windows 使用 Rust MSVC 工具链、Visual Studio C++ 桌面开发工具与 Windows SDK，按 Tauri 原项目要求配置开发环境。

```powershell
pnpm install --frozen-lockfile
pnpm phoneagent:prepare
pnpm tauri dev
```

运行时准备是显式的构建步骤，不在应用启动时下载依赖。准备脚本使用 Windows x64 Python 3.12.10 嵌入式发行版和完整的 `phone-agent-worker/requirements-lock.txt`；先在 `.preparing` 目录准备并验证，再写入 `.ready` 标记并移到最终目录。失败后可以重试。

当前工作目录已经准备好 `src-tauri/resources/phone-agent-runtime/`。重新获取源码或换机器时，需要重新执行准备步骤。不要把本机 `.local` 工具链、虚拟环境或 API Key 纳入源码提交。

Worker 通过 Python `-B` 参数关闭字节码缓存写入；根目录 `.taurignore` 同时排除 Python 缓存及其临时文件，防止依赖导入触发 Tauri 重启并中断任务。嵌入式 Python 的 `._pth` 会隔离环境变量，因此不能只设置 `PYTHONDONTWRITEBYTECODE`。更新此配置后，先用 Ctrl+C 停止旧的 `pnpm tauri dev`，再重新运行启动命令。其他源码修改仍会正常触发开发重启。

Windows 开发版在未找到系统/Android SDK 的 ADB 时，直接使用 `src-tauri/resources/windows/adb.exe`，避免日志进程占用 Tauri 下次构建要覆盖的 `target/debug/windows/adb.exe`。发行版仍使用打包资源。如果旧版本启动报 `resources/windows/adb.exe ... os error 32`，检查残留进程的完整可执行文件路径；只清理本项目构建目录中已确认的残留进程，避免全局 `taskkill /IM adb.exe` 或 `adb kill-server` 中断其他工具。

2026-11-03 已清理确认的旧构建目录残留 logcat，并验证正常资源复制构建通过；源码目录的只读 ADB 监听进程保持运行时，再次构建同样通过。随后原生路径测试、9 项 PhoneAgent 测试、格式和 Clippy 检查通过，本次检查无需跳过资源复制。

开发时也可以显式使用独立虚拟环境：

```powershell
python -m venv .phone-agent-venv
.phone-agent-venv/Scripts/python.exe -m pip install -r phone-agent-worker/requirements-lock.txt
$env:ADB_GUI_PHONE_AGENT_PYTHON = (Resolve-Path .phone-agent-venv/Scripts/python.exe).Path
pnpm tauri dev
```

该解释器覆盖只对 debug 构建有效。发行版只使用打包的私有运行时，不自动调用系统 Python。

## 验证

```powershell
pnpm test
pnpm build
src-tauri/resources/phone-agent-runtime/python.exe -m unittest discover -s phone-agent-worker/tests -v
cargo check --manifest-path src-tauri/Cargo.toml
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

浏览器测试使用确定性模拟 IPC，不控制真实手机、不调用模型：

```powershell
pnpm exec playwright install chromium
pnpm test:phoneagent:browser
```

也可设置 `PLAYWRIGHT_EXECUTABLE_PATH` 使用本机 Chrome。测试自动启动独立 Vite 服务并在退出时回收，截图输出到 `artifacts/phoneagent/`。`PHONE_AGENT_URL` 可选，用于已有的测试服务。

## 本次验证记录

- React：53 个测试文件、522 项测试通过；生产构建通过。
- Python：18 项测试通过，开发虚拟环境和准备好的嵌入式 Python 均已运行。测试使用真实固定 SDK与模拟模型/ADB，覆盖畸形 finish、ADB 非零退出、停止、接管、超时与密钥脱敏。
- 浏览器：原有设置入口、固定服务、发送、接管/继续、新任务、停止、输入文本转义、密钥不落入 Web Storage、深色主题与 900×600 窗口均通过。
- Rust：`cargo check --offline`、`cargo fmt --check` 通过。Clippy 在 Rust 1.99.1 下通过 `-D warnings -A deprecated`，其中豁免的是原项目两处 Atomic::fetch_update 的弃用警告，未修改其行为。
- 原生单元测试可编译，但本机 GNU 测试程序启动遇到 `STATUS_ENTRYPOINT_NOT_FOUND`，未取得原生测试运行通过的结果。完整 GNU 构建另遇到原项目 cdylib 导出数量超过 PE 限制，未通过修改原项目 crate-type 来绕过；请在标准 MSVC 环境运行原生测试和安装包验证。
- 未执行真实模型请求、手机任务或 Windows 凭据写入测试；API 权限、真机任务成功率和安装包在干净机器上的行为尚未验证。
- macOS/Linux 的私有运行时、平台资源与发行验证未完成。当前准备脚本仅面向 Windows x64。

## 2026-11-03 缓存重启问题修复验证

- 在实际嵌入式 Python（`isolated: 1`）中用 `-B` 导入新建测试模块及 OpenAI/PIL/requests，确认 `sys.dont_write_bytecode` 为真且未生成测试模块的 pyc 或缓存目录。
- 18 项 Python 回归测试和 7 项 PhoneAgent 原生测试通过；原生测试使用本机新安装的 MSVC 工具链，格式检查通过。
- Clippy 通过 `--all-targets -- -D warnings -A deprecated`。运行中的 ADB 占用构建资源导致普通资源复制报错，因此此次仅为 lint 使用进程内 `TAURI_CONFIG={"bundle":{"resources":null}}` 跳过复制；项目配置和发行资源未更改。
- 未发送真实模型请求。需停止并重新启动旧开发进程后，验证实际任务不再被缓存变化中断；保留密钥需要显式开启 Windows 安全保存。

## 2026-11-03 失败诊断验证

2026-11-03 另完成失败诊断验证：21 项 Python 测试、9 项 PhoneAgent 原生测试和原生错误中英文契约测试通过；522 项前端测试、生产构建及浏览器模拟流程通过。新增用例区分“滑动 ADB 失败”和“滑动完成后模型 HTTP 400 失败”，并检查诊断脱敏。浏览器脚本为本地服务禁用测试浏览器的系统代理，确保 localhost 连通；未改变应用网络配置。没有用真实模型重现用户此前的故障。

## 网络连接容错验证（2026-11-03）

25 项 Python 测试、10 项 PhoneAgent 原生测试、522 项前端测试、生产构建、格式和 Clippy（保留原有 deprecated 豁免）通过。浏览器模拟验证了重试提示、请求次数及网络原因的中英文契约对应字段；测试通过 Vite 程序接口创建并关闭本地服务。用例覆盖瞬时连接失败恢复且不重放动作、最多三次请求、停止打断退避、证书/鉴权错误不重试。真实模型任务未复现；未使用用户密钥或上传截图。无密钥 HTTPS 探测当前返回 401，仅证明当时可达，不代表鉴权失败或链路持续稳定。

## 可配置任务限制验证（2026-11-03）

536 项前端测试、32 项 Python 测试、13 项 PhoneAgent 原生测试及错误翻译契约测试通过；构建、格式、Clippy（原有 deprecated 豁免）和浏览器模拟流程通过。验证了旧设置默认兼容、非法数值拦截、保存重载、恢复默认保留密钥、运行任务限制冻结、1 步停止、31 步执行及模拟时钟下的配置时长截止。未调用真实模型或执行手机任务。

## 完成响应与格式纠正（2026-11-04）

收到合法的 `finish(message="…")` 后会立即结束。模型若只返回自然语言完成说明，或动作语法不完整，客户端会用本轮已有截图和任务上下文最多请求一次格式纠正。纠正只增加模型请求，不重复已完成的手机动作，也不新增任务步骤；该请求仍受任务总时长和停止控制约束。连续格式错误会停止并显示诊断，语法错误的 finish 候选会标明“模型动作：结束任务”。界面的“执行已结束”表示模型报告结束，并不代表客户端独立验证过目标。

此前那条京东任务的原始模型响应没有保留，不能据此确定它是否在报告完成。适配器已修正 SDK 将思考中的动作示例优先截取的兼容问题；不带 answer 标签的最终响应也按思考区块结束后的正文解析。没有使用真实密钥调用模型或重跑手机任务。

验证：55 项 Python 测试、16 项 PhoneAgent 原生测试及错误翻译契约、536 项前端测试、生产构建、格式、Clippy（原有 deprecated 豁免）和浏览器模拟流程通过。用例覆盖完成后不再请求下一动作、格式纠正不重放已完成操作、纠正次数上限、停止与总时长截止，以及结束响应的脱敏诊断。

## 结束响应引号兼容（2026-11-04）

结束响应现在兼容完整 `finish(message=说明文字)` 中的未转义内部引号、中文外层引号和全角括号。说明文字仅用于显示，不作为代码执行。仍要求外层引号和括号完整；多条调用、额外参数及响应尾部解释会被拒绝。真正未闭合的结束响应经过一次格式纠正仍失败时，会显示具体的未闭合诊断。

这修复了与上游 SDK 将结束说明直接按文本提取的兼容差异。此前用户任务的原始响应未保存，无法证明它恰好使用了上述格式；真实任务仍需重试验证。

验证：59 项 Python 测试、补充的 18 项解析/worker 定向测试、536 项前端测试、生产构建及浏览器模拟流程通过。浏览器首次启动退出，重试通过。没有调用真实模型或执行手机操作。

## 源码与资源来源

原项目基线为 `Tageman/adb-gui@551378349357f8d9d857fd2bf621adfae029d5d4`。由于 Git 网络连接失败，本目录通过已连接的 GitHub 工具恢复代码，不包含原仓库 Git 历史；部分与 Windows 实现无关的历史任务、文档图片和其他平台二进制未恢复。

Open-AutoGLM 固定为 `86f55382982fb054e8fc98ca80609dff8a2cdc3c`，源码、Apache LICENSE 与来源记录位于 `phone-agent-worker/vendor/`。应用保留原项目的 AGPL LICENSE。

原提交的 Windows ADB 下载持续超时，因此本目录内置 ADB 从 Google 官方 Windows Platform Tools 恢复，版本为 **37.0.1-15733141**；其 DLL、NOTICE 和 source.properties 一并保留于 `src-tauri/resources/windows/`。ADB 只执行过版本检查，未运行手机任务。

本次不提交、推送或发布远程仓库，不提供已验证的发行安装包。使用标准 MSVC 环境完成原生运行与真机验证后，再进行正式发行。
