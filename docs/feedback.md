# 应用内反馈

反馈的入口：

- 侧栏底部的「反馈」，「设置 › 关于与更新」里的「反馈」。
- 托盘菜单的「发送反馈…」（Windows、macOS，docs/dictation.md §15.4）。
- 历史记录详情里「没有写入」提示旁的「反馈」。
- 界面有一部分画不出来时，错误提示里的「发送反馈」（docs/frontend.md §4）。

几个入口打开同一个对话框（2026-09-28 用户选定；从设置进入时它取代设置对话框，Windows 和 Linux 上则是设置窗口把它交给主窗口后关闭，docs/frontend.md「设置在自己的窗口里」），浮在当前页面上：选类型（问题 / 建议 / 其他），写描述，可选留联系方式，可选附上截图或录屏。运行日志默认附上，可以查看或取消（见下文「运行日志」）。发送前，对话框会列出随反馈附带的全部信息，桌面壳再把报告和附件发到反馈接口。按住对话框的页头可以拖动整个主窗口（遮罩盖住了标题栏）；遮罩只在按下和松开都落在它上面时才关闭对话框，与设置相同（docs/frontend.md）。

草稿放在对话框之外（`apps/desktop/src/app/feedback-draft.tsx`）：按 Esc、点遮罩或 × 关掉对话框，再打开时文字、类型、联系方式和已添加的附件都还在，直到发送成功或点「清空」。发送成功后弹出提示、清空草稿并关闭对话框。

手机的「设置」›「关于与更新」›「反馈」（Tauri 手机版在「设置」›「反馈」）是一张单栏表单，随附信息列在下方。截图和录屏从系统相册选择。页面打开和离开时各清一次暂存的附件，发送成功后提示用户并回到打开它的页面。Android 的 React Native 页面是 `apps/mobile-rn/src/screens/Feedback.tsx`，Tauri 手机版是 `apps/mobile/src/screens/Feedback.tsx`。两个壳和桌面共用 `voltip_cloud::feedback` 客户端。

## 运行日志

发布版没有终端，日志只写标准错误等于丢掉。各个应用把日志写在本机，反馈时自动附上最近的一段，用户可以先查看，也可以取消（`crates/voltip-logs`，桌面和两个手机壳共用）。Tauri 手机版不再发布，它也写日志，但反馈页不显示、不附带。

### 保存在哪里

- 数据目录下的 `logs/voltip-<日期>.log`，UTF-8 纯文本，每行是时间、级别、模块和内容。每天一个文件，超过 1 MiB 换到同一天的下一个编号。
- Android 版（React Native）写在 `noBackupFilesDir/logs/`：日志在用户发送之前只留在手机上。整个应用都不进入系统的云端备份（`app.json` 的 `allowBackup`），这个目录连直接传到新手机的数据也不包括。
- 最多保留 14 天，合计不超过 8 MiB，从最旧的开始删。系统时间调回后，日期晚于明天的文件也删掉。
- 用户可以随时删除文件或整个文件夹，下一行日志会重新建立它们。
- 级别：Voltip 自己的 crate 到 `debug`，其他库只记 `warn` 和 `error`；证书校验库 `rustls-platform-verifier` 不记，它的错误带有主机名，Voltip 自己那一行已写明是证书问题。标准错误（Android 上是 logcat）照常输出，级别由 `RUST_LOG` 或各壳的缺省值决定，与文件无关。
- 日志在进程启动时就开始收集，先留在内存里；单实例检查通过、数据目录确定之后才打开文件，所以第二次启动的进程不会写同一个文件。写文件在单独的线程上，键盘钩子和音频回调不等磁盘。退出前最多等 500 ms 把剩下的行写完。
- 崩溃（panic）的位置和原因、页面的脚本错误（`page_error`）也写进同一份日志。

### 记什么，不记什么

记录的是过程：Voltip 与系统的版本、手机的型号、听写写入的应用的标识（例如 `chrome.exe`）、设置的开关和种类、热键的按下与松开、录音的开始与结束和时长、识别与润色用了哪个服务商和模型、耗时、文字的长度、写入的方式与结果、连接的状态变化、错误的种类和状态码。

Windows 和 Linux 创建设置窗口时记录序号和建窗用时 `build_ms`。提前创建时这项计时在定位之前结束，按需创建时包含定位。首次打开和就绪日志的 `prewarmed` 表明是否使用了提前创建的窗口。`ready_ms` 从壳收到真实打开请求算到页面首次报告就绪，包含请求后仍需等待的建窗时间，不能与 `build_ms` 相加。`reveal_ms` 记录就绪后的显示与聚焦处理用时，`fallback` 表明是否曾超时显示。主窗口已隐藏或最小化时会记录取消显示。以上均为程序内部计时，未测量显示器上的第一帧。

