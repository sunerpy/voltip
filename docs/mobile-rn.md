# 手机端 React Native 版（2026-10-07 设计）

> 状态：0.0.50 起是 Android 应用本身（用户 2026-10-09 决定：Google Play 上架 RN 版，GitHub 发布不再构建、发布
> Tauri 的手机包，RN 改用 Tauri 版的包名 `dev.voltip.mobile`），发布为 `Voltip_<版本>_android_arm64.apk` 与上架
> Google Play 用的 `.aab`，名称 Voltip。0.0.46 至 0.0.49 它以 `Voltip-RN_<版本>_android_arm64.apk`（包名
> `dev.voltip.mobile.rn`）与 Tauri 手机端并行发布。`apps/mobile`（Tauri + WebView）的代码还在仓库里，但不再构建
> Android 包。两者共用 Rust 核心与 `@voltip/shared` 的 IPC 契约。从 Tauri 版升级见 §1.1。

## 1. 为什么、做什么

- 用户 2026-10-04 的反馈：手机端「没有原生感」。WebView 里的控件再怎么调，也只是网页模拟的样式；
  React Native 渲染的是系统原生 View（`TextView`、`RecyclerView` 式列表、系统转场与水波纹），无障碍
  树和 Android 的返回手势也是原生的。
- 目标：功能与 `apps/mobile` 0.0.44 对齐的 RN 版，界面按 Material Design 3 重新设计，先在 AWS Device
  Farm 真机上跑通，再交给用户安装验收。
- 不在本次范围：iOS、本地模型（手机本来就没有）。0.0.50 没有检查更新（更新状态固定为 `disabled`，关于页不显示
  更新卡片）；用户 2026-10-09 选择在之后的下一个 PR 里补上，0.0.51 起 `rust/src/update.rs` 移植了 Tauri 版的检查
  更新（docs/dictation.md §20.9）。2026-10-08 起接入 CI 与发布候选，发布的 APK 与 AAB 用发布密钥
  签名（§6）；本机构建默认仍用 Android 调试密钥签名，这样的包不能被发布版覆盖，要先卸载。

### 1.1 从 Tauri 手机端升级（0.0.50）

- 包名、签名密钥、versionCode 规则（主版本 × 1000000 + 次版本 × 1000 + 补丁号）都与 Tauri 版一致，所以 0.0.49 及
  更早的 Tauri 版覆盖安装 0.0.50 就是一次普通的应用更新：Android 保留应用的数据目录、Keystore 条目和已授予的权限。
  Tauri 版检查更新时找的正是 `Voltip_<版本>_android_arm64.apk`，所以它的「软件更新」会把 0.0.50 当作新版本。
- Keystore：两个外壳都用服务名 `dev.voltip.mobile`、用户 `voltip`（`android-native-keyring-store`），设备身份与
  服务商密钥原样可用，电脑一侧不必重新配对。
- 数据目录不同：Tauri 的 `app_data_dir` 在 Android 上是应用数据目录的根（`Context.getDataDir()`），本应用用
  `files/voltip`。`rust/src/legacy.rs` 在首次启动、新目录里还没有 `settings.json` 时，把根上的核心文件移过去：
  设置、预设、场景、规则、词典、已信任设备、已发送文字、`history.json*` 与 `history.sqlite3*`、`uploads`、
  `recordings`、`mirror`。Android 自己的目录（`shared_prefs`、`cache` 等）和 Tauri 的 WebView 数据不碰；
  移不动的文件留在原处并写日志，核心当作新装启动。测试：`rust/tests/legacy.rs`、`rust/tests/upgrade.rs`。
- 0.0.46 至 0.0.49 单独安装的 `dev.voltip.mobile.rn` 是另一个应用，数据不会转过来，用户确认新版本可用后卸载即可。

## 2. 总体结构

```
apps/mobile-rn (Expo SDK 58 · RN 0.88.1 · React 19.3.0 · react-native-paper 5 MD3 · React Navigation 7)
  src/          界面：页面、主题、导航；@voltip/shared 的 TauriBackend + RN 传输层
  modules/voltip-native   本地 Expo 模块（Kotlin）：invoke / 事件 / 平台回调；Keyring.kt
  rust/         crate voltip-mobile-rn → libvoltip_rn.so（cdylib）：命令分发 + UniFFI 接口（ffi.rs）
  rust/bindgen  crate voltip-uniffi-bindgen：UniFFI 的绑定生成器（构建时生成 Kotlin，以后生成 Swift）

JS ──invoke(command, argsJson)──▶ Kotlin VoltipNativeModule ──UniFFI（JNA）──▶ VoltipShell ──▶ voltip-tauri-bridge::Bridge ──▶ voltip-core
JS ◀──sendEvent("voltip://event")── Kotlin VoltipHost（PlatformHost）◀──UniFFI 回调── 事件循环（UiEvent、电平帧）
```

- **一份契约**：JS 端仍是 `TauriBackend`（`packages/shared/src/tauri-backend.ts`），只换掉传输层
  `TauriTransport`：`invoke` 走原生模块，`listen` 订阅原生事件，`channel` 换成按 id 分发的电平流。
  zod 校验、`applyEvent`、i18n 字典、标签函数全部复用。
- **一套命令**：命令名与参数和 `apps/mobile/src-tauri/src/lib.rs` 的 110 个命令一致。凡是
  `bridge.dispatch(UiCommand::X { .. })` 的命令走通用路径：把 `{ "command": name, ...args }` 反序列化成
  `UiCommand`（`crates/voltip-tauri-bridge/tests/contract.rs` 与 `voltip-bridge-harness` 已证明这条映射对
  每个变体成立）；其余的查询和外壳命令逐个实现，行为照搬 Tauri 手机端（见 §4）。
- **原生优先不变**（`docs/architecture.md` §1.1）：音频、识别、剪贴板、密钥、网络、配对都在 Rust；
  Kotlin 只做必须调用 Android API 的部分（剪贴板、分享面板、打开网址、系统强调色、网络变化与回到前台时通知
  外壳检查中继连接，以及保存公众号二维码：Android 10 及以上经 MediaStore 存入相册，不需要存储权限，
  Android 8–9 经分享面板发送，`VoltipShare`，docs/dictation.md §40）；JS 只
  渲染 `UiState`、发命令。两项只涉及交互、不经手数据的能力放在 JS：扫码时的相机取景（扫到的字符串原样交给
  Rust 的 `pairing_join_ticket`）和触感反馈。麦克风的运行时权限由 JS 在开始录音前申请（系统对话框），
  录音本身仍是 Rust 的 cpal/AAudio。

## 3. Rust：`voltip-mobile-rn`

- 位置 `apps/mobile-rn/rust`，加入根 workspace（`cargo clippy --workspace` 与测试照常覆盖它）。
- 一个 crate，两层：
  - 外壳（`shell.rs`、`commands.rs`，与平台无关，可在 Linux 上测试）：`Shell` 持有 `Bridge`、tokio 运行时、
    电平订阅、反馈附件；`Shell::invoke(command, args)` 的答复是 `Result<Value, String>`。平台能力经 `Host`
    trait 注入（剪贴板读写、分享文本/文件、打开网址），测试用假实现。
  - 对外接口（`ffi.rs`，UniFFI 0.33 的 proc-macro，2026-10-08 由手写 JNI 改来）：
    - `VoltipShell`：`start(dataDir, appVersion, host)` 每个进程只启动一次，JS 重新加载后再调用会交回正在运行的
      外壳并换上新的 host；`invoke(command, args)` 是异步方法，在 Kotlin 里是挂起函数（Expo 的 `Coroutine`
      异步函数直接调用），命令在外壳自己的 tokio 运行时上执行，返回 JSON 或与 Tauri 版相同的错误文本
      （`ShellError`，Kotlin 里的 `ShellException.message` 就是这段文本）；`reconnectRelay()` 是同步方法，
      让中继连接立即检查一次（`docs/pairing.md`「重连」），`VoltipRuntime` 在 Android 报告默认网络变化
      （`ConnectivityManager.registerDefaultNetworkCallback` 的 `onAvailable` / `onLost`）时、`VoltipNativeModule`
      在应用回到前台（Expo 的 `OnActivityEntersForeground`）时调用，需要普通权限 `ACCESS_NETWORK_STATE`。
      Kotlin 只调用一次 `start`：进程里的外壳由 `VoltipRuntime` 持有（§11）。
    - `PlatformHost`：由 Kotlin 的 `VoltipHost` 实现的外部 trait（事件、电平帧、剪贴板、分享、打开网址、安装来源），
      失败以 `HostError` 返回；Kotlin 抛出的其他异常经 `UnexpectedUniFFICallbackError` 变成同一个错误，不会 panic。
    - 绑定由 `scripts/build-android-rn.sh` 在编出 `.so` 之后用 `voltip-uniffi-bindgen` 从库里的元数据生成
      （`uniffi.toml`：包名 `dev.voltip.rn.uniffi`），写进模块的 Kotlin 源码目录，不提交。元数据在符号表里，所以
      release 配置为这个 crate 保留符号（根目录 `Cargo.toml`），生成绑定后脚本再用 NDK 的 `llvm-strip` 去掉；
      不为构建主机另编一份（2026-10-08：CI 的 Android runner 没有 ALSA 的开发包，主机构建在 `alsa-sys` 停下）。
      Kotlin 侧经 JNA 调用（`net.java.dev.jna:jna` 5.19.1）。
    - Android 8.0 和 8.1（API 26 和 27）没有 `Reference.reachabilityFence`。Kotlin 绑定启用 UniFFI 的
      `java_8_compatible`，克隆 Rust 句柄时保留对原对象的强引用。打包脚本会检查生成代码。
      Android 8.0 模拟器实测，缺少这一设置时，启动后的网络回调在 `VoltipShell.uniffiCloneHandle` 抛出 `NoSuchMethodError`。
    - FFI 胶水全由 UniFFI 生成，这个 crate 自己没有 unsafe 代码，所以继承 workspace 的 lint 表，
      `unsafe_code = "forbid"` 照样生效；调用里的 panic 由 UniFFI 转成错误，不会越过 FFI 边界。
    - iOS 用同一套接口：生成 Swift 绑定、把库编成静态库，再写一个 Swift 版的 Expo 模块即可，不必再手写一层桥。
