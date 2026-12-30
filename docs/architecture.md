# 架构（Tauri + Rust + React + TypeScript + Tailwind）

> 本文描述仓库当前的分层、边界与数据落地。协议细节见 `docs/protocol.md`，配对见 `docs/pairing.md`，听写流水线见 `docs/dictation.md`，前端见 `docs/frontend.md`。

## 1. 分层

```
apps/desktop  (Tauri 2 · Windows / macOS · React 19 + TS + Tailwind 4)
apps/mobile   (Tauri 2 · Android · 同一套 React 代码，移动端路由)
packages/ui       设计系统：十套主题令牌、原子组件
packages/shared   TS 侧协议类型 / IPC 契约 / 状态机类型（与 Rust `voltip-protocol` 一一对应）

crates/voltip-protocol   版本化线协议（version 字段、tagged enum、CBOR/JSON 编解码、PairingTicket）
crates/voltip-crypto     Noise_XX_25519_ChaChaPoly_SHA256 握手/传输、指纹与 Safety Code、随机数
crates/voltip-identity   长期 Device Identity、SecretStore trait（keyring / 内存 / 加密文件）、TrustedDevice 存储
crates/voltip-pairing    配对状态机（sans-IO）：会话、二维码票据、6 位短码、过期、一次性、防重放
crates/voltip-transport  连接状态机、重连策略、到中继的 WebSocket 链路（心跳、reconnect_now）、SecureChannel
crates/voltip-relay      可选中继服务（axum WS）：会话/短码索引、限流、失败计数、只转发密文
crates/voltip-core       应用外观层：把 identity + pairing + transport + trusted store 组合成 CoreCommand → CoreEvent；Hotkey 解析/规范化与 Settings.hotkey
crates/voltip-tauri-bridge  UiCommand / UiEvent / UiState：webview 看到的唯一契约；Bridge::publish 让 shell 自己产生的状态（热键注册结果）并入同一状态流
crates/voltip-audio      麦克风枚举与输入电平（cpal：WASAPI / CoreAudio / ALSA / Android AAudio），纯 DSP 可脱离硬件测试
crates/voltip-logs       本机的运行日志（docs/feedback.md「运行日志」）：进程的 tracing 订阅者，逐行去掉地址、主目录和密钥后由单独的线程写进数据目录的 logs/，限制大小和天数；反馈时取末尾的一段。桌面壳和两个手机壳使用
crates/voltip-reply      服务拒绝请求时说了什么（docs/dictation.md §3.12）：各服务商错误体的代码与消息，合并空白、遮住密钥与账号后显示在悬浮窗、历史和测试连接里
crates/voltip-access     设备票据（docs/pairing.md「设备票据」）：CI 编入的构建密钥，向 voltip-auth 证明版本、续 1 小时的票据；传输层把它给构建自带的中继，计量把它给内置服务
crates/voltip-net        网络代理（docs/dictation.md §24）：跟随系统 / 不使用 / 手动的代理计划，reqwest 客户端每个请求都按它走，WebSocket 连接经它打开 TCP 流（HTTP CONNECT、SOCKS5）
crates/voltip-cloud      云端识别与润色（voltip-asr、voltip-refine 的客户端；阿里云百炼的实时模型经 WebSocket 推流）作为核心的 Transcriber / Refiner / StreamingTranscriber 端口，桌面与手机共用
crates/voltip-serve      本机语音服务的 HTTP 层（axum）：OpenAI 兼容的 /v1/audio/transcriptions、令牌、准入、边收边解码的 WAV 上传；处理在 voltip-core 的 serve 模块（docs/dictation.md §23）
crates/voltip-home       家居 take 的 Home Assistant 客户端（docs/dictation.md §36）：实现核心的 HomeAssistant 端口，每次调用单独连接 /api/websocket（tokio-tungstenite，wss 只信任 Mozilla 的根证书），用长期访问令牌登录后读 get_config、运行 assist_pipeline/run 或读三个注册表的名称；局域网地址经 voltip-net 直连，其他地址跟随代理计划
crates/voltip-focus      写入确认的焦点控件读取（docs/dictation.md §28）：Windows UI Automation、macOS 辅助功能接口、Linux AT-SPI，各在自己的工作线程上、有读取期限；判定规则在 voltip-platform 的 insert_check::rules（核心重导出）。与 voltip-hooks 一样单独成 crate，CI 不构建整个应用也能在真实桌面上跑它的测试
crates/voltip-overlay    悬浮窗的层级与透明（docs/dictation.md §32、§37）：每次显示和每个阶段把悬浮窗放回最上层而不激活它，Windows 显示时用线程钩子拒绝激活（§32.5），用 SetWindowPos(HWND_TOPMOST) 并在显示期间用 WinEvent 钩子再抬起，macOS 用状态栏级别，X11 用叠放顺序；Windows 上每次显示和每个新状态重新应用 blur-behind，dwm.exe 重启后透明区不再变黑。与 voltip-focus 一样单独成 crate，CI 不构建整个应用也能在真实桌面上跑它的测试
crates/voltip-apps       应用的图标与名称（docs/dictation.md §18.2 的应用 id）：图标是 64 像素以内的 PNG 或应用自己的 SVG。Windows 从窗口的进程或按 id（开始菜单的应用、App Paths、正在运行的进程）找到程序文件，取文件里的图标，没有时取应用包的徽标，名称取开始菜单里代表这个程序的条目，没有时取版本资源的 FileDescription；macOS 取应用包的图标；Linux 按桌面文件与图标主题查找，找不到时读窗口的 _NET_WM_ICON，名称取桌面文件的 Name。不启动任何程序，读到的内容都有大小上限。与 voltip-focus 一样单独成 crate，CI 不构建整个应用也能在真实系统上跑它的测试
crates/voltip-media      导入的音视频文件（docs/dictation.md §31）：Symphonia 读容器并解码（Opus 用 opus-rs），逐块混成单声道、重采样到 16 kHz，写成长录音的录音格式；作为核心的 MediaDecoder 端口，桌面壳与 --transcribe-file 共用
crates/voltip-refine-eval  AI 润色提示词评测的请求与摘要（docs/refine-eval.md）：按应用的做法组装每条样例的润色请求，计算每个预设和场景的摘要；测试在提示词与上次评测的记录不符时失败。评测本身（Bedrock、判定、报告）只手动运行（`make refine-eval`）
apps/desktop/src-tauri   桌面 shell：全局热键（tauri-plugin-global-shortcut）、悬浮胶囊窗口（预热、事件驱动）、无边框主窗口、设置窗口（Windows、Linux，`settings_window.rs`）、音频电平 Channel；设置里打开本机服务时经 voltip-serve 监听 127.0.0.1
apps/server              无头服务端 voltip-server（Linux x64 tar.gz）：命令行、只读地读 App 的数据目录与系统钥匙串，没有 GUI 和音频依赖
```

