# 应用内反馈

侧栏底部的「反馈」和「设置 · 关于」里的「反馈」打开同一个对话框（2026-09-28 用户选定；从设置进入时它取代设置对话框，Windows 和 Linux 上则是设置窗口把它交给主窗口后关闭，docs/frontend.md「设置在自己的窗口里」），浮在当前页面上：选类型（问题 / 建议 / 其他），写描述，可选留联系方式，可选附上截图或录屏。发送前，对话框会列出随反馈附带的全部信息，桌面壳再把报告和附件发到反馈接口。按住对话框的页头可以拖动整个主窗口（遮罩盖住了标题栏）；遮罩只在按下和松开都落在它上面时才关闭对话框，与设置相同（docs/frontend.md）。

草稿放在对话框之外（`apps/desktop/src/app/feedback-draft.tsx`）：按 Esc、点遮罩或 × 关掉对话框，再打开时文字、类型、联系方式和已添加的附件都还在，直到发送成功或点「清空」。发送成功后弹出提示、清空草稿并关闭对话框。

手机的「设置」›「关于与更新」›「反馈」（Tauri 手机版在「设置」›「反馈」）是一张单栏表单，随附信息列在下方。截图和录屏从系统相册选择。页面打开和离开时各清一次暂存的附件，发送成功后提示用户并回到打开它的页面。Android 的 React Native 页面是 `apps/mobile-rn/src/screens/Feedback.tsx`，Tauri 手机版是 `apps/mobile/src/screens/Feedback.tsx`。两个壳和桌面共用 `voltip_cloud::feedback` 客户端。

## Android 悬浮球粘贴日志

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

Voltip 不自动附上主机名、密钥、端点地址、听写文字、历史、词典或规则。`crates/voltip-cloud/src/feedback.rs` 根据核心当前状态生成诊断信息，页面用 `feedback_diagnostics` 在发送前展示这些字段。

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

- `POST /v1/feedback`：检查令牌、`Content-Type` 和体积（≤ 32 KiB），按上面的规则校验字段，多出来的诊断字段直接丢掉（新版应用加字段，旧接口也不会拒收）。同一客户端地址每小时最多 10 条，所有人合计每天最多 5000 条。客户端地址只存加盐哈希，只用于限流。成功时返回 `201 {"id": …}`；声明了附件时再带上 `upload: {"token": …, "chunk_bytes": 1048576}`。附件另有两道限额：同一客户端地址每天声明的附件合计不超过 60 MiB（超出返回 429），附件库总量不超过 400 MiB（超出返回 `507 storage_full`，报告不入库）。
- `PUT /v1/feedback/<id>/attachments/<序号>/<块号>`：上传一个附件的一块，每块 1 MiB（最后一块是余下的部分），带应用令牌和 `x-upload-token`。重传同一块会覆盖；所有块到齐后附件标记为完整。令牌不对返回 404，已完整返回 409，报告发出一小时后返回 410，长度或块号不对返回 400。客户端对网络错误和 5xx 每块最多试 3 次。过了这一小时仍没传完的附件连同已到的块，会在下一份带附件的报告到来时删掉，不再占额度。
- `GET /v1/feedback?limit=&before=&state=`：用另一个管理员令牌（`ADMIN_TOKEN`）读回报告，按时间从新到旧，结果里不含地址哈希；每条带上附件列表（文件名、类型、大小、SHA-256、是否完整）和 `handled_at`（标记为已处理的时间，未处理为 `null`）。`state` 为 `open` 只列未处理的，为 `handled` 只列已处理的，省略或其他值列出全部；结果另带 `open`，即未处理的总数。没有配置管理员令牌时返回 404。
- `PUT /v1/feedback/<id>/handled`：用管理员令牌把一条报告标记为已处理，`DELETE` 取消标记；两者都可以重复调用，返回 `{"id": …, "handled_at": …}`，报告不存在时返回 404。标记存在 `feedback_handled` 表里，没有这一行的报告就是未处理的。
- `GET /v1/feedback/<id>/attachments/<序号>`：用管理员令牌下载一个完整的附件，以 `Content-Disposition: attachment` 返回，不在浏览器里直接打开。
- `GET /healthz`：返回 `ok`。

附件的字节存在另一个 D1 数据库（表结构见 `services/feedback/schema-files.sql`，绑定名 `FILES`），报告和附件各占一个数据库的容量上限。没有绑定 `FILES` 时，接口不接收附件（`503 attachments_unavailable`），纯文字反馈不受影响。

## 新反馈通知

启用 Telegram 通知后，报告入库时 Worker 通过机器人向运维者发送纯文本通知（`services/feedback/src/notify.ts`）。通知包含类型、`message` 的前 600 个 UTF-16 码元、应用版本与系统、界面语言、国家、附件个数、是否留了联系方式、报告 id 和管理页面地址。正文开头可能包含用户选择附带的部分或全部粘贴日志。联系方式字段和附件本身不进通知。通知在返回 `201` 之后发出（`waitUntil`），失败只记一行日志，不影响报告。

## 部署

Worker 需要的 secrets：`FEEDBACK_TOKEN`（与构建里的 `VOLTIP_FEEDBACK_TOKEN` 相同）、`IP_SALT`、可选的 `ADMIN_TOKEN`，以及可选的通知设置 `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`（机器人和它发往的会话，两个都设才发通知；会话 id 在给机器人发过 `/start` 后从 `getUpdates` 读到）与 `ADMIN_URL`（通知里附的管理页面地址）。D1 绑定名为 `DB` 和 `FILES`。部署到哪个账号、哪个域名由运维者决定，部署配置不放进仓库；`schema.sql` 可以在线上库上重复执行，新增的表随部署一起建好。

voltip.firlab.app 的管理页面（`/admin`，在 `sunerpy/firlab` 的 `voltip/` 下）用登录会话代为调用上面的读回、标记和下载接口，管理员令牌只保存在页面的服务端，不进浏览器。