- 从 `apps/mobile/src-tauri` 复制、去掉 Tauri 依赖的模块：麦克风端口（`PhoneMicrophone`）、电平订阅、剪贴板
  注入器。两个外壳并存期间是重复代码；哪个外壳留下，就把这些模块合回一处（见 §10）。
- 日志：外壳启动时调用 `voltip_logs::install`，Rust 的 `tracing` 输出进 logcat（tag 都是 `voltip`，模块名在每行
  开头：`adb logcat -s voltip`），同时写进 `noBackupFilesDir` 下的 `logs/`（`docs/feedback.md`「运行日志」）：
  `filesDir` 会进系统的云端备份，日志在用户发送之前只留在手机上。
- `CoreConfig` 与 Tauri 手机端相同（数据目录改为 RN 应用自己的 `filesDir`）：`accepts_phone_takes = false`、
  `shows_live_preview = false`、`manual_scenes = true`、`SyncRole::Phone`。0.1.0 起没有 mDNS 发现和组播锁
  （`docs/pairing.md`「只走中继」）。
- 密钥：`AndroidKeystoreSecretStore("dev.voltip.mobile", "voltip")`，Keystore 不可用时拒绝启动，绝不退回不安全
  的存储；其他平台目前没有安全存储，`VoltipShell::start` 直接拒绝。`Keyring.initializeNdkContext(applicationContext)`
  （`android-native-keyring-store` 自带的 JNI 函数，同在 `libvoltip_rn.so` 里）在 Rust 启动前由 Kotlin 调用，
  它同时初始化 `ndk-context`，cpal 的 AAudio 枚举也靠它。
- TLS：Android 上 `voltip_cloud::http_client_builder` 用 Mozilla 根证书，不需要 rustls-platform-verifier 的
  JNI 初始化。

## 4. 命令面

| 类别 | 命令 | RN 版做法 |
| --- | --- | --- |
| 通用 | 所有映射到 `UiCommand` 的命令（配对、设备、设置、听写、词典、规则、场景、预设、历史增删…） | `{command, ...args}` → `UiCommand` → `bridge.dispatch` |
| 状态 | `core_state`、`update_status` | `bridge.state()`；更新器（`rust/src/update.rs`）的当前状态 |
| 查询 | `history_query/entry/stats/hits`、`mirror_*`、`recent_apps`、`rules_export`、`vocabulary_preview`、`presets_builtin`、`scenes_builtin`、`feedback_diagnostics` | 阻塞线程上读，与 Tauri 版同一函数 |
| 手机专有 | `phone_take_start`、`dictation_start` | JS 先申请 `RECORD_AUDIO`，Rust 再 dispatch |
|  | `phone_clipboard_read`、`paste_text`、`phone_share_text`、`history_export` | `Host` 回调 Kotlin（剪贴板 / 分享面板 / 分享文件） |
|  | `audio_meter_start/stop` | 订阅 `bridge.levels()`，帧按订阅 id 发往 JS |
|  | `provider_console_open`、`project_link_open`、`guide_open` | Rust 拼出网址，Kotlin `ACTION_VIEW` 打开；JS 从不打开收到的网址 |
|  | `update_check`、`update_install` | `rust/src/update.rs`，Tauri 版更新器的移植（docs/dictation.md §20.9）：Kotlin 的 `installer()` 给出安装来源；Google Play 安装只打开 Play 页面，其他安装查询 GitHub 最新发布，`update_install` 在浏览器中打开新版本的 APK |
|  | `feedback_submit`、`feedback_attachment_*` | 与 Tauri 版相同；附件字节经 base64 传入 |
| 拒绝 | `hotkey_edge`、`model_*` | 同样的错误文本（手机没有快捷键和本地模型） |
| 空答 | `audio_devices`、`audio_outputs`、`overlay_state`、`permissions_*`、`inject_preflight`、`hotkey_capture` | 与 Tauri 版相同的固定回答 |

- 错误是字符串，形状与 Tauri 的 `Result<_, String>` 一样，JS 端 `errorText` / `coreMessageText` 照常解析。
- 每次调用是一个挂起的 `VoltipShell.invoke`：命令在 tokio 上执行，慢命令（网络、数据库、分享面板）不占住其他调用。

## 5. 界面

- `Entry` 从当前显示的文字进入 `TranscriptEditor`。每条本机记录保留一份编辑稿，切到后台或停下输入时保存本机草稿。保存后可撤销。共享和复制由用户另行触发。关闭历史时，`TemporaryTranscript` 只保留当前界面的临时文字。电脑镜像没有写入入口。
- 手机的 `DictionaryProfiles` 管理本机词典。编辑词条时固定目标和修订号，切换方案不修改电脑词典。电脑同步过来的词条仍为只读。

- **组件库**：react-native-paper 5 的 MD3 组件（`Appbar`、`List.Item`、`TextInput`、`Searchbar`、
  `Dialog`、`Snackbar`、`ProgressBar`），水波纹和按压态由原生提供。
- **自己画的控件**（`src/ui`），样子与电脑一致，每套主题各有取值：
  - `Toggle.tsx` 的开关：打开时是强调色，关闭时的轨道比卡片深一档，滑块在两种底上都看得清；整行是一个开关时用 `SwitchRow`。
    不用系统的开关，各厂商的样子不同，细轨道在玻璃卡片上也不清楚。
  - `kit.tsx` 的 `Segmented`（分段）、`FilterChips`（筛选）、`Chip`（选择电脑、场景）：选中项是强调色浅底加强调色文字，
    读屏读出是否选中。
  - `kit.tsx` 的 `Tag`（内置、场景的词条等短标签）、`SearchField`（记录、词典、设置的搜索）；`TextField.tsx` 的 `TextInput`
    是 Paper 的输入框换成 11 dp 圆角，页面都从这里引用。
  - `IconTile.tsx` 的图标块：行首或小节开头的浅底图标，圆角随大小变化，不用实心色块。行首有图标块时，行间的分隔线从文字处开始
    （`Rows`）。
  - `Section` 的标题和右侧的按钮放不下一行时，按钮换到标题下面一行，标题不会被挤成窄条。
  - 能点的东西至少 44 dp：画得比 44 dp 矮的（分段、标签、Paper 的 40 dp 按钮）用 `hitSlop` 补足，只有图标的按钮
    （`Button.tsx` 的 `IconButton`）本身就是 44 dp，因为 Paper 会裁掉它外面的触摸。