桌面端在反馈页取日志时，先记录一次 Voltip 主进程的资源用量（`desktop process usage`）。`elapsed_ms` 是桌面端启动后经过的毫秒数，`cpu_ms` 是进程各线程在用户态和内核态累计使用的 CPU 毫秒数，多核同时工作时可以超过 `elapsed_ms`。`peak_rss_kib` 是本次运行中常驻内存的峰值，单位为 KiB，Windows 取工作集峰值。这一行不含独立运行的网页渲染进程或其他应用的用量。平时不轮询，系统无法提供计数时略过这一行。

下面这些不写进日志。新增一行日志时在调用处就要去掉，因为没有哪个过滤器认得出它们：

- 听写的文字、润色的结果、提示词、词典、规则和场景的名称与内容、剪贴板和输入框里的文字
- 服务返回的正文（可能重复用户说的话）；只记状态码、错误代码和长度
- 配对的设备、麦克风和扬声器的名字与系统标识（耳机的名字常常带着主人的名字）、窗口标题、用户选择的文件和文件夹的路径
- 名字会出现在错误文字里的错误，例如 `voltip_audio::AudioError`：只记它的种类（`kind()`）

错误信息里可能带出来的内容由 `Scrubber` 在写入前去掉：URL 除协议以外的部分、主机名、IP 地址、邮箱地址、用户主目录和路径里的用户名、本机的计算机名，以及各种形式的密钥与令牌。它们分别写成 `<address>`、`~`、`<user>`、`<name>` 和 `<key>`。

### 随反馈发送

- 打开反馈页时，页面用 `feedback_log` 取日志末尾最多 512 KiB（从完整的一行开始），显示它的时间范围和大小。「附上运行日志」默认打开。「查看」显示将要发送的全文，可以复制。
- 壳保留取回的这一段。`feedback_submit` 带 `log: true` 时发送的就是用户看到的那些行，之后写入的不会跟着发出去。
- 日志不占附件的名额，也不计入附件大小。它在报告和附件之后上传，附件没有传完时也照常上传；日志没有传完时报告仍然有效，回执的 `log` 为 `false`，页面提示「反馈已发送，但运行日志没有传完整。」。
- 打开 GitHub 问题页面不会带上日志。
- 用户也可以自己取用：桌面在「设置 › 关于与更新 › 运行日志」点「打开文件夹」（`logs_open`）；手机在同一位置把最近的日志分享给其他应用。

## Android 悬浮球粘贴日志

这是另一份日志，只记一次悬浮球粘贴的步骤，不写入文件，也不包含在运行日志里。


在 Android 的 React Native 应用中，用户可以在「设置」›「关于与更新」›「反馈」›「问题」中展开「悬浮球粘贴日志」，主动记录一次粘贴过程。悬浮球须在运行且已开启至少一种自动粘贴方式。悬浮球设置页保留上次粘贴结果，不显示调试开关或日志。

- 记录与发送分开。下一次悬浮球听写完成时停止记录，后续录音不覆盖预览。用户可以长按选中文字手动复制。采集和预览都不改写剪贴板。记录范围与清除条件见 `docs/dictation.md` §20.12。
- 「随反馈发送这条日志」默认关闭。用户打开后，页面把预览的这一条作为附文计入 `message`，标题和换行一并计入字数。取消附带不影响描述，另一条记录需要重新选择。日志不占附件名额，也不增加 `diagnostics` 字段。打开 GitHub 问题页面不会自动带上日志。
- `apps/mobile-rn/src/backend/paste-feedback.ts` 按原生格式校验字段、取值、顺序和长度，不发送未知内容。用户仍须填写非空描述，含附文的正文超过 5000 个 UTF-16 码元时提示缩短描述或取消附带，不截断原文。
- 附带日志时，发送前再次核对原记录。记录已变化则暂停发送。网络出错时保留当前页面的描述和日志选择，方便重试。报告已发送而附件上传失败（`attachments`）时，正文和其中的日志已经提交，清空本次选择以免重发。已发送的日志随报告入库，也可能出现在下文「新反馈通知」中。

## 发出去的内容