依赖方向只允许向下：`apps → core → {pairing, transport, identity} → {crypto, protocol}`；`voltip-net` 在最底层，`transport`、`asr`、`refine`、`asr-local`、`cloud` 和 `core` 都依赖它，它不依赖任何 Voltip crate；`voltip-reply` 同样在最底层，只有 `asr`、`refine` 和 `cloud` 依赖它；`voltip-logs` 也在最底层，只有 `cloud`（反馈）和各个壳依赖它，其他 crate 只用 `tracing` 写日志；`voltip-access` 也在最底层（HTTP 客户端由壳注入），`transport`、`core`、`cloud` 和 `apps/server` 依赖它；`relay` 只依赖 `protocol`，不依赖 `crypto`（它拿不到、也不需要会话密钥）。`voltip-serve` 是 `voltip-core` 之上的适配层（实现核心的 `ServeHost` 端口，调用 `SpeechService`），只有桌面壳和 `apps/server` 依赖它。`voltip-media` 同样在 `voltip-core` 之上（实现 `MediaDecoder` 端口，借用 `voltip-serve` 的重采样器），只有桌面壳依赖它。`voltip-focus` 只依赖 `voltip-platform`，桌面壳把它包成核心的 `FocusReader` 端口。`voltip-overlay` 不依赖任何 Voltip crate，只有桌面壳依赖它。`voltip-apps` 只依赖 `voltip-platform`（应用 id 的写法），供桌面壳使用。`voltip-home` 同样在 `voltip-core` 之上（实现 `HomeAssistant` 端口），依赖 `voltip-core` 与 `voltip-net`，只有桌面壳依赖它（`CoreConfig.home`）；手机和 `apps/server` 不接 Home Assistant。