- **说话按钮**（`ui/MicButton.tsx`，颜色在 `ui/mic.ts`）：120 dp 的玻璃球，六种状态各有自己的图标或外圈，不只靠颜色区分：
  - 待机：说话色的玻璃球，外面两圈很淡的光晕。
  - 录音：说话色的实心球（图标的底只有这里用实心色），三圈光圈随响度放大；停顿时光圈也不会贴到球上，看得出还在录音。
    手指滑远、松开就会取消时，换成红色和叉号。
  - 识别：一段弧线绕着球转；润色：换成润色的颜色，外面是一整圈由润色色过渡到翻译色的色带。
  - 完成是绿色对勾，出错是琥珀色感叹号，各显示 2.5 秒后回到待机；下面的结果文字不消失。
  - 按钮跟着录音的实际状态走：录音自己结束时（到了最长录音时间、电脑离线），不等手指松开或再次点按就进入识别，此后松手或再点都不会
    多发一次结束。不能按时，按钮下的文字用次要文字色，并写明正在做什么：「正在识别」「正在润色」「正在用悬浮球录音」，
    怎样按、怎样取消的提示这时不显示。再下一行不重复这句话，只补充所用的服务和这一步已用的时间
    （「Groq · whisper-large-v3-turbo · 已用时 00:03」）；发送到电脑的录音写电脑的名称。
  - 按钮的颜色是主题的「说话」功能色，用壁纸取色时也不变。卡片里「正在录音」和结果那一行的状态灯跟着按钮走：
    录音和识别是说话色，润色是润色色，完成是绿色，出错是琥珀色，取消不着色。电脑首页的麦克风按钮和悬浮窗用同一套；电脑的麦克风按钮待机时用主题的强调色，悬浮球只有浅色和深色两组，取自澄空和夜空。
- **录音的波形**（`ui/Wave.tsx`，算法在 `ui/waveBars.ts`）：15 条竖条，从中间向两边随响度升降，越响颜色越暖：说话色是蓝色的主题里从蓝色经过
  靛蓝、紫色、品红，到最响时的玫红为止，其余主题里是自己的说话色，由浅到深、越来越浓。与电脑悬浮窗默认的「随声变色」高度和颜色都相同；手机不能换成其他样式。手机只有响度（`meter` 的 RMS），没有频谱：各条的差别来自位置、固定的长短和声音到达的先后，
  同样的响度总是画出同样的条。每秒画 30 次，只重画波形，不重画说话卡片。录音时切到别的标签或页面，波形停画，响度照常记录，回来时接上。
- **减少动态效果**（`ui/motion.ts`）：系统打开「移除动画」时，光圈停在固定大小，弧线和色带不转，波形停在固定的样子（读屏仍读出
  当前响度），状态灯不再明暗变化，开关直接切换。
- **选择框（2026-10-09 用户要求「下拉框都应优化为底部弹出的抽屉」）**：`SelectField`（表单字段）和 `SelectRow`
  （设置行）点开后从底部滑出 Material 3 的模态底部面板（`ui/Select.tsx` 的 `OptionSheet`）：遮罩、拖动条、标题（字段名），
  选项每行至少 56 dp，当前项用主色并在行尾打勾，选项多时面板内滚动，最高为屏幕的 80%，底部留出手势条的安全区。
  点选项、点遮罩、在拖动条上向下滑或按返回键都会关闭面板，返回键只关闭面板，不会退出页面。不出现老式单选对话框。
  原先锚定在字段下方的 Paper `Menu` 不再使用；为它的竞态（以关闭状态挂载时的隐藏动画卸载了刚打开的菜单项）打的
  `patches/react-native-paper@5.15.3.patch` 暂时保留，下次升级 Paper 时去掉。回归测试
  `regression: a dropdown opened while its page is still settling stays open` 现在检查面板在页面动画期间打开后不会消失。
  面板本身是 `ui/Sheet.tsx` 的 `BottomSheet`，服务商详情也用它；键盘弹出时面板随之上移。
- **服务商**：「语音模型」「润色与问答模型」页把服务商排成两列卡片
  （`features/engines.tsx` 的 `ProviderCards`）：图标块、状态灯、服务商名、状态（使用中 / 缺少密钥 / 就绪等，
  有问题时状态灯和文字用警示色）、模型 ID（最多两行）；在用的那张是浅主色底和浅色图标块，不用实心主色。
  卡片最下面是它的操作，与电脑一致：能用的写「设为当前」，点一下就切换，提示里可以「撤销」；缺少密钥、接口地址或模型的不能切换，
  写「填写密钥」「填写接口地址」「选择模型」，点开详情面板并把键盘放到缺的那一项。点卡片
  从底部滑出详情面板（最高为屏幕的 90%）：标题行是图标块、服务商名和状态，下面是模型、接口地址、密钥、
  「测试连接」，最后是「恢复默认」「保存」与「保存并设为当前」（内置服务是「设为当前」；AI 润色关闭时另有「设为当前并开启润色」）。先写密钥、再写设置
  （docs/dictation.md §3.19），两步都成功才提示并关闭面板；失败时面板保留，写明保存到了哪一步，不切换服务商。写入期间
  按钮显示「正在保存…」，其余写入按钮停用。删除另一项服务也在用的密钥前先确认。返回键只关闭面板，下次打开时未保存的
  草稿不保留。
- **内置润色关闭前的提醒（docs/dictation.md §3.19）**：给所选 AI 服务是内置服务的人；AI 润色关着、也没有启用的场景单独开启它时，
  手机用不到这项服务，面板和卡片都不出现。
  - 说话页弹出一次底部面板（`features/PolishClosing.tsx`）：标题写明日期，正文说明原因、语音识别不受影响，并推荐 Groq 密钥；已配对电脑时
    写明发送到电脑的录音使用电脑上的 AI 配置。手机没有翻译、AI 助手和语音编辑，正文只写「自动整理在手机上识别的文字」。按钮是
    「配置 Groq 密钥」（已有就绪的服务时是「使用已配置的 …」，有多个时先列出来选）、「选择其他服务」「查看教程」「稍后处理」；
    按返回键、点遮罩或下滑也算「稍后处理」。面板关闭后不再弹出；没能保存时也照样关闭，下次启动再提醒。切换服务失败时原因写在面板里。
  - 面板自己弹出，所以要等：只在说话页，页面出现 0.5 秒之后；有录音在进行（包括发送到电脑的和悬浮球的）时等它结束，再留 2.5 秒看结果；
    手指按着说话按钮、系统正在询问麦克风权限（应用不在前台）、打开着其他面板、编辑页或确认框时不弹（`ui/occupied.ts`，`BottomSheet`、
    `FullScreenDialog`、`shell.confirm` 和说话按钮各自登记）。第一次使用（没有配对电脑、没有记录、近 7 天没有用过内置服务）时，从打开到
    退出应用都不弹，只显示卡片。弹出之后开始的录音不影响它，点「查看教程」离开应用也不会关掉它。
  - 卡片（`PolishSetup.tsx` 的 `BuiltinPolishCard`）在说话卡下面，与停用卡片是同一张：关闭前写日期，到期后写「即将停止」，停止后写
    「已停止」。换成自己的服务、选「仅使用语音识别」或按「关闭提示」后消失。
  - 日期标记（`features/ClosingTag.tsx`）：「1 月 15 日关闭」，到期后「即将停止」。设置 › AI 与模型的「AI 润色」开关下面和「润色与问答模型」
    一行、润色与问答模型页的当前服务、内置服务的卡片与面板、备用模型列表、用量页的「内置 AI 润色」都有；服务卡片的标记随状态一起朗读。
- **没有内置润色时（构建不带，或服务已关闭，docs/dictation.md §3.19）**：说话页在说话卡下面显示停用卡片（`features/PolishSetup.tsx`），已有就绪的
  AI 服务时按一下按钮即可使用，没有时直接打开 Groq 的面板；不会自动切换。AI 与模型、润色与问答模型和悬浮球三页在润色开着、
  却没有可用的服务时写同样的原因（`PolishGap`），并有「配置 AI 服务」（`ConfigurePolish`）；设置首页「AI 与模型」一行也写
  这个状态。`Ai` 路由可带 `{ provider }`，打开页面时直接打开该服务商的面板；与其他设置页一样可带 `{ focus }`，滚动到那一行。
  「试润色」（`features/TryPolish.tsx`）只发送固定短句。遇到服务已关闭的那次听写，记录详情写「内置 AI 润色已关闭，本次使用了识别原文」，同样有
  「配置 AI 服务」。
- **配色**：与桌面同样的十套主题（`docs/frontend.md` §1），颜色取同样的值，写在 `theme/palettes.ts`，`theme/themes.ts` 把它
  换成 Material Design 3 的角色交给 Paper。圆角：卡片 22 dp，说话卡片 28 dp，卡片里的块 14 dp（`themes.ts` 的 `RADIUS`），按钮和
  输入框 11 dp（`ui/Button.tsx`、`ui/TextField.tsx`），标签 8 dp；页面里的块之间和页边都是 16 dp。卡片都带一层很淡的
  阴影（`cardShadow`），明亮和暗黑没有（`voltip.flat`），只用边线；标签栏这类浮在页面上的在每套主题里都有阴影（`floatShadow`）。
  强调色只用在能点的东西和选中态上，选中的分段、标签用强调色的浅底加强调色文字；明亮和暗黑的强调色与正文同色，选中的分段另加
  一圈边线。句子里要指出的字词用 `voltip.mark` 作底色。