| 字段 | 内容 |
|---|---|
| `kind` | `bug` / `idea` / `other` |
| `message` | 去掉首尾空白的描述和用户主动附带的悬浮球粘贴日志（如有），合计 1–5000 个 UTF-16 码元 |
| `contact` | 可选，最多 200 个码元；留空就不发 |
| `diagnostics.app_version` | 应用版本 |
| `diagnostics.os` / `arch` | `windows` / `linux` / `macos` / `android`，`x86_64` / `aarch64` |
| `diagnostics.session` | 仅 Linux：`wayland` / `x11` / `xwayland` |
| `diagnostics.locale` | webview 解析出的界面语言，比如 `zh-CN` |
| `diagnostics.asr_provider` | 识别服务商的 id（`builtin`、`local`、`openai`…） |
| `diagnostics.local_model` / `compute` | 只在本机识别时带：模型 id、运行设备（`auto` / `cpu` / `gpu`） |
| `diagnostics.llm_provider` | 只在开着润色时带：服务商 id |
| `diagnostics.output_mode` | 下一次听写实际使用的输出方式 |
| `attachments` | 可选，用户添加的截图或录屏：每项是文件名、类型、字节数和 SHA-256，字节随后分块上传 |
| `log` | 运行日志（默认附上，可以取消）：字节数和 SHA-256，字节随后分块上传 |

Voltip 不自动附上主机名、密钥、端点地址、听写文字、历史、词典或规则，运行日志里也没有这些内容。`crates/voltip-cloud/src/feedback.rs` 根据核心当前状态生成诊断信息，页面用 `feedback_diagnostics` 在发送前展示这些字段。

## 附件

页面上的「添加截图或录屏」打开系统的文件选择框（手机上是照片选择器），桌面上也可以把截图直接粘贴到表单里。限制在页面、壳和接口三处一致（`packages/shared/src/schema.ts`、`crates/voltip-cloud/src/feedback.rs`、`services/feedback/src/validate.ts`）：

- 类型：`image/png`、`image/jpeg`、`image/gif`、`image/webp`、`video/mp4`、`video/webm`、`video/quicktime`
- 每份反馈最多 3 个；图片每个不超过 5 MiB，视频每个不超过 20 MiB，合计不超过 25 MiB
- 文件名只取最后一段路径，去掉控制字符和引号，最多 120 个字符（过长时保留扩展名）

页面先按类型和大小判断，超限的文件不会被读进内存；通过的文件以原始字节作为 IPC 请求体交给桌面壳（`feedback_attachment_add`，文件名百分号编码后放在 `x-voltip-name` 头，类型放在 `x-voltip-type` 头），桌面壳再检查一遍并暂存在内存里，返回一个 id。`feedback_attachment_remove` 删掉一个，`feedback_attachments_clear` 全部清空：主窗口启动时清一次（刷新过的 webview 不会留下占着名额的文件），「清空」草稿时再清一次；关掉对话框不清。`feedback_submit` 带上这些 id；报告发出后，暂存的文件就被丢弃。

拒绝原因以线上名返回，页面据此给出提示：`attachment_type`、`attachment_too_large`（也包括空文件）、`attachment_too_many`、`attachment_total`、`attachment_name`。发送时多两个原因：`storage_full`（接口的附件存储满了，报告没有发出）和 `attachments`（报告已经发出，但有附件没传完；页面照常清空表单，避免重复发送）。

## 地址是构建期机密

反馈接口的地址和应用令牌在编译时注入，和内置服务一样用 `option_env!`：

- `VOLTIP_FEEDBACK_URL`：完整地址，比如 `https://<feedback-host>/v1/feedback`
- `VOLTIP_FEEDBACK_TOKEN`：应用令牌，以 `Authorization: Bearer` 发送

发布构建从同名的 GitHub Secrets 读取（`.github/workflows/release-candidate.yml`，四条桌面腿和 Android 腿都带上），本地打包从 `.env.build` 读取。仓库和界面里都不出现这个地址；出错时的提示只写原因（`rate_limited`、`network`…），不写地址。没有配置地址的构建，对话框会改为提供仓库的 Issue 页面。

应用令牌就在发出去的安装包里，所以它只能挡住随手的滥用，防不住有心人。限流由接口负责。

## 接口

`services/feedback` 是一个 Cloudflare Worker，报告存进 D1（表结构见 `services/feedback/schema.sql`）：