## 1.1 原生优先（硬约束）

- **凡是系统能力都在 Rust 里做**：全局热键、音频设备与电平、文本注入、窗口管理、剪贴板、文件。webview 只渲染与收集输入；浏览器 API（`getUserMedia`、`navigator.keyboard`…）不作为正式实现，只能是浏览器预览的降级。
- **Rust → webview 的通道按语义选**：离散状态变化（设置、设备列表、配对、热键注册结果）走 `voltip://event` 事件总线并折叠进 `UiState`；**连续流**（电平帧、进度、识别流）走 `tauri::ipc::Channel`，由发起该流的 command 返还，随 command 生命周期结束；一次性查询走 command 返回值。事件总线不承载 30 Hz 以上的数据。
- **shell 自己产生的状态**（热键注册 / 按下 / 录制态）经 `Bridge::publish` 并入 `UiState`，`core_state` 与事件流始终一致；webview 不维护第二份真相。
- **窗口的状态不丢变化**（docs/dictation.md §33）：窗口先让事件监听生效再取 `core_state`，回答之前到达的事件按到达顺序折叠到回答上；核心的事件与 `Bridge::publish` 的事件都在状态锁里折叠并广播，窗口收到的顺序与缓存一致；转发落后或某个事件没能送到窗口时，`Bridge::forward` 紧接着发整个状态。
- **录制快捷键时挂起自己的热键**（`hotkey_capture`）：`RegisterHotKey` 会吞掉已注册的组合键，不挂起就永远录不到同一个键。
- **悬浮胶囊窗口**启动即预热（隐藏，`state=blank`），之后只 show / hide；状态经窗口事件 `voltip://overlay` 下发而非导航；隐藏前先画空一帧。窗口不取焦点，因此取消键只能是「监听期间临时注册」的热键（尚未实现）。
- 客户端禁用浏览器右键菜单（可编辑控件除外），主窗口无原生装饰，40 px 标题栏即工具栏。

## 2. 关键边界

| 边界 | 规则 |
|---|---|
| Rust ↔ TS | 只经 Tauri command / event / `ipc::Channel`；TS 不做任何密码学，也不实现系统能力；`packages/shared` 的类型镜像 Rust 的 serde 输出，用 zod 校验，`packages/shared/src/fixtures/ipc/*.json` 由 Rust 契约测试生成 |
| UI ↔ Transport | UI 只见 `CoreEvent`（状态机快照 + 设备列表），不见 socket |
| Crypto ↔ 业务 | `voltip-crypto` 只暴露 `Handshake` / `SessionCipher` / `SafetyCode`；业务层不拼 nonce、不选算法 |
| Relay ↔ 协议 | Relay 只解析 `RelayFrame`（控制帧），`Forward.payload` 是不透明字节 |
| Endpoint | 生产地址不进源码：`VOLTIP_RELAY_URL` 由构建期注入（Tauri config `build.beforeBuildCommand` 读环境变量写入 `relay.json`），运行时可被用户设置覆盖；默认可完全不开启 Relay |

## 3. 数据落地