- **功能色**（`theme/functions.ts`）：说话、翻译、AI 助手、润色、成功、警告、出错，每套主题各一组，与电脑的 `tokens.css` 取同样的值
  （`functions.test.ts` 逐个比较）。`mark` 用于图形，`soft` 是图标块的浅底，`icon` 是浅底或页面上的图标（≥ 3:1）。与某项功能有关的
  图标块用它的颜色（语音模型、识别用量用说话色，润色与问答模型、润色用量用润色色，输出语言用翻译色），其余用强调色。
  它们表示「这是什么」，壁纸取色不改变它们。
- **统计**：记录页的今天、本周、本月、累计四格，名称和单位与电脑首页一致。前三格在卡片里混入强调色、
  绿色、琥珀色；累计格在每套主题里都是强调色浅底过渡到表面色，右上角一点强调色的光（`ui/statTile.ts`），不用深色块。
  屏幕窄或字号大时，格里的名称和「节省时间 · 听写 N 次」换行，不截断：听写次数在这一页只有这里能看到。
- **跟随系统与壁纸取色**：「跟随系统」时在选定的一对主题之间切换（`Settings.system_theme_pair`，与桌面相同；暖纸和石墨没有对应的
  另一套，选它们就不再跟随系统）。这时 Android 12 及以上用壁纸的颜色作强调色：Kotlin 的 `systemAccent()` 读系统的
  `system_accent1_500`，回到前台时重新读；Material Color Utilities（Android 动态配色用的同一套算法）的 SchemeFidelity 保留它的
  饱和度，再沿色阶移动，直到它写在页面最亮处、卡片和浅底上都 ≥ 4.5:1。ok / warning 按 MD3 的做法向它的色相靠拢。页面、卡片和背景
  光斑始终是主题自己的。Android 12 以下，或手动选了主题时，用主题自己的强调色。
- **背景**：每一页都铺主题的画布色和光斑（`ui/kit.tsx` 的 `Aurora`，react-native-svg 的径向渐变，`themes.ts` 的 `auroraOf`）：四个光斑
  按竖屏放在四角（`LIGHT_PLACES`，宽高的分数），固定不随内容滚动；暖纸和石墨只有两三个很淡的，明亮和暗黑没有。标签页从窗口顶端开始画；压入栈的
  页面由顶栏和页面各画一部分，页面那部分上移顶栏的高度（`HEADER_HEIGHT` 加状态栏），所以接缝处是连续的；全屏对话框整窗画一次。
  光斑最亮处的正文、次要文字与强调色文字保持 4.5:1（`themes.test.ts`，壁纸取色时同样检查）。玻璃主题的卡片是半透明的白，其他主题
  是不透明的表面色。Android 没有背景模糊，所以底栏在每套主题里都不透明（96 % 时下面滚过的文字仍看得见）。
- 窗口铺满到屏幕边缘并处理安全区，状态栏和导航栏透明，图标的深浅随主题（见下文「无边框」）。
- **导航**：根是 native-stack，第一层是三个标签（说话 / 记录 / 设置）。0.1.1 起标签栏是浮在页面上的底栏
  （`navigation.tsx` 的 `TabDock`：距两侧 24 dp、高 64 dp、圆角 22 dp，选中的标签是强调色浅底），它把自己的高度
  报给页面，页面末尾因此能滚到底栏上方；三个标签页不用顶栏，标题由页面自己画（`TabTitle`：30 dp 粗体，
  可带状态行和右侧圆形按钮），随页面滚动。其余页面压在根栈上（进入详情页时底栏收起，与现手机端一致）。转场用系统默认动画；Android 返回手势由
  React Navigation 处理：先关菜单和对话框，再退一级；记录、设置回到说话；在说话页第一次返回提示、两秒内
  第二次返回退出。
- **说话页**：标题「说话」下是一行状态（「N 台已配对 · N 台在线 · 中继…」，未配对时
  「尚未配对电脑 · 在手机上识别」），右侧圆形按钮进入「本机」。配对过电脑时先是「识别方式」分段（发送到
  {电脑} / 在手机上识别；没有在线的电脑时前者不可选并说明原因；录音进行中不能切换），多台电脑在线时下面是选择
  电脑的胶囊；在手机上识别时才有「场景」胶囊（发到电脑的录音由电脑按前台应用匹配场景）。说话卡片：上方小字
  「用手机说话」，录音时换成「正在录音 · 00:04」，前面的状态灯用说话色；中间是说话按钮，录音时按钮下方是波形（都见上文）；下面写「按住
  说话」和松开后会怎样（「松开后，文字出现在电脑的光标处」或「松开后在手机上识别并润色，结果自动复制」）以及
  「手指滑出按钮再松开则取消」，录音时写「松开发送到 {电脑}」；手指离按下的位置超过 120 dp 再松开才取消。卡片最下面
  是「说话方式」分段（按住 / 点按，`Settings.phone_talk`，录音进行中不能切换）：点按时一次点按开始、再次点按结束，
  录音时按钮下方有「取消录音」（docs/dictation.md §20.11）。最近结果是独立的卡片（最多 3 条，文字一行，
  下面是时间与去向：已写入 {电脑} / 已发送到 {电脑} / 在手机上识别），右侧复制按钮复制后变成「✓ 已复制」两秒；
  分享在记录详情里。
- **无边框（2026-10-28，Google Play 关于 Android 15 无边框显示的提示）**：
  - 窗口一直铺满到屏幕边缘：targetSdk 36 下 React Native 在 activity 创建时对所有系统版本调用自己的
    `enableEdgeToEdge`，状态栏透明；API 29 起导航栏也透明（三键导航时系统画半透明底），API 26–28 是随系统深色模式的半透明底。
  - 去掉 `expo-navigation-bar`（它设置导航栏颜色和按钮用的是 Android 15 弃用的 `Window` 接口）。导航栏按钮的深浅改由本地模块的
    `setNavigationBarButtons(light)` 设置（`WindowCompat.getInsetsController(...).isAppearanceLightNavigationBars`，
    API 29 起；26–28 保留 React Native 的半透明底和与之配套的按钮，单独改按钮会在浅底上画浅按钮）。`App` 的 `navigationBar`
    属性在主题切换时调用它（`Root.tsx` 接线，`App.test.tsx` 断言浅色主题要深色按钮）。React Native 的模态对话框是单独的窗口，
    原生模块登记 `ExtraWindowEventListener`，对每个新窗口套用当前的按钮深浅（原先 `expo-navigation-bar` 也这样做）。
    状态栏仍由 `expo-status-bar` 的 `style` 设置，不设颜色。
  - `AppTheme` 不带 `android:statusBarColor` 与 `android:navigationBarColor`：`plugins/display.js` 去掉 Expo 模板写进 `styles.xml`
    的这两项（`display.test.js`），`build-android-rn.sh` 在 prebuild 后检查生成的 `styles.xml` 里没有它们。API 29–34 不需要
    回退：上面的 `enableEdgeToEdge` 在这些版本上同样把两条栏设为透明。
  - `pnpm lint` 运行 `scripts/window-apis.js`：本项目的代码（`src`、`modules/voltip-native/src`、
    `modules/voltip-native/android/src`）不得调用这些弃用接口（`setStatusBarColor`、`setNavigationBarColor`、
    `setNavigationBarDividerColor`、`layoutInDisplayCutoutMode`，以及 RN `StatusBar` 的 `backgroundColor` / `translucent`），
    `window-apis.test.js` 3 条。库里剩下的调用点见 §6「R8」。