- `POST /v1/feedback`：检查令牌、`Content-Type` 和体积（≤ 32 KiB），按上面的规则校验字段，多出来的诊断字段直接丢掉（新版应用加字段，旧接口也不会拒收）。同一客户端地址每小时最多 10 条，所有人合计每天最多 5000 条。客户端地址只存加盐哈希，只用于限流。成功时返回 `201 {"id": …}`；声明了附件或日志时再带上 `upload: {"token": …, "chunk_bytes": 1048576}`。接口收下日志时 `upload` 里另有 `log`，即日志的附件序号（3，在三个附件之后）；客户端只在看到它时上传日志，所以不认识这个字段的旧接口照常收下报告。日志最大 1 MiB。日志是应用自动附上的，所以声明有误、额度不够、没有附件库或附件库出错时只略过日志，不拒收报告。日志有自己的限额，不占附件的：同一客户端地址每天声明的日志合计不超过 10 MiB，全部日志不超过 60 MiB，超出总量时先删最旧的日志。附件另有两道限额：同一客户端地址每天声明的附件合计不超过 60 MiB（超出返回 429），附件库总量不超过 400 MiB（超出返回 `507 storage_full`，报告不入库）。
- `PUT /v1/feedback/<id>/attachments/<序号>/<块号>`：上传一个附件或日志的一块，每块 1 MiB（最后一块是余下的部分），带应用令牌和 `x-upload-token`。重传同一块会覆盖；所有块到齐后附件标记为完整。令牌不对返回 404，已完整返回 409，报告发出一小时后返回 410，长度或块号不对返回 400。客户端对网络错误和 5xx 每块最多试 3 次。过了这一小时仍没传完的附件连同已到的块，会在下一份带附件或日志的报告到来时删掉，不再占额度。日志保留 90 天，过期的也在这时删除；报告和用户添加的附件不受影响。
- `GET /v1/feedback?limit=&before=&state=`：用另一个管理员令牌（`ADMIN_TOKEN`）读回报告，按时间从新到旧，结果里不含地址哈希；每条带上附件列表（文件名、类型、大小、SHA-256、是否完整）和 `handled_at`（标记为已处理的时间，未处理为 `null`）。`state` 为 `open` 只列未处理的，为 `handled` 只列已处理的，省略或其他值列出全部；结果另带 `open`，即未处理的总数。没有配置管理员令牌时返回 404。
- `PUT /v1/feedback/<id>/handled`：用管理员令牌把一条报告标记为已处理，`DELETE` 取消标记；两者都可以重复调用，返回 `{"id": …, "handled_at": …}`，报告不存在时返回 404。标记存在 `feedback_handled` 表里，没有这一行的报告就是未处理的。
- `GET /v1/feedback/<id>/attachments/<序号>`：用管理员令牌下载一个完整的附件，以 `Content-Disposition: attachment` 返回，不在浏览器里直接打开。
- `GET /healthz`：返回 `ok`。

附件的字节存在另一个 D1 数据库（表结构见 `services/feedback/schema-files.sql`，绑定名 `FILES`），报告和附件各占一个数据库的容量上限。没有绑定 `FILES` 时，接口不接收附件（`503 attachments_unavailable`），纯文字反馈不受影响。

## 新反馈通知

启用 Telegram 通知后，报告入库时 Worker 通过机器人向运维者发送纯文本通知（`services/feedback/src/notify.ts`）。通知包含类型、`message` 的前 600 个 UTF-16 码元、应用版本与系统、界面语言、国家、附件个数、是否带有运行日志、是否留了联系方式、报告 id 和管理页面地址。正文开头可能包含用户选择附带的部分或全部粘贴日志。联系方式字段、附件和运行日志本身不进通知。通知在返回 `201` 之后发出（`waitUntil`），失败只记一行日志，不影响报告。

## 部署

Worker 需要的 secrets：`FEEDBACK_TOKEN`（与构建里的 `VOLTIP_FEEDBACK_TOKEN` 相同）、`IP_SALT`、可选的 `ADMIN_TOKEN`，以及可选的通知设置 `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`（机器人和它发往的会话，两个都设才发通知；会话 id 在给机器人发过 `/start` 后从 `getUpdates` 读到）与 `ADMIN_URL`（通知里附的管理页面地址）。D1 绑定名为 `DB` 和 `FILES`。部署到哪个账号、哪个域名由运维者决定，部署配置不放进仓库；`schema.sql` 可以在线上库上重复执行，新增的表随部署一起建好。

voltip.firlab.app 的管理页面（`/admin`，在 `sunerpy/firlab` 的 `voltip/` 下）用登录会话代为调用上面的读回、标记和下载接口，管理员令牌只保存在页面的服务端，不进浏览器。