| 数据 | 位置 |
|---|---|
| Identity 私钥 | 平台安全存储：Windows Credential Manager / macOS Keychain（`keyring`；macOS 发布包按构建建条目，应用内更新时交接，见 `docs/runbook.md` 发布），Android Keystore（移动端 `SecretStore` 实现），测试用内存实现 |
| Trusted devices | `app_data_dir/trusted-devices.json`（只含公钥指纹、名称、平台、last_seen、connection_type） |
| Settings | `app_data_dir/settings.json`（主题、relay url、热键等） |
| 后台运行和关闭偏好 | `app_data_dir/startup.json` 只记录本机选择及恢复方式确认。登录启动由当前系统账户登记 |
| 个人词典 | 初始沿用 `dictionary.json`，启用方案后由 `dictionary-profiles.json` 保存所有词典及选择。手机镜像只收到当前词条 |
| 录音稿编辑 | `history.sqlite3` 中独立的 `history_edits` 表。与原记录一起删除，编辑稿随备份导出，草稿只留本机 |
| 主窗口的大小 | `app_data_dir/window.json`（逻辑像素，用户调整过才有；不进备份和手机同步，`docs/frontend.md` §4） |
| 自动提示的记录（新功能介绍、GitHub Star 邀请、公众号卡片） | `app_data_dir/prompts.json`（`voltip_core::prompts::PromptRecord`：已看过的版本、成功听写的次数、天数和录音时长、每天的名额、两种提示显示过的时间和回答；原子写入，解析不了时改名为 `prompts.json.invalid`。电脑和手机各有一份，不进备份和手机同步，不联网，`docs/dictation.md` §40） |
| 设置窗口的大小和位置（Windows、Linux） | `app_data_dir/settings-window.json`（用户移动或调整过才有；不进备份和手机同步，`docs/frontend.md` §4） |
| 手动代理的密码 | 平台安全存储的 `network-proxy-password` 条目，与服务商密钥相同；`settings.json` 只有方式、地址、用户名和不使用代理的地址（`docs/dictation.md` §24.3） |
| Home Assistant 的长期访问令牌 | 平台安全存储的 `home-assistant-token` 条目（`HOME_TOKEN_ENTRY`），启动时读一次；不进 `settings.json`、`UserSecrets`、日志、备份和手机同步（`docs/dictation.md` §36.4） |
| Home Assistant 的地址、管线与家居快捷键 | `app_data_dir/settings.json` 的 `home`（`url`、`pipeline`，没有设置时为 `{}`）与 `home_hotkey`（没有设置时不写出，§36.9） |
| Home Assistant 的名称（家居术语包）与对话 id | 只在内存；名称在启动时、保存设置后和「立即同步」时重新读取，对话 id 保留 5 分钟（§36.2、§36.5） |
| 历史里出现过的应用的图标 | `app_data_dir/app-icons/<应用 id 的 SHA-256>.png` 或 `.svg`（0600）；清空历史时全部删除，历史关闭后不再增加；只在这台电脑，不进备份和手机同步（`docs/dictation.md` §18.12） |
| 本机语音服务的令牌 | `app_data_dir/serve/token`（0600；桌面 App 与 `voltip-server` 共用，`docs/dictation.md` §23.7） |
| 本机语音服务的临时上传 | `app_data_dir/serve/uploads/`（解码后的 16 kHz PCM，请求结束即删除，启动时清理残留） |
| Pairing session | 只在内存；过期或用完即销毁 |

## 4. 构建与配置

- Rust 1.98 stable（`rust-toolchain.toml`），Tauri 2.12，React 19，Vite 8，Tailwind 4，Vitest 5。
- 环境：debug 构建默认 `ws://127.0.0.1:47830/ws`；发行构建的 `wss://…/ws` 只在 GitHub secret `VOLTIP_RELAY_URL`（本机 `.env.build`）里，构建期注入，源码只有 dev 默认值与"未配置 = 关闭 Relay"。
- 覆盖率门：Rust `cargo llvm-cov` 过滤行覆盖 ≥ 90%（排除 `main.rs`、平台 keychain 胶水、Tauri app crate）；TS `vitest --coverage` 行/分支/函数/语句 ≥ 90%（排除 `bootstrap.tsx`、`vite-env.d.ts`）；React Native 手机端 `jest --coverage` 同样四项 ≥ 90%（排除启动原生外壳的 `Root.tsx`）。