- **横屏与大屏（2026-10-28 用户决定「完全放开方向，界面自适应」；Google Play 关于 Android 16 大屏的提示）**：
  - `app.json` 的 `orientation` 为 `default`，`MainActivity` 不再锁竖屏；ML Kit 扫码的
    `GmsBarcodeScanningDelegateActivity` 在它的库清单里锁了竖屏，`plugins/display.js` 用 `tools:remove="android:screenOrientation"`
    去掉。expo-camera 58 默认还带 ML Kit 的文档扫描，它的 `GmsDocumentScanningDelegateActivity` 同样锁竖屏；应用不扫描文档，
    `plugins/display.js` 在根工程的 `build.gradle` 里把 `com.google.android.gms:play-services-mlkit-document-scanner`
    从 `:app` 的依赖中排除，这个库和它的页面都不进包（2026-11-07）。expo-camera 自己的开关
    `expo.camera.document-scanner-enabled` 只在从源码构建它时生效：Expo SDK 58 用它的预编译模块，模块的 Gradle 元数据总是带上这个库。
    清单里也没有 `resizeableActivity="false"` 与 `min/maxAspectRatio`（`check-android-package.sh` 检查，§6）。
  - 页面（`ui/kit.tsx` 的 `Page`）左右加上安全区（横屏时的刘海与导航栏），内容放在最宽 720 dp 的居中一列里（`PAGE_MAX_WIDTH`）；
    浮动底栏最宽 480 dp、居中（`DOCK_MAX_WIDTH`）；手机横屏（窗口宽大于高且高不足 480 dp，`ui/rail.ts` 的 `isRailWindow`）时
    标签栏改为屏幕左侧的竖向导航栏（宽 72 dp，距左侧安全区 16 dp，在状态栏与底部安全区之间居中），页面从它右侧开始
    （`besideRail`），提示条贴近底部：底栏占去横屏手机约四分之一的高度，2026-10-28 在 Device Farm 的 Pixel 9 横屏上
    挡住了说话页的按住说话按钮；平板与展开的折叠屏横屏高于 480 dp，仍用底栏。底部面板最宽 640 dp、居中，左右让出安全区，高度不超过屏幕高减去顶部安全区和 8 dp，横屏时
    标题不会顶进状态栏；扫码页的关闭按钮让出左侧安全区。`src/ui/wide.test.tsx` 4 条用 `Dimensions.set` 模拟平板与横屏。
  - 悬浮球按左右停靠（窗口的 `gravity` 是 `START` 或 `END`），旋转或换尺寸时 `BubbleService.onConfigurationChanged` 让
    `BubbleOverlay.refresh` 把纵向位置收回屏幕内，所以转屏后仍贴在原来那一边。
  - 逐页检查靠 Device Farm 的平板与手机横屏一轮（§7），截图逐张查看。
  - 冒烟：`.github/scripts/android-device-smoke.sh` 只在模拟器上（`ro.kernel.qemu` 为 1，或显式 `VOLTIP_SMOKE_LARGE_SCREEN=1`）
    把显示改成 2560 × 1600、density 320，横竖各检查一次首屏仍在、10 秒内不退出、没有致命日志。改动前读出 `wm size`、
    `wm density` 的覆盖值和两项旋转设置，在第一次修改前装好 `EXIT` trap 恢复；`scripts/release/test_android_device_smoke.py`
    用 adb 替身断言真机上不发任何 `wm` 或 `settings put`，模拟器上成功和失败都恢复原值。
- **页面**：说话（未配对时的欢迎页 / 已配对的设备页，含按住说话、发送文字、最近结果、连接自检）、配对（扫码 / 6 位码）
  与核对安全码、记录（搜索、筛选、统计）、记录详情、电脑记录的副本与详情、设置首页与五个分组页、语音模型、润色与问答模型
  （服务商卡片、备用模型）、预设、用量、词典、规则（导入 / 导出）、场景、本机、电脑设置、悬浮球、关于与更新、反馈。
- **设置**（`screens/Settings.tsx`、`screens/settings/*`）：与电脑共用一份目录（`SETTINGS_CATALOG`，docs/frontend.md §4），
  分组的编号、名称和顺序相同，小节在手机上另有名称时用 `partLabel(part, "phone")`；手机没有的设置和小节不出现。
  - **首页**：最上面是搜索，下面是五个分组，每行写当前值，最后一行是版本与更新状态，点开是「关于与更新」。
  - **分组页**（`SettingsGroup`，路由参数 `group`）：
    - 说话 = 说话方式 / 录音（最长录音时间）/ 识别语言与文字。
    - AI 与模型 = AI 润色（开关、输出语言、预设）/ 所用服务（语音模型、润色与问答模型、用量）/ 场景 / 词典与规则。
    - 通用与外观 = 界面语言与主题（跟随系统开关；每套主题与它的另一套并排，跟随系统时改为选一对）。
    - 隐私与数据 = 历史。
    - 连接 = 本机与电脑 / 悬浮球 / 网络代理。
  - **每项设置只有一个完整的编辑位置**，其他地方只写一行摘要和跳转：语音模型页的识别语言与中文字形一行到「说话」，
    润色与问答模型页的 AI 润色一行到「AI 与模型」，记录页的保留条数一行到「隐私与数据」。快捷开关有两处：说话页的
    「说话方式」分段，悬浮球页的「AI 润色」（写明影响这部手机上的全部识别）。识别与润色的设置每次只写改动的字段
    （`settings_patch_engines`）。
  - **搜索**（`searchSettings`，规则见 docs/frontend.md §4）：输入即搜，每条结果写名称、位置（分组和小节两级）和当前值；
    没有结果时写出换什么词再试。返回键先清空输入，再离开设置页。
  - **打开一项设置**（`openSetting`，`src/routes.ts`）：有自己页面的设置（预设、场景、词典、规则、用量、悬浮球、反馈等）直接打开那一页，
    其余打开所在的页面并带上 `focus`。页面里的行用 `Anchor`（`src/ui/anchors.tsx`，编号是目录里的锚点）包住：
    `Page` 收到 `focus` 后滚动到那一行，把读屏焦点移过去并高亮 2 秒；页面滑入动画结束时再滚动一次，
    因为动画期间页面可能还没有量出高度。新增一项手机设置时，在目录里加平台 `phone`，给它的行加锚点；
    `screens/Settings.test.tsx` 逐条核对搜索能找到它并打开到它的行。
  - **返回**：从搜索结果、摘要行进入的页面都压在来处之上，返回键逐级回到来处，来处的滚动位置和输入的文字不变；
    要去的分组就在下面一层时直接回到它，不再压一层。各行用 `navigate` 打开页面，新页面盖上来之前连点两次也只打开一页；
    「已配对的电脑」回到已有的标签页（`backToTalk`），不在上面再叠一层，说话页的返回照旧退出应用。
- **文字**：全部走 `@voltip/shared` 的类型化字典（`zh-CN.ts` 定义键，`en.ts` 对应），新增文案两种语言同时加；
  用语按现有产品文案的标准（memory `feedback-ui-copy-register`）。
- **React 版本**：RN 0.88 内置的渲染器是 React 19.3.0，Expo SDK 58 也固定这个版本；仓库其余部分是
  19.3.1，所以 RN 版不能引用 `@voltip/ui`（会出现两份 React）。`BackendProvider`、`I18nProvider`、
  `useNow`、`useHistoryList` 等不依赖 DOM 的 hooks 复制到 `apps/mobile-rn/src/backend`，逻辑本身仍在
  `@voltip/shared`。

## 6. 构建

```bash
scripts/build-android-rn.sh             # 调试密钥签名：dist/android-rn/Voltip_<version>_android_arm64.apk 与 .aab（make android-apk）
scripts/build-android-rn.sh --unsigned  # 不签名：…_android_arm64-unsigned.apk 与 .aab，CI 与发布候选随后自己签名
```

版本号是仓库的版本（根目录 `package.json`，release-please 写它，Tauri 两端也读它）：`app.config.js` 在
`app.json` 之上填 `version` 和 `versionCode`（主版本 × 1000000 + 次版本 × 1000 + 补丁号，与 Tauri 手机端相同），
`apps/mobile-rn/package.json` 的版本不用（`0.0.0`）。

1. `cargo ndk -t arm64-v8a --platform 26 build --release -p voltip-mobile-rn`（`.env.build` 经
   `scripts/lib/build-env.sh` 注入内置服务地址，与现手机端相同），`.so` 放进本地模块的 `jniLibs`；cargo-ndk 顺带
   复制的 `android-native-keyring-store` 自己的 cdylib 删掉（它的 JNI 入口已链接进 `libvoltip_rn.so`）。随后
   `cargo run -p voltip-uniffi-bindgen` 从这个库生成 UniFFI 的 Kotlin 绑定，写进模块源码（§3），然后用 NDK 的
   `llvm-strip --strip-all` 去掉打包那份的符号。
2. `expo prebuild --platform android --clean`：Android 工程每次生成，不提交（`android/` 被 git 忽略）；
   需要的原生配置都写在 `app.json` 与本地模块里（权限、FileProvider、minSdk 26、compileSdk 37（Expo SDK 58 的模块要求，2026-11-07）、targetSdk 36）。注意相机和图片
   选择插件的 `recordAudioAndroid: false` / `cameraPermission: false` 会以 `tools:node="remove"` 删掉
   `RECORD_AUDIO` / `CAMERA`，所以不传这两项。第三方许可证文本由
   `scripts/release/third-party-notices.py --app mobile-rn`（Rust 外壳的 crate 与 `apps/mobile-rn` 的 npm 包）生成到
   `assets/THIRD-PARTY-NOTICES.txt`，与 Tauri 手机端一样随 APK 附带（关于页提到这个文件），打包后脚本核对它的首行版本。
3. `gradlew assembleRelease bundleRelease :voltip-native:testReleaseUnitTest`：一次构建出 APK 和上架 Google Play 用的 AAB，并运行本地模块的 Kotlin JVM 测试（`modules/voltip-native/android/src/test`，§11）（Hermes 字节码、只打
   arm64-v8a，原生库在 APK 里压缩存放、安装时解压），默认用 Android 调试密钥签名。解压是 `app.json` 里 `expo-build-properties` 的 `useLegacyPackaging`：库不解压时，React
   Native 的 SoLoader 按设备的首选 ABI 在 APK 里找库，x86_64 模拟器经 ARM 翻译运行这个 arm64 应用时它去找
   `lib/x86_64`，加载不到 `libreactnative.so`，应用打开即退出（2026-10-08 CI 的模拟器冒烟）；代价是安装后多占一份
   解压出来的库，APK 本身反而更小。`--unsigned` 时
   `app.config.js` 的配置插件（`plugins/release.js`）去掉模板给 release 构建类型配的调试签名，模板变了就报错，
   不会悄悄出一个调试签名的包。React Native 的 Gradle 插件要 JDK 17 工具链：`JAVA_TOOLCHAINS` 指向一个 JDK 17
   （Gradle 自动下载会去 GitHub，本机不可用）。
   **R8**（2026-10-28，Google Play 关于混淆与优化的提示）：
   - `app.json` 的 `expo-build-properties` 设 `android.enableMinifyInReleaseBuilds: true`；`plugins/release.js` 的
     `withOptimizedRelease` 保证模板 release 构建类型用 `proguard-android-optimize.txt`：Expo SDK 57 的模板写的是
     `getDefaultProguardFile("proguard-android.txt")`，插件把它换掉；SDK 58 的模板本来就用优化版，原样保留；两者都没有就报错
     （`plugins/release.test.js`）。不开 `shrinkResources`。
   - 针对类的 keep 规则只写在本地模块的 `consumer-rules.pro`，随模块交给应用：UniFFI 与 JNA 按名字查找的类。
     保留堆栈行号的 `-keepattributes SourceFile,LineNumberTable` 和 `-renamesourcefileattribute SourceFile`（用 mapping 还原）
     是全局选项，写在 `app.json` 的 `expo-build-properties` `android.extraProguardRules`，由 `expo prebuild` 写进应用的
     `proguard-rules.pro`：Android Gradle Plugin 9（Expo SDK 58）不允许库的 consumer 规则带全局选项，本地模块的构建在
     `exportReleaseConsumerProguardFiles` 失败，预编译 AAR 里的则被应用的 R8 忽略（2026-11-07，`plugins/release.test.js`）。
   - 2026-10-28 的构建：AAB 的 `BUNDLE-METADATA/com.android.tools/r8.json` 中混淆、优化、缩减分别覆盖 80.8 %、80.4 %、81.0 %
     （`stats.noObfuscationPercentage` 等为 19.2、19.6、19.0）；APK 由约 33 MB 降到 30.3 MB；R8 没有报缺少的类。
   - mapping：脚本把 `app/build/outputs/mapping/release/mapping.txt` 复制为
     `dist/android-rn/Voltip_<版本>_android_arm64-mapping.txt`，并与 AAB 里的
     `BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map` 逐字节比较；发布时随 Release 发布（第 5 步），
     用 R8 的 `retrace` 还原用户报告里的堆栈。
   - R8 之后的 dex 里仍调用 Android 15 弃用的 `Window` 接口的位置（2026-10-28 用 `dexdump` 扫描，按 mapping 还原到类名），
     都在库里，不在本项目的代码中：React Native 的 `WindowUtilKt.enableEdgeToEdge`（`setStatusBarColor`、`setNavigationBarColor`，
     以及 R8 外提到合成类里的 `layoutInDisplayCutoutMode`）和 `StatusBarModule.setColor`；androidx `SplashScreen` 在
     Android 12 起的退出动画监听；Material Components 的 `MaterialDatePicker.onStart`、`BottomSheetDialog.onCreate`
     （react-native-screens 的表单面板用它）和 `DropdownMenuEndIconDelegate`；`expo-image-picker` 的
     `ExpoCropImageActivity.onCreate`。这些库改用新接口后随升级消失。2026-10-30 封闭测试换成 2001 (0.2.1) 之后，Play 的
     「下一发布版本的待处理问题」只剩这一条 Android 15 无边框提示（指向 2001）；Android 16 的大屏提示和 DEX 1 % 的提示已经消失。
4. 发布前扫描：APK 和 AAB 的每个条目都过 `voltip_scan_provider_keys`；JS 包是 Hermes 字节码，字符串表首尾相接，图标名
   （`task-outline` 等）会被误认成 `sk-…`，所以它改为扫描 Metro 打包前的源码（packager source map 的
   `sourcesContent`，由 `scripts/release/bundled-sources.py` 取出；React Native 0.88 的 Metro 把它写成按模块分段的
   index map，2026-11-07 起逐段读取），并检查构建环境里的密钥值不在字节码中。`.env.build` 以外的生产主机名不得出现在源码树里
   （`check-no-production-hosts.sh` 照常覆盖 `apps/mobile-rn`）。
5. 发布（`docs/runbook.md` 发布 · Android；0.0.50 起是这条腿唯一的应用）：发布候选的 `bundle-android` 腿在签名之前
   运行 `build-android-rn.sh --unsigned`（注入内置服务的值），签名一步用发布密钥签 APK 和 AAB
   （`.github/scripts/sign-android-package.sh`），`check-android-package.sh` 检查证书、16 KB 对齐、包名
   `dev.voltip.mobile`、版本、targetSdk、安装时解压原生库、许可声明和原生库里的密钥，以及 AAB 的 `r8.json` 三项覆盖都不低于
   25 %、AAB 带非空的 R8 map、清单里没有方向锁（`screenOrientation` 只能是不限方向的取值 -1、2、3、4、10、13）、
   `resizeableActivity="false"` 或 `min/maxAspectRatio`；`updater-json.py collect --bundles apk,aab,mapping` 把三者作为这条腿的
   apk、aab 与 mapping 封存，mapping 以 `Voltip_<版本>_android_arm64-mapping.txt` 随 Release 发布；`device-android` 在模拟器上启动它（`android-device-smoke.sh`）。CI 的 `android` 与
   `android-device` 对每个改了代码的 PR 走同一条路，用当次生成的临时密钥签名，不注入内置服务。2026-10-08 至 0.0.49
   它以 `--app mobile-rn` 作为附加文件 `Voltip-RN_<版本>_android_arm64.apk` 与 Tauri 的包一起发布。

## 7. 测试

- Rust：`Shell` 的命令分发在 Linux 上用假 `Host` 和内存密钥库测试：每个命令名都能分发（对照
  `packages/shared/src/fixtures/ipc/commands.json`）、查询返回能被 zod schema 接受的形状、外壳命令的固定
  回答、平台回调的参数。
- JS：jest-expo + @testing-library/react-native，用 `@voltip/shared/mock` 的内存后端渲染各页面，覆盖导航、
  按住说话的状态、配对流程、下拉选择、返回键。`pnpm --filter @voltip/mobile-rn run test:coverage`（`make verify`
  的 web-coverage 一步和 CI 都跑它）要求行、分支、函数、语句覆盖率都不低于 90%，与其他前端包相同；只排除
  `src/Root.tsx`（启动 Rust 外壳的原生胶水，测试环境里没有原生模块）。
- 内置服务首次返回用量时，首页会格式化分钟数。签名候选 50729976041 在此处因 Hermes 没有 `Intl.PluralRules` 退出。
  `Usage.test.tsx` 移除这个构造器后渲染用量，覆盖普通 CI 未注入内置服务时走不到的路径。正式候选另在模拟器上验证签名 APK 的冷启动。
- 真机：AWS Device Farm（us-west-2），`scripts/devicefarm-rn.sh <apk> <设备池> <输出目录>`。自定义测试环境
  （`apps/mobile-rn/devicefarm/testspec.yml`）+ adb 驱动的 `acceptance.sh`（与 `.github/scripts/android-device-smoke.sh`
  同一思路），设备语言设为 zh_CN：安装、冷启动计时、首屏出现「按住说话」、授予麦克风后按住说话录 4 秒（设备
  房间里的声音，验证录音和识别链路走到结果或原因）、按住时手指滑动 58 dp 照常发送、上滑 200 dp 取消、「说话方式」
  切到「点按」后点一下开始再点一下结束、切回「按住」（2026-10-13；录音时界面一直在动，读不到界面树，「取消录音」由 JS 测试覆盖）、三个标签页、语音模型（点服务商卡片打开底部面板，返回键先关面板）/
  润色与问答模型 / 通用与外观（切到暗黑）/ 说话
  （下拉菜单，返回键先关菜单）/ 搜索设置（输入 `proxy`，点开后停在「连接」的网络代理）/ 词典（全屏编辑器）、本机与配对页、返回逐级、说话页两次返回退出、内存与掉帧；
  `summary.txt` 逐项记录，截图与界面树回传后逐张查看。
  2026-10-28 起（R8、无边框、大屏与悬浮球）另外检查：设置页检查更新、扫码页打开相机、规则导出打开系统分享面板；
  横屏一轮（说话页按住说话录一次、本机与配对页、扫码页的相机预览、6 位验证码、记录、设置、语音模型的服务商面板、设置 › 说话 的下拉面板、
  词典编辑器，回到说话页仍在运行）；手机上把显示改成折叠屏展开后的内屏
  （1840 × 2208、420 dpi）再改回（Device Farm 没有折叠屏，平板跳过这一步）；悬浮球（`docs/dictation.md` §20.12 的门禁）；
  整次运行里应用自己的日志中没有 `ClassNotFoundException`、`NoClassDefFoundError`、`NoSuchMethodError`、
  `NoSuchFieldError`、`UnsatisfiedLinkError`（R8 删掉或改名了按名字查找的东西时会出现）。改过的旋转、显示尺寸和无障碍设置
  在退出时（`EXIT` trap）恢复。
- 结果（2026-10-07，换成「简约中性」配色后的 `rn-style-c2`，同一个 APK 在三台手机上全部通过）：

  | 设备 | 冷启动 | 首屏 | 内存（TOTAL PSS） | 跟随系统时的强调色 |
  | --- | --- | --- | --- | --- |
  | Pixel 8 · Android 15 | 473 ms | 3 s | 258,942 KB | 壁纸取色（这台机器是绿色） |
  | Galaxy A54 · Android 13 | 662 ms | 3 s | 250,038 KB | 壁纸取色（青蓝） |
  | Pixel 3 · Android 10 | 916 ms | 2 s | 288,094 KB | 系统不提供，用墨蓝 |

  三个标签页、设置各页、暗黑主题、跟随系统（开关打开后强调色换成壁纸色）、下拉菜单（返回键先关菜单）、词典编辑器、
  规则、场景、记录设置、反馈、关于、本机、配对页（扫码与 6 位验证码两种方式的界面）、逐级返回、说话页两次返回退出
  都通过，没有崩溃。按住说话录音 4 秒，AAudio 录音正常结束；机房里没人说话，引擎给出「没有听到声音」（`rn-accept-4`
  里 A54 识别出了文字）。Device Farm 上配对不了电脑，配对后的链路（发到电脑、同步）留给用户验收。
- 2026-10-11（服务商卡片与底部面板，0463ff63 的调试构建）：Pixel 3、Pixel 8、Galaxy A54 全部通过，包括新加的
  「点卡片打开面板、返回键先关面板」。截图里面板上的输入框是页面的灰色底（Paper 的输入框默认用页面背景色），
  改为面板自己的颜色（`ui/Sheet.tsx` 的 `sheetColor`）后在 Pixel 8 上复查。
- 2026-10-13（说话方式与取消判定，`feat/backup-history-phone` 的调试构建）：Pixel 3、Pixel 8、Galaxy A54 上按住时手指
  滑动 58 dp 再松开照常识别（机房里没人说话，结果是「没有听到声音」），上滑 200 dp 再松开取消；点按开始、再次点按结束
  在三台上都由核心日志确认。第一轮发现「说话方式」分段居中时没有宽度、在真机上缩成一条（改为固定宽度并加说明），
  以及脚本会点到被悬浮标签栏挡住的设置行（`find_node` 现在跳过它们）；录音时界面一直在动，uiautomator 读不到新的界面树，
  脚本先删旧文件，点按改为按事先读到的位置。修好后 Pixel 8 上全部检查通过。
- 2026-10-28（PR #199：R8、无边框、横屏与大屏、悬浮球与手势粘贴；发布密钥签名的 R8 包，SHA-256 `d004eefd…`）：
  Pixel 9 · Android 16、Galaxy A54 · Android 13、Pixel Tablet · Android 16 全部通过（第 5、6 轮）。冷启动 538 / 783 / 610 ms，
  首屏 3 s，TOTAL PSS 395,114 / 342,732 / 320,158 KB。横屏一轮、两台手机上模拟的折叠屏内屏、悬浮球（手势粘贴开与关时各录一次、
  5 秒空闲收成把手、按住 8 秒不收起、旋转后仍在屏幕内）都通过；整次运行里没有类缺失、方法缺失或原生库加载失败的日志。
  Device Farm 没有折叠屏（2026-10-29 查过它的 105 台 Android 设备），折叠屏只按展开后的内屏尺寸（`wm size 1840x2208`）在手机上
  模拟；用户 2026-10-29 同意以此代替真机折叠屏验收，折叠与展开之间的切换没有在真机上验过。
  Android 13 上状态栏与导航栏透明、图标深浅正确，API 29–34 不需要保留 `AppTheme` 的栏颜色。发现并修正的应用问题：手机横屏时
  底栏挡住了按住说话按钮（改为左侧的竖向标签栏，§5）。前几轮的失败都在脚本：横屏时找不到底栏里的标签、设置页保留了上次的
  滚动位置、5 秒自动收起在录音之前打开（把手上的滑动是拉出悬浮球）、启动器不随旋转转向、状态栏下的点击、滚动未停时的点击、
  系统通知横幅盖住页面；都已修正（`acceptance.sh`）。
- 跑通之前修掉的问题：相机插件删掉了 `RECORD_AUDIO`（§6）；返回键关菜单时页面也跟着返回（Paper 的返回监听
  不拦截，`Select` 自己拦）；上面 §5 的菜单竞态；以及脚本自身的几处（Pixel 8 的标签文字离导航栏太近，改按
  testID 点；欢迎页的「连接电脑」既是标题又是按钮；慢手机上返回提示在读取界面树之前就消失了）。

## 8. 验收（用户）

安装发布页的 `Voltip_<版本>_android_arm64.apk`（或本机构建的 `dist/android-rn/` 下的 APK；两者签名不同，
换装要先卸载），在装过 0.0.49 及更早 Tauri 版的手机上直接覆盖安装，确认配对、设置和记录都在，再看：

1. 观感：MD3 控件、水波纹、转场、深浅色、状态栏和导航栏、字体缩放后的布局。
2. 手势：返回手势逐级返回、说话页两次返回退出。
3. 功能：未配对时按住说话（内置云服务）结果进剪贴板；扫码或输入 6 位码配对电脑；按住说话发到电脑；
   发送文字；记录与详情；设置各页可改且与电脑同步。

## 9. 风险与取舍

- 两份 React（19.3.0 / 19.3.1）与复制的 hooks：并存期间的代价；RN 胜出后把不依赖 DOM 的 hooks 抽到一个以
  react 为 peer 依赖的包。
- 复制的 Rust 外壳模块：同上，二选一后合并。
- APK 体积：实测 64.0 MB（arm64；`libvoltip_rn.so` 19.8 MB，许可证文本压缩后约 0.13 MB），比预估的 45–50 MB 大；RN 胜出后再看
  拆分 ABI、去掉不用的 Expo 模块。
- 没有模拟器（本机无 KVM），设备上的问题只能在 Device Farm 上复现；先跑一次只含启动的冒烟构建，
  确认工具链和设备链路再铺开页面。

## 10. 如果 RN 版胜出

- `apps/mobile-rn` 接替 `apps/mobile` 的 applicationId（发布密钥和 `release-candidate.yml` 的 Android 腿已经共用），
  补上应用内更新与 AAB；
- 合并复制的 Rust 模块与 hooks；
- `docs/site` 的手机端页面与截图重拍。

## 11. 进程里的外壳与悬浮球（2026-10-28）

悬浮球（`docs/dictation.md` §20.12）在应用的界面关掉之后也要能录音和识别，所以外壳不再属于 JavaScript 的原生模块，
而属于进程。

- **`VoltipRuntime`**（Kotlin `object`，`modules/voltip-native`）：持有进程唯一的 `VoltipShell` 和 `VoltipHost`，
  `start(context)` 幂等（含 `Keyring.initializeNdkContext`），谁先需要谁启动。`VoltipHost`
  把每个事件和电平帧交给监听者列表（`CopyOnWriteArrayList`）：原生模块在 `start` 时把自己的 `sendEvent` 登记为监听者，
  `OnDestroy` 时注销；JavaScript 重新加载时只换监听者，不换 host（`ffi.rs` 换 host 的路径留给测试）。
  中继的网络回调和代理也在这里，与进程同生命周期。`fire(command)` 在进程级的协程作用域里发出不等答复的命令，
  悬浮球关闭时发出的取消也能送到。`VoltipHost` 打开页面时用原生模块登记的当前 activity，没有就加
  `FLAG_ACTIVITY_NEW_TASK`。
- **`BubbleService`**：前台服务（`foregroundServiceType="microphone"`，`START_NOT_STICKY`），只由应用在前台时启动
  （Android 不允许从后台启动的前台服务使用麦克风）。原生模块的 `bubbleConfigure` 保存常规选项后调用 `BubbleService.apply`，
  开着且麦克风与「显示在其他应用上层」都已允许时启动，否则停止。服务在自己的协程作用域
  （`SupervisorJob() + Dispatchers.IO`）里调用挂起的 `invoke`，`onDestroy` 时取消；悬浮窗是 `BubbleOverlay`，
  界面在主线程更新。选项、位置、是否收进了边缘和界面文案存在 SharedPreferences（`BubblePrefs`）。
  `bubbleConfigure` 只合并传入的选项。启动和切换语言时只提交文案，避免用旧值改回其他开关。
- **原生模块的新函数**：`bubbleStatus()`、`bubbleConfigure(configJson)`（都返回 `BubbleStatus` 的 JSON）、
  `bubbleOpenOverlaySettings()`、`bubbleOpenNotificationSettings()`、`bubbleOpenAccessibilitySettings()`、
  `bubbleOpenAppSettings()`（应用信息页，放开受限设置用），以及 `setNavigationBarButtons(light)`（§5「无边框」）。JavaScript 侧是 `src/backend/bubble.tsx` 的
  `BubbleControl`，由 `Root.tsx` 交给 `<App bubble>`；测试换成假的实现，没有它时设置里不显示悬浮球。
- **上次粘贴结果** 通过 `BubbleStatus.lastPasteResult` 传递。设置页收到 `onBubbleChanged` 通知后重新读取状态。
  通知不带内容。结果只在进程内保留类别，不含正文和输入框标识。下一次悬浮球录音开始或悬浮球关闭时清除。
- **反馈中的悬浮球粘贴日志**（`BubblePasteDebug.kt`、`screens/Feedback.tsx`、`screens/PasteFeedback.tsx`）。悬浮球设置只显示上次粘贴结果。
  用户在「设置」›「关于与更新」›「反馈」›「问题」中展开「悬浮球粘贴日志」并开始记录后，`BubbleControl.recordPaste` 通过 `queuePasteRecording` 依次提交开始或停止请求。
  此时 `bubbleConfigure` 只接收 `pasteDebugEnabled`，只改变内存中的采集状态，不写入偏好，也不启动或重启麦克风前台服务。
  采集只汇总自动粘贴已有的检查结果和耗时，不增加无障碍查询或事件订阅。下一次听写完成时，`pasteDebugLog` 提供一条可预览的摘要。
  后续录音不覆盖预览。取消记录、清除日志、收起入口、切换反馈类型、退出反馈页、关闭悬浮球、发送成功或进程结束时清除。
  预览可长按选中复制。用户另行选择附带日志并发送后，日志才随描述提交。长度、传输和通知规则见 `docs/feedback.md`。
  `phase=capture` 表示首次查焦，`phase=check` 表示粘贴前复核。首次查询失败时不再复核，`action=skip` 表示未请求粘贴。
  日志字段和排除项见 `docs/dictation.md` §20.12。
- **清单**：`SYSTEM_ALERT_WINDOW`、`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_MICROPHONE`、`POST_NOTIFICATIONS` 与
  `BubbleService` 的声明在模块的 `AndroidManifest.xml`；`app.json` 列出这些权限，不再屏蔽 `SYSTEM_ALERT_WINDOW`。
- **手势与直接粘贴共用的服务**（`BubblePasteService`，`docs/dictation.md` §20.12）：`AccessibilityService`，在模块清单里声明
  （`BIND_ACCESSIBILITY_SERVICE` 权限保护，`android.accessibilityservice` 元数据指向
  `res/xml/voltip_bubble_accessibility.xml`，名称与说明在 `values` / `values-zh-rCN` 的 `voltip_bubble_accessibility.xml`）。
  它不订阅无障碍事件。`BubbleOverlay` 在后台协程中调用 `captureTarget()` 和 `pasteText()`。
  `BubbleFocusLookup` 在首次查询和粘贴前都核对窗口和输入框。Android 13 起，关闭节点缓存后若窗口列表缺项，
  可由系统返回的输入节点核对所属窗口。列表非空却未标明哪个窗口有焦点时，还可通过 `getRootInActiveWindow(0)`
  核对活动窗口中可见的输入框和它所属的窗口。仅有活动窗口不足以确认粘贴目标。
  节点须获焦、启用、可编辑且非密码框，所属应用窗口须在默认屏、有输入焦点且窗口 id 一致。
  若焦点在输入法、系统窗口或其他屏幕上，或窗口和节点信息冲突，保留剪贴板。服务不遍历控件树，不读取输入框已有文字。
  关闭悬浮球时，即使查焦尚未返回，也要阻止后续粘贴。连接状态由 `BubbleService` 通过 `BubbleStatus.accessibilityEnabled` 报告。
  判定逻辑是不依赖 Android 的纯 Kotlin（`BubbleSwipeDecision`、`BubbleFocusLookup`、`BubblePasteDecision`、`BubbleAutoStow`），由模块的
  JVM 测试覆盖（`build.gradle` 的 `testImplementation 'junit:junit:4.13.2'`）。
- **外观**（`BubbleFace.kt`、`BubbleLook.kt`、`BubbleWave.kt`，与说话按钮同一套画法，见 §5；状态见 `docs/dictation.md` §20.12）：
  `BubbleLook` 只有颜色，不依赖 Android，JVM 测试量它的对比度；浅色和深色两组功能色与 `theme/functions.ts` 的澄空、夜空相同，
  `functions.test.ts` 读 Kotlin 源码逐个比较。`BubbleWave` 是 `ui/waveBars.ts` 的 Kotlin 版，两边的测试和电脑的
  `packages/ui/src/wave/values.test.ts` 读同一份 `src/test/resources/wave-bars.txt`，改一处就要改另外两处。Kotlin 版每来一个响度推进一步，
  柱高和颜色写进固定的数组，画一帧不分配内存（`BubbleWaveTest` 量它），所以在后台录音时不增加垃圾回收。悬浮球浮在别的应用上，所以跟随系统的浅色或深色，不跟随应用的主题；
  系统切换时 `BubbleService.onConfigurationChanged` 让它重画。`ValueAnimator.areAnimatorsEnabled()` 为假时（系统关闭动画），
  外圈停在固定大小，弧线和色带不转，波形停在固定的样子。
- **模拟器验证** 用 `.github/scripts/paste-probe/` 里的两个测试应用。一个运行悬浮球和无障碍服务，用固定结果代替录音识别。
  另一个用原生 `EditText` 检查插入位置和请求次数，覆盖拒绝粘贴和密码框。测试服务可返回空窗口列表，
  也可让列表不标明焦点并让服务的 `findFocus` 返回空。后一组用系统提供的活动窗口和输入框所属窗口验证两种粘贴方式及密码框保护。
  两个测试应用都不进入发布包。
- **真机验证**：用户 2026-10-28 在真机上试过最初的版本，没有问题。2026-10-29 用户在自己的
  手机上覆盖安装 PR #199 头 `8c89f6c0` 的发布密钥签名包（SHA-256 `d004eefd18e981d6d5d1def27878ac3fc94ac177a37d5435c076966a2bd1dc03`，
  版本号仍显示 0.2.0；源码与合并后的 `74bd8cdd` 相同），按验收清单测过并确认没有问题：覆盖安装后配对、设置、历史都在，
  检查更新显示已是最新；说话页发到电脑与在手机上识别；横屏与左侧标签栏；悬浮球照常说话复制、5 秒空闲收起而按住说话时
  不收起；手势粘贴先出说明，「暂不开启」不开启，「同意并开启」进入系统无障碍设置，GitHub 安装包按「受限设置」说明能开启；
  左右两侧内滑后粘贴进微信、WhatsApp、Chrome、备忘录；处理中切换应用或输入框、密码框、识别失败或没有说话、滑远取消、
  不滑动松开、关闭服务后都只复制、不粘贴。0.2.1 的发布包（SHA-256 `6faea2ab…`）在 Device Farm 的 Pixel 8 · Android 15 上
  录 Play 声明视频时又走了一遍开启服务与手势粘贴（粘贴进另一个应用的输入框）。悬浮球与手势粘贴在 Device Farm 上的检查见 §7。
  2026-12-22，用户在小米 17 Pro Max（HyperOS 4.0.8.0）上确认，使用正式签名的 0.3.4 候选包（主线 `93d0bad5`，PR #318）后自动粘贴恢复。
  该次反馈未逐项区分应用、粘贴方式或实际触发的取焦分支。厂商系统的后台限制见 `docs/dictation.md` §20.12。
