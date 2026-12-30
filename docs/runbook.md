# 运行手册

## 本地开发

```bash
make relay                      # 中继：ws://127.0.0.1:47830/ws（debug 构建的默认 Relay）
pnpm install
make desktop-dev                # apps/desktop：Vite 1420 + Tauri 窗口
cd apps/mobile && pnpm tauri android dev   # 需要 Android SDK + NDK
```

无 Relay 时（设置 › 关闭 Relay，或未配置 `VOLTIP_RELAY_URL` 的 release 构建）不能配对，已配对的设备也连不上：0.1.0 起只走中继（`docs/pairing.md`「只走中继」）。本地开发用 `make relay` 起一个 127.0.0.1:47830 的中继，debug 构建默认连它。

### 无显示器主机上的交互测试（`make desktop-vnc`）

开发机没有显示器时，用浏览器远程操作一个真实桌面来手测 `cargo tauri dev`：

```bash
sudo apt-get install -y --no-install-recommends tigervnc-standalone-server tigervnc-tools novnc websockify \
  xfce4-session xfwm4 xfce4-panel xfdesktop4 xfce4-terminal dbus-x11 pulseaudio pulseaudio-utils
make desktop-vnc              # 打印 noVNC 地址与密码；会话里的终端自动运行 make desktop-dev（热重载）
scripts/dev-desktop-vnc.sh speak /path/to/sample.wav   # 按住热键时把样音送进假麦克风
make desktop-vnc-stop
```

- `scripts/dev-desktop-vnc.sh` 在 TigerVNC 显示 `:7` 上起 xfce 会话（真实窗口管理器，热键、悬浮胶囊、粘贴都能手测），Xvnc 只监听本机；浏览器入口是 websockify + noVNC，默认监听本机第一个局域网 IPv4 的 6080 端口，每次连接都要 VNC 密码（首次生成在 `~/.config/voltip-dev/`，权限 600）。会话里有终端，拿到密码就等于拿到本用户的 shell：只在内网使用，或设 `VOLTIP_VNC_BIND=127.0.0.1` 后用 `ssh -L 6080:127.0.0.1:6080 <主机>` 访问。
- 麦克风是私有 PulseAudio 的 null sink 监听（远程浏览器的声音传不进来），用 `speak` 播放样音代替说话。应用用 `make desktop-dev` 启动，所以带 `.env.build` 的内置引擎、`VOLTIP_DEV_SECRET_STORE=memory`（会话里没有 Secret Service，身份每次重建），数据目录是本用户真实的 `~/.local/share/voltip`。
- 2026-09-26 实测：会话里按住 Ctrl+Alt+Space 并 `speak` 公开中文样音，经云端 Qwen3-ASR-1.7B + 润色后粘贴成功（历史记录 `inserted / paste`，「开放时间：早上九点至下午五点。」）。

## 环境与端点

服务端主机名、令牌与模型名都在构建时注入编译期 `option_env!`（`docs/dictation.md` §3）；源码、TS、文档里只出现占位符。本机构建从 git 忽略的 `.env.build` 读取同名变量（`scripts/lib/build-env.sh`，`cp .env.build.example .env.build` 后填值），CI 从仓库 secrets 读取（清单与含义见 `.github/README-secrets.md`）。

| 变量 | 含义 |
|---|---|
| `VOLTIP_RELAY_URL` | 中继 `wss://<relay-host>/ws`；release 构建没有它就没有中继，手机无法配对和连接（除非用户在设置里填自己的中继），debug 默认 `ws://127.0.0.1:47830/ws` |
| `VOLTIP_ASR_URL` / `VOLTIP_ASR_TOKEN` / `VOLTIP_ASR_MODEL` | 内置识别服务：`https://<asr-host>`、应用令牌、模型名 |
| `VOLTIP_REFINE_URL` / `VOLTIP_REFINE_API_KEY` / `VOLTIP_REFINE_MODEL` | 内置润色服务：OpenAI 兼容基址、应用令牌、模型名。带上它的构建会预告内置润色的关闭日期，自己的服务要改日期，见下面「自建内置服务」 |
| `VOLTIP_UPDATE_PUBKEY` | 更新器公钥；发布工作流据此打开更新器，更新地址由仓库推出（`docs/dictation.md` §9） |
| `VOLTIP_UPDATE_URL` | 本机构建的更新清单地址，与发布相同：`https://github.com/<owner>/<repo>/releases/latest/download/latest.json`（发布构建由工作流算出） |
| `VOLTIP_UPDATE_MIRROR` | 可选：文档站更新通道的根地址（`https://voltip.firlab.app/updates`），桌面与手机都先问它、再问 GitHub；发布构建取仓库变量 `vars.VOLTIP_UPDATE_MIRROR` |
| `VOLTIP_MODEL_BASE_URL` | 可选：本地模型的第一下载源。有使用条款的模型（`ModelEntry.terms`，目前是 MedASR，Google HAI-DEF 条款）从不向它请求，也不能放到上面：条款把替他人托管模型算作分发（`docs/dictation.md` §10.10） |
| `VOLTIP_MODEL_RELEASE_BASE_URL` | 可选：模型发布包的主机，默认 `https://github.com`（`docs/dictation.md` §29.12）；发布构建不设，测试时可指向本机服务 |

打包脚本（`make windows-x64` / `make linux-x64` / `make android-apk`）与发布候选（`release-candidate.yml` 的 `prepare`）在任一内置引擎值为空时拒绝出包（`scripts/lib/require-builtin-engines.sh`），显式 `VOLTIP_ALLOW_NO_BUILTIN_ENGINES=1` 才放行，CI 的打包 job 就是这样出无内置服务的包。客户端里唯一的凭据是应用令牌；`scripts/build-windows-x64.sh`、release 的 Linux 腿与 Android 包检查（`.github/scripts/check-android-package.sh`）用 `strings` 扫描二进制，出现 `gsk_…` / `sk-…` 即拒绝出包。生产主机名守卫（`.github/scripts/check-no-production-hosts.sh`）从 `VOLTIP_PRODUCTION_HOSTS` 读要找的词，扫描整棵树，命中时只打印 `文件:行号`。

## 自建内置服务

内置服务只需要两个 OpenAI 兼容端点：`POST /v1/audio/transcriptions`（识别）与 `POST …/chat/completions`（润色，基址由 `VOLTIP_REFINE_URL` 决定）。推荐在前面放一个自己的网关：

- 网关校验 `Authorization: Bearer <应用令牌>`，通过后换成真正后端的凭据再转发：识别转给模型服务（例如 vLLM 上的 `Qwen/Qwen3-ASR-1.7B`），润色转给 LLM 服务商。服务商密钥只存在网关上。
- 上传体积上限至少 32 MB，读超时至少 120 s（长录音）；`GET /v1/models` 要能用应用令牌访问，引擎页的「测试连接」用它。
- 不要在网关上落盘音频。
- 轮换令牌：生成新令牌（例如 `openssl rand -hex 24`），网关同时接受新旧两个一段时间，更新 secrets / `.env.build` 后重新打包，旧版本淘汰后再删旧令牌。
- 健康检查：`curl -H "Authorization: Bearer $VOLTIP_ASR_TOKEN" https://<asr-host>/v1/models`。
- 内置润色的关闭日期（`docs/dictation.md` §3.19）：填了 `VOLTIP_REFINE_*` 的构建都按 `voltip_core::closing::REFINE_CLOSES_ON`（`crates/voltip-core/src/closing.rs`，现在是 2027 年 1 月 15 日）处理，不论服务是谁的。日期之前，使用内置润色的人会看到关闭的弹窗、卡片和日期标记；从这一天起，全新安装默认不开润色，润色请求返回 401、403、404、410 或 5xx 会被当成已经关闭。自己的服务要继续提供时，打包前把这个常量改成自己的日期，并同时改 `docs/dictation.md` §3.19、两份 README 与 `packages/shared/src/mock-backend.ts` 的 `MOCK_REFINE_CLOSES_ON`（测试会核对）。网关能回报额度时，让 `X-Voltip-Quota` 带 `refine-closed=0`、额度查询带 `refine.closed: false`（§27.3），偶尔出错就不会被当成关闭。
- 限流与记录（2026-10-07 起在网关上，2026-10-25 和 2026-12-25 放宽）：按客户端 IP，识别每秒 30 次、突发 100、同时 16 个请求；润色每分钟 20 次、突发 20，另有全站每分钟 90 次的上限。识别在自己的 GPU 上，限流只防止单个地址占满它：vLLM 当时同时处理 8 个请求（`--max-num-seqs 8`），2026-10-25 查看时两周 2329 个请求 99% 在 0.8 s 内完成，排队时间合计 0.035 s，当天改为同时 32 个（KV 缓存约 13 万 token，换参数时先起一个临时实例接住流量，再重建正式实例，请求不中断）；此前的每秒 3 次、同时 4 个，让共用一个出口的多人（办公室、运营商 NAT）同时开着实时预览时容易超限。润色用 Groq 免费层，额度按模型、按组织计算，所有用户共用：每个模型每分钟 30 次、每天 1000 次、每分钟 8000 token、每天 20 万 token（Groq 文档与响应头 `x-ratelimit-*`，2026-10-25），`qwen/qwen3.8-27b` 当天还出现过每分钟 1000 个输出 token 的上限（`max_tokens` 1200 被拒，稍后同样的请求又被接受）。全站上限按内置的三个模型合计。超限由网关自己回 429 和 `Retry-After`（识别 2 s、润色 10 s），润色的 429 在客户端显示为「内置服务繁忙」。网关另写一份 JSON 访问日志：时间、IP、路径、状态、大小、耗时、上游状态、UA、限流结果、润色的各次尝试（`tries`，见下一条），不记令牌和请求内容，保留 30 天；每天 00:15 汇总前一天的请求数、独立 IP 数、被拒数、上游 429、被拒的尝试（`refused`）、换模型后答出的润色（`failover`）与耗时，汇总不含 IP。隐私页「内置服务」一节写的就是这些。
- 识别能承受多少人同时说话（2026-12-25 凌晨在 GPU 主机上实测，主机上没有其他 GPU 任务）：模拟 N 个人不停地说话，按「整段输出」的实时预览节奏发送逐渐变长的 Ogg Opus，直接请求 vLLM，每档约 10 s。每人每秒约 3.3 个请求，所以每个 IP 每秒 30 次够 9 个人同时说话；此前的每秒 10 次只够 3 个人。

  | 同时说话 | 每秒请求 | 预览 p50 / p90 | 整句 p50 / p90 | 排队 |
  | --- | --- | --- | --- | --- |
  | 8 | 26 | 0.15 / 0.25 s | 0.25 / 0.29 s | 无 |
  | 18 | 61 | 0.20 / 0.35 s | 0.33 / 0.42 s | 无 |
  | 25 | 82 | 0.25 / 0.41 s | 0.37 / 0.58 s | 无 |
  | 35 | 94 | 0.37 / 0.70 s | 0.57 / 0.99 s | 最多 15 个 |
  | 50 | 108 | 0.68 / 0.94 s | 0.98 / 1.25 s | 最多 56 个 |

  25 人以内与空闲时差别不大，每秒约 110 个请求是上限。先满的是 vLLM 引擎进程的一个 CPU 核心，GPU 只用了三到四成，KV 缓存 2%：要再提高，起第二个 vLLM 实例让网关分流，不用换显卡。同一张卡上的 ComfyUI 出图时会低于这些数字。对照：2026-12-05 至 12-24 每天 41 至 95 个地址使用，最忙的一秒 6 个请求，没有请求被限流。
- 润色换模型（2026-10-25 起）：网关用 nginx 自带的 njs 模块（`ngx_http_js_module`）处理 `…/chat/completions`，应用与在线体验两条路径都是。先把应用的请求原样转给它选的模型；Groq 因限额、繁忙或模型下线拒绝时（413、429、5xx，或 400 / 404 且说明模型不存在或已下线），按内置模型列表（与 `VOLTIP_REFINE_MODEL` 同序）改用下一个模型再试，三个都被拒时应用才收到 429。回答里的 `model` 是实际回答的模型，历史记录显示的就是它。换到 gpt-oss 时请求加上 `reasoning_effort: "low"`，`max_tokens` 加 256、不超过 900 与原值中较大的一个，与客户端对 gpt-oss 的做法相同；换回 Qwen 时去掉 `reasoning_effort`，`max_tokens` 不超过 900。被 Groq 以 429 拒绝的模型在它给出的 `Retry-After` 内（没有时 10 s，最多 10 分钟）先不用，下线的模型 10 分钟，5xx 15 s；只因这一请求太大被拒（`Request too large`）时不算。已经用了 12 s 时不再换（客户端等 30 s）。流式请求、不是 JSON 的请求和列表以外的模型只转发一次。每次尝试以 `模型:状态` 记进访问日志的 `tries`。
- 网站的在线体验与统计（2026-10-07 起）：网关另开 `/try/v1/`（识别）、`/try/refine/v1/`（润色）和 `/stats/`（每日汇总的 JSON），各用一枚独立令牌，应用令牌访问不了。`/try/` 只由 voltip.firlab.app 的 Pages Functions 调用，它在 `X-Voltip-Client` 里带上访客的 IP，网关按这个地址每分钟限流，并记进访问日志；站点自己再按地址每小时、全体每天限额（firlab `voltip/README.md`「The try page and the admin page」）。汇总脚本每小时刷新当天的数字，并把汇总推送给站点（管理页读站点收到的这份，不再跨境实时拉取）。两枚令牌只存在网关与 Pages 项目的 secrets 中。
- 当前部署（2026-10-08 起）：网关、识别模型与中继在同一台 GPU 主机上，前面是云厂商的应用负载均衡器（ALB），TLS 证书由负载均衡器托管。负载均衡器的 443 把 `<asr-host>` 和 `<relay-host>` 都转到主机 nginx 的 8080（安全组只放行负载均衡器）：`<asr-host>` 走上面的网关规则，识别转本机 vLLM，润色直连服务商；`<relay-host>` 的 `/ws` 转本机中继。nginx 只信任 VPC 内负载均衡器带来的 `X-Forwarded-For`，限流和日志按真实客户端 IP；中继以 `--trust-proxy 127.0.0.1` 运行，按 nginx 转来的这个地址限流（见下文「中继部署」）。负载均衡器的空闲超时设为 3600 s，中继的长连接才不会被切断。客户端里编译进去的主机名不变，迁移时只改 DNS（CNAME 指向负载均衡器），GitHub secrets 与 `.env.build` 都不用动。

已知取舍：应用令牌是所有客户端共享的静态令牌，任何拿到安装包的人都能从二进制里提取出来，然后直接调用网关。它只授予识别和润色两类转发，可以随时在网关吊销；公开分发时应在网关上做限流与用量上限，或者换成按用户签发的短期令牌。令牌**不会**跟随用户自定义的地址发出（`docs/dictation.md` §3）。

## 中继部署

```bash
# 静态 musl 二进制，任何 glibc 的 Linux 主机都能跑
cargo build --release -p voltip-relay --target x86_64-unknown-linux-musl
scp target/x86_64-unknown-linux-musl/release/voltip-relay <host>:/usr/local/bin/voltip-relay
```

一种部署方式：

- systemd `voltip-relay.service`：`ExecStart=/usr/local/bin/voltip-relay --bind 127.0.0.1:47830 --trust-proxy 127.0.0.1 --policy /etc/voltip/relay-policy.json --policy-override /etc/voltip/relay-policy.override.json`，`Environment=VOLTIP_RELAY_JSON_LOGS=1`，`DynamicUser=yes`，`Restart=always`；`journalctl -u voltip-relay -f` 看 `pairing session created / peer joined` 等结构化日志。
- 最低版本（`docs/pairing.md`「最低版本」）：`/etc/voltip/relay-policy.json` 由管理台的同步程序写，`relay-policy.override.json` 由运维手写，存在且有效时整份优先。两个文件都要让中继的运行用户读到（内容不是秘密）：当前部署中继以 `voltip` 用户运行（`User=voltip`），`/etc/voltip` 为 `root:voltip 0750`，策略文件为 `root:voltip 0640`（同步程序的默认权限）；用上面的 `DynamicUser=yes` 时，目录要 0755、文件要 0644。读不到时中继记一条告警，沿用上一份有效策略，从没读到过就不设最低版本。同目录的同步配置 `admin-sync.env` 为 `root 0600`。中继每 30 秒检查一次两个文件。紧急放开：写入 `{"schema":1,"min_version":null}` 到覆盖文件，30 秒内生效；删掉覆盖文件即回到同步来的策略。坏文件不会替换上一份有效策略，启动日志和告警写明读到了哪一份。
- 统计：`curl http://127.0.0.1:47830/stats`（`docs/pairing.md`「中继统计」「中继限额」）。只在中继主机上访问，nginx 不要转发 `/stats`。`/healthz` 的 `policy_revision` 是生效的策略版本。
- 设备票据（`docs/pairing.md`「设备票据」）：加 `--ticket-key-file /etc/voltip/relay-ticket.key`（64 个十六进制字符，`root:voltip 0640`，与 `voltip-auth` 签票用的 `K_ticket` 相同）。配了它，`hello_ack` 就带 `ticket`，中继开始验票和计数；不配时中继不要也不读票据，自己架的中继照旧。门禁和限额都在策略文件里（`require_ticket`、`limits`），默认关。紧急放开：覆盖文件写 `{"schema":1,"min_version":null}`（没有最低版本，门禁随之不生效），30 秒内生效。
- 中继在反向代理后面时必须给出 `--trust-proxy <代理的地址或网段>`（可以写多个或用逗号分隔，环境变量 `VOLTIP_RELAY_TRUST_PROXY`）。中继按客户端 IP 限流（`docs/pairing.md`「Relay 侧防护」），代理后面每条连接的 TCP 对端都是代理自己，不给这个参数时所有用户共用一份额度（2026-10-12 发现线上就是这样）。中继只读这些对端发来的 `X-Forwarded-For`，从右往左跳过可信代理，取第一个其他地址，规则与 nginx 的 `real_ip_recursive on` 相同；其他对端发来的这个头一律忽略，客户端伪造不了。启动日志 `relay listening … trusted_proxies=[…]` 列出生效的代理；直接对外监听时（例如 `deploy/relay/Dockerfile`）不要给。
- 放在负载均衡器后面时（当前做法，见上文「当前部署」），TLS 在负载均衡器上，nginx 只做 `/ws` 的升级转发，负载均衡器空闲超时不低于 3600 s；nginx 要先用 `set_real_ip_from` 与 `real_ip_header X-Forwarded-For` 还原客户端地址，`$remote_addr` 才是客户端。单独一台主机时：
- nginx vhost `<relay-host>`（Let's Encrypt，acme.sh）：`location /ws` 走 `proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade"; proxy_set_header X-Forwarded-For $remote_addr; proxy_read_timeout 3600s;` 到 `127.0.0.1:47830`；`location /healthz` 直通。中继只监听回环，外网只见 443。
- 校验：`curl https://<relay-host>/healthz` → `ok`；再用真实客户端过一遍握手、配对与双向 E2EE 消息：

```bash
VOLTIP_LIVE_RELAY_URL=wss://<relay-host>/ws cargo test -p voltip-core --test e2e live_relay -- --nocapture
```

该测试未设置变量时自动跳过，离线套件保持封闭。2026-09-25 对一台线上中继实测：TLS + WebSocket 升级 + 会合 + 配对 + 双向消息 0.8 s，nginx 记录两条 `GET /ws … 101`；2026-10-08 迁到负载均衡器后面再测一次通过（3.0 s，客户端在国内）。同一天发现并修复：`voltip-transport` 的 rustls 没有绑定加密 provider，不链接 reqwest 的二进制（移动端、core 测试）拨 `wss://` 会 panic（`crates/voltip-transport/src/endpoint.rs@regression_wss_dial_has_exactly_one_crypto_provider`）。

Relay 无状态（内存里只有活动会话 / 频道），可水平扩展前提是同一对设备落在同一实例（按 `channel` / `session_id` 做粘性路由）。

## 设备票据与 voltip-auth

`docs/pairing.md`「设备票据」的服务端在私有仓库 `sunerpy/voltip-admin`（`auth/`、`gateway/` 的 `access.js`、`sync/`、`site/`），主机与部署细节写在那里的 README。这里只记密钥和操作：

- 三把密钥，各 32 字节随机数：`K_master`（派生每个版本的构建密钥；`voltip-auth` 的 `/etc/voltip/auth-keys.env`、GitHub secret `VOLTIP_ACCESS_MASTER`、维护者本机 `~/.config/voltip/access/master.key`，0600）、`K_device`（只在 `voltip-auth`）、`K_ticket`（`voltip-auth` 签票，中继的 `--ticket-key-file` 和网关的 secrets include 验票）。都不进 `.env.build`（它的 `VOLTIP_*` 会全部导出给构建），写入时从文件读、不打印。
- 本机打包：`scripts/build-*.sh` 在读完 `.env.build` 后 source `scripts/lib/build-key.sh`，有主密钥文件就派生当前版本的构建密钥；没有就打出不带密钥的包（不换票，门禁打开前照常可用）。产物扫描（`voltip_scan_build_key`）确认密钥不整把出现、构建确实带上了它。
- 发版：CI 每条打包腿的「Derive the build key」步骤派生并遮住密钥，设 `VOLTIP_REQUIRE_BUILD_KEY=1`，缺 `VOLTIP_ACCESS_MASTER` 或 `VOLTIP_AUTH_URL` 时候选构建失败。
- 打开门禁（只允许官方构建）：先在管理台看最近 24 小时有效票的占比（中继 `auth.ok`、内置服务按票据计数的占比）；调高最低版本到带票据的版本，再打开「只允许官方构建」，它同时写中继和网关的 `require_ticket`。`min_version` 为空时管理台拒绝打开。
- 撤销设备：管理台「设备」里撤销，`voltip-auth` 不再给它证明和换票；门禁打开时，它已经建立的中继连接在票据到期时（最多 1 小时）断开，内置服务在票据到期后拒绝它（门禁关闭时撤销只是不再发票）。
- 某个版本的构建密钥泄露：在管理台「设备」页停用这个版本（`voltip-auth` 不再给它证明和发票），或调高最低版本越过它。换主密钥：新主密钥同时写进 GitHub secret 和 `voltip-auth`，旧版本的设备再证明时会失败（它们的构建密钥由旧主密钥派生），所以换主密钥等于让所有旧版本失效，只在必要时做。
- `voltip-auth` 不可用：统计期没有影响；门禁打开后，拿不到新票的设备最多 1 小时后连不上中继、用不了内置服务。在管理台关掉开关（不依赖 `voltip-auth`），最多约 5.5 分钟生效。

## 内置服务的额度与管理台

- 内置服务的网关按设备计数每天的识别秒数和润色次数（`docs/dictation.md` §27）。网关配置、计数脚本 `quota.js`、管理台和同步程序在私有仓库 `sunerpy/voltip-admin`（`gateway/`、`site/`、`sync/`、`relay/`），部署细节与主机写在那里的 README，不进这个仓库。
- 额度配置：网关主机的 `quota.json`（同步程序写）与 `quota.override.json`（运维手写，存在且有效时整份优先），`{"schema":1,"mode":"count"|"limit","device":{"asr_seconds":3600,"refine":100},"ip":{"asr_seconds":3600,"refine":100}}`；读取与失败规则与中继的策略文件相同。`count` 是统计期，只计数不拦截；`limit` 在用完时回 429（`insufficient_quota`）。
- 统计期切到限量：在管理台「内置服务」里切换，确认近 7 天每台设备用量的分布（中位数、90%、99%、达到上限的占比）后保存。同步程序 5 分钟一轮，网关下一个请求就用新配置；客户端在下一个答复的 `X-Voltip-Quota` 里看到新的上限。
- 回滚：管理台「恢复上一个设置」；管理台不可用时，在网关主机写 `quota.override.json`（例如 `"mode":"count"`），删掉即回到同步来的配置。
- 计数在 njs 的共享内存里，网关容器重启后当天的计数清零；需要重启网关时尽量在北京时间 0 点前后。
- 管理台只在 Cloudflare Access 之后（`docs/threat-model.md`）；同步程序用 Access 的 service token，放在中继主机的 `/etc/voltip/admin-sync.env`（`root 0600`）。

## 发布

工作流都跑在 GitHub 托管的 runner 上：

- `ci.yml`：push `main` / PR → `changes`（`.github/scripts/changed-code.sh`：只改了 `docs/**`、`*.md`、`LICENSE*` 时 `code=false`；新分支、API 失败或一次推送 300 个以上文件都算改了代码）→ 并行的 `verify-rust`（`VERIFY_GATES=rust`：格式、features、clippy、交叉检查、覆盖率下跑一遍测试、cargo-deny、IPC e2e）与 `verify-web`（`VERIFY_GATES=web`：web 门禁、台账、主机名守卫、发布脚本测试，外加带 `VOLTIP_PRODUCTION_HOSTS` 的守卫；fork 与 Dependabot 的 PR 没有 secrets，跳过这一步）、`codecov`（上传覆盖率，只做报告，不阻塞）、`windows-cross`（`make windows-x64`，无内置服务）→ `windows-native`（Windows Server 上无头运行便携包与安装后的 exe）、`hooks-windows`（Windows 桌面上真实的单键钩子）、`smoke-desktop`（Xvfb 与纯 Wayland 冒烟、X11 真实钩子、无头识别）、`android`（对 Android 目标跑 clippy；用 `scripts/build-android-rn.sh --unsigned` 构建 React Native 版未签名的 release APK 与 AAB，用当次生成的临时密钥签名，再跑与候选相同的包检查）→ `android-device`（把这个 APK 装进 Android 15 模拟器并启动：首屏出现、20 秒内不退出、日志里没有致命错误，`.github/scripts/android-device-smoke.sh`）、`ci-success` 聚合（CI 的总结论）；另有 `candidate-status` 给不是发布 PR 的 PR head 写 `Release candidate = success`（见下面的 ruleset）。只改文档时 `verify-web` 照常跑，其余构建、测试、平台 job 跳过；`ci-success` 只在 `changes` 判定为只改文档时接受跳过，其他任何跳过、失败或取消都判失败。CI 不注入任何内置引擎值。
- CI 的速度（2026-09-28 实测后调整）：Rust 测试只在覆盖率门禁里跑一遍（原先 `cargo test` 与 `cargo llvm-cov` 各编一遍、各跑一遍，各约 170 秒）；这一遍由 cargo-nextest 运行（2026-11-10，`cargo llvm-cov nextest`，设置在 `.config/nextest.toml`）：每个测试一个进程，所有测试二进制的测试一起排队，不再等一个二进制跑完才开始下一个；本机 32 核上整个覆盖率门禁 431 → 278 秒，测试数（2086 个通过、42 个跳过）和行覆盖率（92.95%）不变；跑过 60 秒的测试在日志里标为 `SLOW`，跑过 10 分钟的被终止并记为 `TIMEOUT`；`verify` 拆成可并行的两半；Cargo 缓存只从 `main` 保存（PR 的缓存只有同一个 PR 能用，而仓库 10 GB 的上限会把 `main` 的挤掉），不缓存 `~/.cargo/bin`；dev / test 构建只留行号表（`CARGO_PROFILE_DEV_DEBUG=line-tables-only`）；清理预装 SDK 只在剩余空间不足 40 GB 时做（`.github/scripts/free-disk-space.sh`，托管 runner 实测开跑时有 86 GB）；CI 的 Windows 包复用按全部输入（锁文件、清单、`about.toml`、生成脚本与许可证文本）缓存的第三方声明，省掉约两分钟的 cargo-about（`VOLTIP_NOTICES_CACHED=1`，发布总是重新生成）；下载失败重试（`CARGO_NET_RETRY`、`RUSTUP_MAX_RETRIES`）；桌面壳的 lib 只编成 `rlib`（2026-10-05）：Tauri 模板为手机准备的 `staticlib` 和 `cdylib` 让 release 构建的每个依赖都同时生成机器码和 bitcode，去掉后依赖只生成 thin LTO 用的 bitcode（`-C linker-plugin-lto`），本机 32 核冷构建 224 → 156 秒，target/ 3.3 → 2.4 GB；macOS 腿的钥匙串测试程序是带 `keychain-harness` feature 的 bin 而不是 example（example 会带上 dev-dependencies，它们的 feature 让应用构建的 60 多个 crate 重编一遍，Intel Mac 冷跑时 11 分钟），应用构建之后只需再编这个包本身；voltip-server 的 release 构建单独用 16 个代码生成单元（2026-11-10，根 `Cargo.toml`）：只有一个单元时整个 crate 是一个 LLVM 模块，LLVM 优化要 862 秒、ThinLTO 链接 303 秒，候选的 Linux 腿为此等 19–34 分钟；拆开后 4 个并行任务下分别是 2 秒和 26 秒，其余包仍是一个单元。`verify-*.log` 里每道门都记了耗时（`secs=`）。
- `ci.yml` 的 `macos` job（2026-09-28 从 `macos.yml` 并入）：推送 `main` 或手动运行时在 `macos-15`（Apple 芯片）与 `macos-15-intel`（Intel）上构建 ad-hoc 签名的 `.app` 和 `.dmg`（发布包用固定证书，见下面「macOS 签名」），用 `.github/scripts/check-macos-bundle.sh` 检查，并确认发布用的检查会拒绝这个 ad-hoc 包，跑 macOS 单元测试、真实的事件 tap（仅 Apple 芯片，先在 TCC 里给测试程序授予辅助功能）、无头识别，以及桌面上的 `scripts/smoke-tray-macos.sh`（标题栏左端的内容离红绿灯至少 12 pt，菜单栏图标、菜单与各项操作，截图随产物保存）；不跑在 pull request 上。在 push 和手动运行时 `CI Success` 等它（规则在 `.github/scripts/ci-success.sh`，只有 pull request 上允许它被跳过），所以 `main` 上任何一台 Mac 失败，下一个候选都过不了 `source-gate`；Cargo 缓存从 `main` 保存。
- release-please 的 PR（作者 `github-actions[bot]`、分支 `release-please--branches--main--*`、标签 `autorelease: pending`）和它合并到 `main` 的发布提交只改版本号和 CHANGELOG，只跑 `verify-web`：候选在同一个 head 上构建并检查每个安装包，而 head 的基点已经通过 CI（`.github/scripts/changed-code.sh`）。同样的改动换个作者或没有标签，照常跑完整 CI。
- 发布是「构建一次再晋升」（2026-09-28 用户选定）：安装包在发布 PR 上构建、签名、证明并封存，合并后只校验和发布，不再编译。
  - `release.yml`（控制器）：每次推送 `main`，release-please 维护 Release PR（`release-please-config.json`）。PR head 与 `main` 同步时，`dispatch_candidate` 用 `gh workflow run` 派发 `release-candidate.yml`（`mode=automatic`，带 PR 号、head、base）；head 落后 `main` 时不派发，只在 step summary 说明怎么恢复。
  - `release-candidate.yml`（候选）：`prepare` 校验工作流身份（受保护的 `main`）、PR 身份，以及 `.github/scripts/check-release-delta.py` 的 delta 证明：head 相对 `main` 只改了 `CHANGELOG.md`、`.release-please-manifest.json` 和三份 `package.json` 的版本号，任何模式下证明失败都停止，因为构建腿带着生产和签名 secrets。之后做原 preflight 的三件事（`check-config`、内置引擎 secrets、主机名守卫），并把 head 的 `Release candidate` 置为 pending。
  - 五条构建腿（Windows 交叉构建、Linux、Apple 芯片与 Intel macOS、Android）在根目录检出被构建的源码，在 `.release-tooling/` 检出本工作流所在提交的发布脚本（`updater-json.py`、`check-macos-bundle.sh`、`tauri-bundle-retry.sh`、`install-cargo-tauri.sh`、`artefact-checks.sh`、`appimage.sh`、`android-toolchain.sh`、`sign-android-package.sh`、`check-android-package.sh`）；定义产品的脚本（Makefile、构建脚本、第三方声明、`forget-sherpa-onnx-build.sh`）来自源码。缓存 `release-<target>` 只存 Cargo 的 registry（macOS 腿还有 `~/.cargo/bin` 里自己编译的 cargo-about），不存 target/（2026-10-05：各腿约 4 GB 的 target/ 缓存让仓库超过 GitHub 10 GB 的缓存上限，最久没用的条目先被删，被删的是 PR 不会读的 `ci.yml` macOS 缓存；`main` 的 Intel 腿因此冷编译 47 分钟，0.0.44 的候选没等到 `CI Success`）。构建腿每次冷编译只让候选包晚一些完成：`source-gate` 等的是 `main` 的 CI，不是构建腿。
  - 两条 macOS 腿都跑在 Apple 芯片的 `macos-15` 上（2026-11-10 起）：Intel 包用 `--target x86_64-apple-darwin` 交叉构建。原因是 `macos-15-intel` 上这条腿冷编译要 21.2 分钟，同样的构建在 `macos-15` 上 12.0 分钟（0.3.1 的候选 42733161564），而且这个镜像 2027-08 下线。`check-macos-bundle.sh` 照常检查每个 Mach-O 只含本腿的架构、minos ≤ 11.0，并运行包里的 `--version`，在 Apple 芯片上由 Rosetta 2 执行；Intel 机器上的真实运行仍由 `ci.yml` 的 `macos` job 和 `install-scripts.yml` 在 `macos-15-intel` 上做。
  - Linux 腿还构建无头服务端（`docs/dictation.md` §23.5）：在签名步骤之前，源码的 `scripts/build-server-linux-x64.sh` 用同一份腿级 env（内置服务相同）构建、检查并打包 `voltip-server-<版本>-linux-x64.tar.gz`，把解开的包无头运行一遍；`.release-tooling` 的 `artefact-checks.sh` 再扫一次二进制（提供商密钥、`VOLTIP_SERVER_SONAMES`）。`collect --extra` 把它收为 `extra` 产物：与 Windows 的便携 zip 一样进入候选清单、证明、`SHA256SUMS` 和 Release，不进 `latest.json`（服务端没有自动更新）。
  - Linux 腿的 AppImage：签名步骤之前，`.release-tooling` 的 `scripts/lib/appimage.sh` 在 tauri-bundler 的工具目录放好固定的 AppRun（核对 SHA-256，权限 0755；打包器自己下载的那份是 0770，firejail `--appimage` 下普通用户启动不了，见 `docs/dictation.md` §14.5）；打包之后检查 AppImage 的每个条目都能被所有用户读取、能执行的都能被所有用户执行（`unsquashfs`，来自 `squashfs-tools`），不通过就不收集。`make linux-x64` 做同样的两步。
  - `source-gate` 不重跑测试：要求 `ci.yml` 在 head 所在的 `main` 提交（backfill 时是标签提交）上 push 运行的 `CI Success` 通过，最多等 45 分钟。`CI Success` 等 `ci.yml` 里除 Codecov 上传之外的全部作业，包括两条 macOS 腿（`scripts/release/test_release_workflows.py` 检查这一点；v0.0.5 就是在它还不等 macOS 时，从一个 Intel 腿失败的提交发出去的）。`aggregate`（唯一持有 `id-token: write`、不执行项目代码的 job）用 `scripts/release/candidate.py seal` 核对五条腿齐全、每个文件与证据一致，写 `candidate-manifest.json`，证明全部文件和清单，上传 `release-candidate`（保留 14 天）。`gate` 按结果把 `Release candidate` 写成 success 或 failure（只在 automatic 模式写）。
  - 实测（0.0.4 backfill、0.0.5 自动路径，2026-09-28）：候选约 26 分钟，四条腿并行，Intel macOS 腿约 25 分钟是关键路径（Linux 8.6、Windows 8.1、Apple 芯片 10.7 分钟）；合并到公开 2 分 31 秒（同轮构建时是 20–35 分钟）。
  - 合并（squash）后 release-please 打标签并建草稿 Release，控制器的 `resolve_release` 按合并的 PR head 上 `github-actions[bot]` 写的最新 `Release candidate` 成功状态找到候选运行，校验它是 `main` 上成功的 `release-candidate.yml` 运行；`promote`（`environment: release`，不装编译器和包管理器）用 `candidate.py verify` 核对身份（PR、head、tree 等于标签提交的 tree、版本、工作流 SHA、运行号），对每个文件 `gh attestation verify`，用 minisign 校验每个 `.sig`，写 `latest.json`（四个桌面平台，地址都指向本次 Release 的资产；更新器不服务 Android，APK 与 AAB 只进 Release 和 `SHA256SUMS`）与 `SHA256SUMS` 并证明，上传后逐个核对远端字节，再把草稿转为正式。没有 `push: tags` / `release:` 触发。
- 仓库 ruleset：`main`（24076328）禁止删除与强推，谁都不能绕过；`release-candidate` 要求 `CI Success`（来源固定为 GitHub Actions，app id 15368）和 `Release candidate` 两项检查，并且 PR 必须与 `main` 同步才能合并（strict），只有仓库管理员（所有者）能绕过，所以直接推 `main` 照常可以。
  - 普通 PR 由 `ci.yml` 的 `candidate-status` 写 `Release candidate = success`，`CI Success` 由它自己的 CI 运行给出；fork 与 Dependabot 的只读令牌写不了状态，这类 PR 等 `CI Success` 变绿后由所有者 `gh pr merge --squash --admin` 合并。
  - 发布 PR 是机器人开的，它的 CI 运行停在 `action_required`，要先批准（`gh api -X POST repos/<owner>/voltip/actions/runs/<id>/approve`），否则没有 `CI Success`，PR 无法合并。
  - 发布 PR 只有候选能让它可合并：等该 head 上的 `Release candidate` 变绿，再 `gh pr merge <n> --squash --match-head-commit <head>`。
  - 没有合并队列：`ci.yml` 也没有 `merge_group` 触发。以后要启用，必须同时恢复触发器，并给合并组的 SHA 写 `Release candidate`，否则队列会一直卡住。
- 发布恢复：
  - head 落后（release-please 没改说明时不重写 PR，例如 `ci:`、`docs:` 推送；strict 规则也会拦住合并）：`gh api -X PUT repos/<owner>/voltip/pulls/<n>/update-branch`（或网页上的 Update branch），再 `gh workflow run release.yml -f mode=orchestrate`，为新 head 重建候选。旧 head 上的绿色状态不适用于新 head。
  - `source-gate` 报 `CI Success on <sha> concluded failure`：先 `gh run view <main 上的 CI 运行> --json jobs` 看是哪个作业失败（常见是只在 `main` 上跑的 macOS 腿）。如果是 runner 自身的问题，先 `gh run rerun <main CI> --failed`，再 `gh run rerun <候选> --failed`（`source-gate` 会等新的 `CI Success`）；如果是代码问题，修复后经 PR 合入 `main`，再按下面两条重建候选。
  - 候选失败：看失败的腿，把修复推到 `main`。`feat:` / `fix:` 修复会改说明，release-please 重写 PR 并自动派发；`ci:` 之类不进说明的修复会让 head 落后，按上一条 Update branch 后再 `mode=orchestrate`。
  - 合并后晋升失败、候选已过期（14 天）或已丢失：草稿保留。先对标签补建候选，再晋升：

    ```bash
    sha=$(gh api repos/<owner>/voltip/git/ref/tags/v<版本> --jq .object.sha)
    tree=$(gh api repos/<owner>/voltip/git/commits/$sha --jq .tree.sha)
    gh workflow run release-candidate.yml -f mode=backfill -f release_tag=v<版本> \
      -f expected_head_sha=$sha -f expected_tree_sha=$tree -f release_pr_number=<合并的发布 PR>
    # 候选成功后：
    gh workflow run release.yml -f mode=promote -f release_tag=v<版本> -f candidate_run_id=<运行号> \
      -f release_pr_number=<合并的发布 PR> -f candidate_head_sha=$sha
    ```

    backfill 构建的是标签提交本身，所以不做 delta 证明，也不写 `Release candidate`。
  - 退回同轮发布：revert 这组工作流提交，并删除 `release-candidate` ruleset。
- 更新器是可选的：设置了 `VOLTIP_UPDATE_PUBKEY` 才打开。应用的更新地址是本仓库的 `releases/latest/download/latest.json`，`latest.json` 里的下载地址固定到该次 Release 的资产。预发布不会被标成 latest，所以只有正式版才会推给已安装的用户。
- 更新镜像（`docs/dictation.md` §9）：仓库变量 `VOLTIP_UPDATE_MIRROR`（`gh variable set VOLTIP_UPDATE_MIRROR --repo sunerpy/voltip --body https://voltip.firlab.app/updates`）让发布构建先问文档站的 `/updates/`。镜像是 `sunerpy/firlab` 的 Pages Functions，从 GitHub 的最新 Release 生成，发版后不需要任何操作；新版本最多 5 分钟后出现在镜像上。核对：`curl -s https://voltip.firlab.app/updates/latest.json | jq .version` 应为刚发布的版本，`/updates/android.json` 的 `tag_name` 同理。镜像故障时应用自动回落到 GitHub；要停用镜像，删掉仓库变量后，之后的构建就只问 GitHub。
- 版本模型：release-please（`node` 策略）只改根 `package.json`、两份应用 `package.json` 和新功能介绍清单里带注释的那一行；两份 `tauri.conf.json` 写 `"version": "../../../package.json"` 指向根文件，安装包、更新器、`voltip --version` 与中继握手里的 `client_version` 读的都是它；Cargo 版本固定为 `0.0.0`，发版提交不改 `Cargo.toml` / `Cargo.lock`。候选 `prepare` 的 `check-config --package-json package.json` 校验这条链。1.0 之前 `feat` 和 `fix` 都只加补丁号（`0.0.1` → `0.0.2`，`bump-patch-for-minor-pre-major`），破坏性变更（`feat!` / `BREAKING CHANGE`）才加次版本号（`bump-minor-pre-major`）；要跳到别的版本，在提交的 footer 写 `Release-As: <版本>`。
- 新功能介绍的清单（`packages/shared/src/whats-new/manifests.ts`，`docs/dictation.md` §40）：
  - 待发布的清单是第一个，版本行带 `// x-release-please-version`；`release-please-config.json` 把这个文件登记为 `generic` 的 extra-file，release-please 开发布 PR 时把这一行改成要发布的版本，候选的 delta 证明把它当作只改版本号的文件（`RELEASE_DELTA_VERSION_ONLY_GLOBS`，`scripts/release/test_check_release_delta.py` 核对它与 release-please 的文件列表一致）。
  - 发布之后，下一个加条目的 PR 在最上面新开一个清单（版本写下一个补丁号即可，release-please 会改成实际的版本），把注释从刚发布的清单移到新清单。已发布的清单从此不再改动；打包只保留 5 个版本，加第 6 个时删掉最旧的清单和它在三份词典里的 `whatsNew.entries.<id>`。
  - PR 上的检查（`ci.yml` 的 `verify-web`「What's new against the base」，`.github/scripts/check-whats-new.mjs --base <PR 的 base>`）：已发布的清单与 base 不同、新条目写进了已发布的清单、已发布清单的条目换了版本号、比上一个发布更新的清单不止一个（或者它不在第一个、版本行没有注释、注释还留在别的行），以及两个清单的版本号相同，都会失败，错误信息说明怎样改。注释还留在已发布的清单上而这个 PR 没有加条目时，只给警告。
  - 发布 PR 和候选：发布 PR 的 `verify-web` 跑同一个脚本，候选 `prepare` 的「Check the what's-new lists against the version being built」跑 `--version <正在构建的版本>`。两者都要求比上一个发布更新的每个清单，版本号都等于正在构建的版本。补建清单出现之前的旧标签时，源码里没有清单文件，检查视为没有清单并通过。失败说明 release-please 没有改写那一行（注释丢了，或者没有登记），或者有人改写了已发布的清单：在 `main` 上修好清单，release-please 会重写发布 PR。
  - 应用内的内容是精选的新功能和修复，GitHub 发布说明照旧在合并发布 PR 前按 `AGENTS.md`「Commits and releases」手写，两者可以详略不同。
- 仓库设置：默认分支要有 ruleset（控制器和候选只在受保护的默认分支上运行）；打开「Allow GitHub Actions to create and approve pull requests」让 release-please 能开 PR。release-please 用 `GITHUB_TOKEN` 开的 PR 由 `github-actions[bot]` 提交，GitHub 把它的 CI 停在 `action_required`，要有写权限的人批准才会跑；它只跑 `verify-web`，合并看的是候选写的 `Release candidate`，批准与否不影响合并：

  ```bash
  gh run list -R <owner>/voltip --workflow CI --branch release-please--branches--main--components--voltip-workspace \
    --json databaseId,conclusion --jq '.[] | select(.conclusion == "action_required") | .databaseId' |
    xargs -r -I{} gh api -X POST repos/<owner>/voltip/actions/runs/{}/approve
  ```

  合并后 `main` 的 push 只跑 `verify-web`，Release 直接晋升候选，不再构建。
- 一行命令安装：`scripts/install.sh`（Linux 与 macOS，按芯片挑 dmg，Linux 上优先 apt 装 deb，否则 AppImage；`--server` 装 Linux x64 的 `voltip-server`，不需要 root，`--systemd-user [--enable]` 另写用户级 systemd 单元）和 `scripts/install.ps1`（Windows，静默按用户安装），都从同一个 release 下载安装包和 `SHA256SUMS`，校验不过就不装。正式版发布后跑一遍 `gh workflow run install-scripts.yml -f version=<版本>`：在 Linux（deb 与 AppImage）、两种 Mac 和 Windows PowerShell 5.1 上真的装一次，再确认装好的程序能回答 `--version`；`linux-server` 装 `voltip-server`，启动后检查 `/healthz`、401、`/v1/models` 和一段静音的请求，再用 SIGTERM 停止（从第一个带服务端的版本起）。
- macOS 签名（2026-09-29 起）：发布包用项目自己的自签名代码签名证书「Voltip Code Signing」（有效期 100 年，没有公证），这样 Mac 把每次更新都当作同一个应用，麦克风和辅助功能授权都会保留；钥匙串另有分区限制，见下面「钥匙串」。
  - 位置：证书与私钥的 `.p12` 和它的密码只在所有者的密码管理器与仓库 secrets（`MACOS_CERTIFICATE`、`MACOS_CERTIFICATE_PASSWORD`、`MACOS_SIGNING_IDENTITY`，见 `.github/README-secrets.md`）里；仓库只记公开的 SHA-1 与规范的 designated requirement（`.github/release-targets.json` 的 `macos_signing`）。
  - 构建：候选的两条 macOS 腿把证书导入本 job 的临时钥匙串并信任它用于代码签名（`.github/scripts/macos-signing-keychain.sh`；结束时只删除临时钥匙串，不撤销信任设置：撤销要在对话框里授权，runner 上没人应答会一直卡住，runner 随 job 销毁），Tauri 用 `APPLE_SIGNING_IDENTITY` 签名；`hardenedRuntime` 保持关闭（自签名证书没有 Team ID，打开后库校验会拒绝内嵌的 sherpa dylib）。`check-macos-bundle.sh --expect-requirement` 要求 app 的 designated requirement 与 `macos_signing` 一致、每个 Mach-O 由同一证书签名；ad-hoc 包直接失败。本地构建和普通 CI 仍是 ad-hoc。
  - 轮换：换证书会让每位用户再授权一次，只在私钥泄露时做。用 `openssl req -x509 -newkey rsa:2048 -sha256 -days 36525 -nodes -subj "/CN=Voltip Code Signing" -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=critical,codeSigning" -addext "basicConstraints=critical,CA:false"` 生成，`openssl pkcs12 -export -certpbe PBE-SHA1-3DES -keypbe PBE-SHA1-3DES -macalg sha1` 导出（macOS 的 `security import` 不认 OpenSSL 3 默认的 p12 算法），同一个 PR 里更新三个 secrets 与 `macos_signing`，发布说明写明这一版会再要求授权。
  - 丢失：没有备份就只能按轮换处理；已安装的用户在下一版会再被问一次。
  - 钥匙串（2026-09-30 用户从 0.0.12 更新到 0.0.14 仍各问一次）：
    - 原因：登录钥匙串给每个条目一个分区列表（`partition_id`）。自签名证书没有 Apple Team ID，按 securityd 的规则（`clientid.cpp` 的 `partitionIdForProcess`），每个构建的分区都是 `cdhash:<该构建>`。一个构建去读另一个构建创建的条目就会弹窗，即使访问控制信任的签名要求（`identifier … and certificate leaf = H…`）它满足；「始终允许」也只把按下它的那一个构建加进列表。用户的条目分区是 `cdhash:<0.0.12>, cdhash:<0.0.14>`。
    - 0.0.15 起，用证书签名的发布包把每个条目存进自己创建的条目，账户 `<用户名>.signed.<本构建 cdhash>`（`crates/voltip-identity/src/per_build.rs`）。
    - 应用内更新：0.0.15–0.0.16 的「安装后交接」无效——Tauri updater 返回前会删除旧 bundle，旧进程随后用 `SecCodeCopySelf` / `SecCodeCopyGuestWithAttributes` 校验双方时得到 `ENOENT`，静默退回普通重启。修复后，updater 已验签的 `.app.tar.gz` 先解到临时目录；旧版与 staged 新版的 bundle 都存在时，两边校验对方满足同一 designated requirement，旧版通过 socketpair 交出本进程已知的所有条目（含删除标记），staged 新版写入自己 cdhash 的条目并 readback，之后才 ACK；只有 ACK 成功才安装。安装失败保留旧版值，安装成功后的新版读取自己的条目并删掉旧副本。首个带修复的版本仍由 0.0.16 的旧更新代码安装，所以会最后询问一次；从两个都带修复的连续版本开始不弹窗。
    - **命令行升级与候选验收**（2026-12-27 同版本直接替换后再次询问 3 个条目）：保留正在运行的旧版。正式更新可在应用里操作，也可运行 `scripts/install.sh`。验收候选包时，确认 GitHub 构建、来源证明和文件摘要，下载对应架构的原名 `.app.tar.gz` 和 `.app.tar.gz.sig`，用已安装的 `Voltip.app/Contents/MacOS/voltip-desktop --install-candidate <包路径>`。只有该命令接受同版本。核对退出码、`installed`、新进程和包摘要。若旧版没有命令入口，先用应用内更新升至支持的版本。交接失败、请求超时或无法确认版本时，保留现场核对，禁止改用 DMG 覆盖、目录交换或修改钥匙串权限来完成升级。
    - 交接时还会静默读取当前构建账户下本应用尚未载入的条目。无法列举或静默读取时终止安装。命令行只接收安装结果，不读取或传输密钥。
    - 没有交接时（手动安装 dmg，或从不带交接的 0.0.14 及更早版本更新上来），新版读最新的一份旧条目，问一次，然后搬进自己的条目。
    - 降级到 0.0.15 之前的版本时，旧版找不到它的条目，会生成新的设备身份，需要重新配对。本地和 CI 的 ad-hoc 构建仍用 `<用户名>` 账户，不参与。
    - 验证：`security create-keychain` 建的钥匙串不做分区检查（`validatePartition` 在 `dbVersion() < version_partition` 时直接返回），所以 0.0.12 时的检查都通过了，却没发现问题。现在 CI 的 `macos` job 用 runner 的登录钥匙串：
      - `.github/scripts/check-keychain-across-updates.sh` 断言后一个构建读不到前一个构建的条目，但能列出和删除；
      - `.github/scripts/check-keychain-preinstall.sh` 用真实应用端到端验证安装前交接：不同 cdhash 的双方都做真实签名校验，staged 新版持久化后才 ACK，安装后的新版不弹窗、身份不变并删除旧条目；错误签名必须在安装前失败；持久化失败由 `persist_handoff` 回归测试证明不 ACK 并回滚本构建条目；
      - `.github/scripts/check-keychain-migration.sh` 在临时钥匙串里验证 ad-hoc 条目的搬移。

      真机在 `docs/acceptance/macos/manual-checklist.md` 第 15 项确认。
    - 查看真机上的状态（只读，不输出密钥）：`security dump-keychain -a ~/Library/Keychains/login.keychain-db`，只看 `"svce"<blob>="dev.voltip.desktop/` 的条目，关注 `acct` 和 `partition_id`。
  - 0.0.7 过渡时的另两项：辅助功能在系统设置里把 Voltip 关掉再打开，不行就 `tccutil reset Accessibility dev.voltip.desktop` 后重新授权；麦克风同样关掉再打开，没有再弹授权时 `tccutil reset Microphone dev.voltip.desktop`。发布说明要写这两项和钥匙串的变化。
- Android 签名（2026-10-01 起）：GitHub Release 里的 APK 与上传 Google Play 的 AAB 用同一把密钥签名（RSA 4096，有效期 100 年，别名 `voltip`，证书 `CN=Voltip, O=Voltip`）。Play 应用签名保存的也是这把密钥（用户 2026-09-30 选定），所以从 GitHub 安装的应用与从 Play 安装的应用可以互相覆盖升级。
  - 位置：PKCS12 密钥库和它的密码只在所有者的密码管理器与仓库 secrets（`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_PASSWORD`，见 `.github/README-secrets.md`）里；仓库只记证书的 SHA-256 和密钥别名（`.github/release-targets.json` 的 `android_signing`）。别名不是秘密，只是密钥在密钥库里的名字；0.0.18 的候选把它当作 secret，它的值就是项目名，于是 `prepare` 和 Android 腿日志里的每个 `voltip` 都被遮成了 `***`。`prepare` 要求三个 secrets 都存在。
  - 构建：0.0.50 起这条腿只有一个应用，即 React Native 版（用户 2026-10-09 决定，`docs/mobile-rn.md` §1.1）：候选的 `bundle-android` 腿先用源码里的 `scripts/build-android-rn.sh --unsigned` 构建未签名的 APK 和 AAB（cargo-ndk 由 `.github/scripts/install-cargo-ndk.sh` 按版本和 SHA-256 安装；React Native 的 Gradle 插件用 runner 自带的 JDK 17；`app.config.js` 让 Gradle 的 release 构建不签名）。这一步运行全部依赖的构建代码，所以不接触密钥。然后在单独一步把密钥库解码到本 job 的临时目录，用 `.github/scripts/sign-android-package.sh` 签名，步骤结束即删除：APK 先 `zipalign -P 16`，再用 apksigner 做 v2 与 v3 签名（minSdk 26 不需要 v1）；AAB 用 jarsigner 签名。Tauri 手机端（`apps/mobile`）不再构建 Android 包。
  - 检查（`.github/scripts/check-android-package.sh`）：两个包都由 `android_signing` 的证书签名，且只有一个签名者；APK 按 16 KB 页对齐，每个 `.so` 的 LOAD 段按 16 KB 对齐（Google Play 要求面向 Android 15 及以上的应用支持 16 KB 页）；包名 `dev.voltip.mobile`（0.0.49 及更早的 Tauri 版的包名，所以它们覆盖安装即升级），versionName 等于发布版本，versionCode 等于 主版本 × 1000000 + 次版本 × 1000 + 补丁号（与 Tauri 版相同的算法，所以每次发布都更大）；原生库 `libvoltip_rn.so`，安装时解压原生库；targetSdk 36；原生库里没有服务商密钥；带本版本的第三方许可声明（`assets/THIRD-PARTY-NOTICES.txt`）；2026-10-28 起还检查 AAB 的 `BUNDLE-METADATA/com.android.tools/r8.json` 中混淆、优化、缩减三项覆盖都不低于 25 %，AAB 带非空的 R8 map，清单里没有方向锁、`resizeableActivity="false"` 或 `min/maxAspectRatio`（`docs/mobile-rn.md` §5、§6）。本机用 build-tools 35.0.0 检查（37.0.0 的 apksigner 不打印证书，会误报多个签名者）。CI 的 `android` job 用当次生成的临时密钥走同一条签名与检查路径。
  - R8 mapping（2026-10-28 起）：`build-android-rn.sh` 把 R8 的 `mapping.txt` 放在包旁边，候选的 `bundle-android` 腿把它与 APK、AAB 一起封存（`updater-json.py collect --bundles apk,aab,mapping`，`release-targets.json` 的 Android `bundles`），`release.yml` 以 `Voltip_<版本>_android_arm64-mapping.txt` 随 Release 发布。还原用户报告里的堆栈：`retrace Voltip_<版本>_android_arm64-mapping.txt stacktrace.txt`（Android SDK 的 `cmdline-tools/latest/bin/retrace`）；只用与 APK 同一版本的 mapping。Google Play 读 AAB 里自带的那份，不需要另传。缺了 mapping 的腿不能封存（`scripts/release/test_candidate.py`）。
  - 启动（2026-10-01 起）：0.0.18 与 0.0.19 通过了全部包检查，在用户的小米 HyperOS 3 上却打开即闪退，因为从没有人启动过发布的 APK。现在候选的 `device-android` 在封存之前把 Android 腿签好的 APK 装进 Android 15 模拟器（x86_64，经 ARM 翻译运行 arm64 代码）启动：首屏的「按住说话」出现，20 秒内不退出，应用自己的日志里没有致命错误（`.github/scripts/android-device-smoke.sh`；CI 的 `android-device` 对 PR 的构建做同样的事）。它失败时候选不封存；日志、崩溃缓冲区、退出原因、界面树和截图在 `android-device-candidate` 工件里，先看 `crash.txt` 和 `logcat.txt` 里的 `panicked` / `FATAL EXCEPTION`。同一个脚本经 adb 也能对一部真机运行。模拟器没有真实的麦克风、相机和定制系统：改动了手机端的版本发布后，按 `docs/acceptance/android/manual-checklist.md` 在真机上至少走第 1–5 项。
  - React Native 版的来历：2026-10-08 至 0.0.49，它作为第二个应用 `Voltip-RN_<版本>_android_arm64.apk`（包名 `dev.voltip.mobile.rn`，只有 APK）在同一条腿上随 Tauri 的包发布；0.0.50 起它取代 Tauri 版，用上面的包名和文件名，签名、检查、模拟器冒烟的脚本都去掉了 `--app mobile-rn`。
  - 丢失：GitHub 上的 APK 再也无法用同一签名发布，已安装的用户只能卸载后重装（配对随之丢失）；Play 上的应用可以在 Play Console 申请重置上传密钥，Play 继续用它保存的密钥签名。所以密钥库必须另存一份。
  - 泄露：轮换要用 APK 签名方案 v3 的密钥轮换（`apksigner rotate`）和 Play Console 的应用签名密钥升级，届时单独设计；Android 8.x 不支持 v3 轮换，这些设备只能重装。
- 还没进工作流的：上传 Google Play；macOS 包没有公证（见 `docs/roadmap.md`）。
- Google Play 数据安全表单（上架时填写）：2026-10-02 起，电脑把历史记录与设置同步到已配对的手机，手机把单独识别的记录副本上传到电脑（`docs/dictation.md` §20.8）。这些内容只在用户自己的设备之间传输，经端到端加密，中继只转发密文、无法读取，保存在应用私有存储中；项目不接收也无法读取。填表时按 Play 当时的规则判断是否属于「收集」或「分享」，并写明加密传输、用户可在电脑上按手机关闭、可以删除。手机单独识别时发往内置服务的录音与文字照旧申报（§20.7）。内置服务的请求带一个随机的设备号（`usage-id`，`docs/dictation.md` §27），只用于按设备计每天的用量，按「设备或其他 ID」申报为应用功能所需、不用于广告。反馈默认附带运行日志（`docs/feedback.md`「运行日志」），用户发送前可以查看和取消，按「应用信息和性能」中的诊断信息申报为可选收集。
- Google Play 的前台服务声明（2026-10-28 起需要）：悬浮球用麦克风类型的前台服务（`docs/dictation.md` §20.12）。面向 Android 14 及以上的应用要在 Play 管理中心的「应用内容 › 前台服务权限」里说明用途（用户在其他应用中通过悬浮球说话，录音在用户按住或点击时进行，通知栏可随时关闭），并附一段演示视频（开启悬浮球、在另一个应用里按住说话、粘贴结果、从通知关闭）；`SYSTEM_ALERT_WINDOW` 是用户在系统设置里授予的特殊权限。由用户在提交新版本前完成。
- Google Play 的无障碍 API 声明（带手势粘贴的版本起需要，`docs/dictation.md` §20.12）：上传含 `BubblePasteService` 的 AAB 之前，在「应用内容 › 无障碍 API」声明：不是无障碍工具（`isAccessibilityTool="false"`）；用途是应用功能「把用户口述的文字粘贴到用户选中的输入框」；不收集、不分享数据；附演示视频（打开应用 → 设置 › 连接 › 悬浮球 → 打开「滑动松手自动粘贴」→ 说明对话框与同意 → 系统无障碍设置中启用「Voltip 手势粘贴」→ 在另一个应用的输入框里按住悬浮球说话、内滑松开 → 文字粘贴进去）。应用内的说明对话框就是 Play 要求的显著披露，改它的文字要与代码一致。数据安全表不需要改：服务只在内存中短暂保存目标，不上传。由用户录屏和提交。

## 文档站

`voltip.firlab.app` 的页面写在 `docs/site/`（英文；中文在 `zh/`），站点本身（VitePress 配置、主题、部署）在 `sunerpy/firlab` 的 `voltip/`。写作规则、本地预览和截图流程见 `docs/site/README.md`。

- PR 改到 `docs/site/**` 或上站的 8 份设计文档时，`docs-site.yml` 签出公开的 firlab `main`，同步后构建一次，只做检查，不用 secret。
- 合并到 `main` 后，`publish-site.yml` 用 `FIRLAB_DOCS_TOKEN` 签出 firlab，运行 `voltip/scripts/sync-voltip-docs.sh`，把 `voltip/src` 的变化提交为 `docs(voltip): sync from voltip@<sha>` 并推送；firlab 的 `deploy-voltip.yml` 接着构建并部署到 Cloudflare Pages（项目 `voltip-docs`）。页脚写着内容来自哪个提交。
- `publish-site` 签出 firlab 失败（401 / 403）：token 过期或权限不对，按 `.github/README-secrets.md` 重建。同步脚本报错时，信息会指出哪一页哪一行（缺另一种语言的页面、未注册的组件、禁用词），在本仓库修正。同步成功但站点没变：看 firlab 的 `deploy-voltip` 运行记录。

## 中继连接与重连

- 0.1.0 起手机和电脑只经中继连接，App 不再监听局域网端口，首次运行也不再触发防火墙询问（`docs/pairing.md`「只走中继」）。
- 断线后的恢复见 `docs/pairing.md`「重连」与「中继侧的连接检测」。`RUST_LOG=voltip=debug` 时可看到 `reconnecting`、`checking the relay link now`（网络变化、回到前台、睡眠唤醒、连接自检触发的立即检查）、`the relay refused an attach; asking again`（频道被旧连接占着，稍后重试）。
- 中继服务器 25 秒收不到某条连接的消息就关闭它，日志 `connection silent; closing it`；它和客户端的心跳一起决定无声断线后多久恢复。

## 无头冒烟（Linux）

`make smoke-desktop`：以 debug 构建的真实 Tauri 桌面程序（`--features custom-protocol`，加载打包好的前端）在 Xvfb 里启动，等窗口出现后用 scrot 截 WebView，再点进「手机麦克风」页截一次。需要 `Xvfb xdotool scrot x11-utils python3-pil`。`VOLTIP_DEV_SECRET_STORE=memory` 让 **debug** 构建使用内存密钥存储（没有 Secret Service 的容器 / CI）；release 构建忽略这个变量，始终用平台安全存储，不会降级。

## Android 构建（本机）

```bash
export ANDROID_HOME=<sdk> NDK_HOME=<sdk>/ndk/<27+> JAVA_HOME=<jdk17+>
rustup target add aarch64-linux-android
cargo install cargo-ndk  # CI：.github/scripts/install-cargo-ndk.sh
make android-apk        # scripts/build-android-rn.sh：调试密钥签名的 APK 与 AAB，build-info.txt 写入 dist/android-rn/
make android-clippy     # 对 aarch64-linux-android 跑 clippy：手机壳链接的每个工作区 crate，含只在 Android 上编译的代码
```

发布用的包与 CI 的 `android` job 走同一条路（CI 上的工具链由 `.github/scripts/android-toolchain.sh` 固定：JDK 21、platform 37（compileSdk；2026-11-07 起，Expo SDK 58 的模块要求）、build-tools 35.0.0、NDK 30.0.16248370（r30，当前的 LTS）；React Native 的 Gradle 插件另需 JDK 17 工具链）：

```bash
JAVA_TOOLCHAINS=<jdk17> scripts/build-android-rn.sh --unsigned   # dist/android-rn/Voltip_<版本>_android_arm64-unsigned.apk 与 .aab
# 四个 ANDROID_* 环境变量指向密钥库与它的密码（.github/README-secrets.md），不要写进命令历史
.github/scripts/sign-android-package.sh dist/android-rn/Voltip_<版本>_android_arm64-unsigned.apk \
  dist/android-rn/Voltip_<版本>_android_arm64-unsigned.aab dist/android <版本>
.github/scripts/check-android-package.sh dist/android/apk/Voltip_<版本>_android_arm64.apk \
  dist/android/aab/Voltip_<版本>_android_arm64.aab <证书 SHA-256> <版本>
```

Android 工程由 `expo prebuild` 每次生成，不提交（`docs/mobile-rn.md` §6）。Tauri 手机端的 Gradle 工程 `apps/mobile/src-tauri/gen/android` 仍在仓库里，`scripts/build-android-debug.sh` 还能构建它的调试包，但它不再进 CI 和发布。

## Windows 交叉构建（Linux 主机）

`make windows-x64`：`cargo tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis --features gpu-vulkan`，需要 `cargo-xwin`、`lld-link`、`llvm-rc`、`llvm-readobj`、`llvm-dlltool`、`clang`、`makensis`、`zip`。Vulkan 的构建输入由 `scripts/lib/vulkan-sdk.sh` 下载并校验（Linux 版 SDK 提供头文件和 glslc，Windows 运行时组件提供 `vulkan-1.dll`，导入库从它的导出表生成）。产物：NSIS 安装器与便携 zip（`voltip-desktop.exe` 连同它从自身目录加载的 sherpa-onnx DLL 和 `vulkan-1.dll`；需系统已有 WebView2 运行时，Win10/11 自带），均未做 Authenticode 签名（SmartScreen 会提示「更多信息 → 仍要运行」；代码签名见 `docs/roadmap.md`）。`release.yml` 在 Linux runner 上用同一脚本交叉构建，只给自动更新的 NSIS 包加 Tauri updater 签名（`.sig`），不出 MSI。release 构建没有注入 `VOLTIP_RELAY_URL` 时中继显示「未配置」，局域网直连照常可用。

## 第三方许可声明

`scripts/release/third-party-notices.py` 生成 `THIRD-PARTY-NOTICES.txt`：cargo-about（`about.toml`，许可证允许列表与 `deny.toml` 相同，只算会进二进制的依赖）列出桌面壳链接的每个 crate，`pnpm licenses list --prod` 列出前端依赖并带上各包自己的许可证文件（三款 OFL 字体在内），原生库的文本在 `scripts/release/licenses/`（ONNX Runtime 1.28.2 的 LICENSE 与 ThirdPartyNotices、Khronos Vulkan loader），transcribe.cpp 和它附带的组件（ggml、miniz、Silero VAD，按其 `THIRD-PARTY-LICENSES.md` 表格逐项）取自 transcribe-cpp-sys 的源码；升级 transcribe-cpp 后表格里出现新组件时脚本失败，在 `TRANSCRIBE_VENDORED` 里补上它的许可证路径。两个打包脚本和 release 工作流都会生成它：Windows 装进安装目录和便携 zip，Linux 放在 `/usr/share/doc/voltip/`。升级 sherpa-onnx（随之 ONNX Runtime）或 Vulkan 运行时后，要同步更新 `scripts/release/licenses/` 里对应的文本。

## Windows 真机（SSH）

交叉构建只证明能链接；原生 MSVC 构建、Windows 上的单元测试和真实 CPU 上的识别要在 Windows 机器上跑。`scripts/windows-remote.sh` 通过 OpenSSH 把当前提交送过去并在那边执行，推到 CI 之前先用它验证：

```bash
scripts/windows-remote.sh sync            # HEAD 打成 git bundle，scp 过去，在 <dir>\repo 里 detached checkout
scripts/windows-remote.sh gate test       # 原生 cargo test --workspace --all-targets（MSVC），日志拷回 target/windows-remote/
scripts/windows-remote.sh gate clippy     # 原生 cargo clippy --workspace --all-targets -D warnings
scripts/windows-remote.sh gate real       # 真实模型用例（整段 + 流式 + 热词 + VAD）在该机 CPU 上跑；VOLTIP_LOCAL_* 同本机，文件会拷过去
scripts/windows-remote.sh gate real '<过滤>'  # 只跑名字含过滤词的用例（可写多个，空格分开），只拷已设置的 VOLTIP_LOCAL_* 与 VOLTIP_IMPORT_CLIP；导入用例用该机 PATH 上的 ffmpeg
scripts/windows-remote.sh gate echo       # 混合录音的回声消除（release）：合成房间的指标与每帧耗时（docs/dictation.md §22.6）
make windows-x64 && scripts/windows-remote.sh smoke   # 便携包的无头运行：列出计算设备、下载模型、识别公开样音（smoke-native-cli.ps1）
make windows-remote                       # 以上四步依次执行
```

- 连接：`VOLTIP_WINDOWS_SSH`（ssh 参数，最后一项是主机，必填），工作目录 `VOLTIP_WINDOWS_DIR`（默认 `C:\voltip-ci`）；两者取环境变量，否则取 git 忽略的 `.env.build`。对端需要 OpenSSH Server、管理员账号、Git、Rust（MSVC 工具链）、Visual Studio 2022 Build Tools（C++ 工作负载，含 CMake）和 PowerShell 7。
- 远端 shell 会提前展开 `$`，输出又是控制台代码页（中文系统是 GBK），所以脚本一律用 `-EncodedCommand`（UTF-16LE base64）发送，并把输出切到 UTF-8。
- `gate` 和 `smoke` 都注册成计划任务运行，SSH 断开不影响；脚本每 20 秒查一次日志末尾的 `EXIT=` 行，默认最多等 90 分钟（`VOLTIP_WINDOWS_TIMEOUT`）。`gate` 在已登录用户的会话里跑（用该用户的工具链，没人登录时任务不会启动，脚本会直接报错）；`smoke` 以 SYSTEM 身份跑：应用经 Known Folder API 取数据目录，SYSTEM 的数据目录在系统配置文件下，不会动到真实用户的 Voltip 模型库和设置。
- 只跑命令行入口，不启动 GUI：对端若装着正在运行的 Voltip，同标识符（`dev.voltip.desktop`）的单实例插件会把第二个实例的参数转发给它。
- 原生构建踩过的三个坑（2026-09-26，Windows Server 2025 中文版）已修复并有回归测试（`apps/desktop/src-tauri/tests/bundle.rs` 的 `regression_*`）：sherpa-onnx 运行库的构建脚本顺序、手机壳缺 `icons/icon.ico`、MSVC 在代码页 936 下需要 `/utf-8`。

## 排障

- 桌面端日志：`RUST_LOG=voltip=debug`；日志绝不打印私钥、token、明文（`SecretKey`/`PairCode` 的 `Debug` 已脱敏）。
- 「身份已变化」横幅：对端换了设备身份（重装或攻击）。先在两端解除配对（电脑「解除配对」，手机「忘记」），再重新配对并核对 Safety Code。
- 配对总是过期：核对两端时钟（票据 `expires_at` 用 Unix 秒）。
- CI / Release 的 Windows 包报 ``resource path `resources/windows/onnxruntime_providers_shared.dll` doesn't exist``、Linux 包缺 `libsherpa-onnx-c-api.so`：rust-cache 恢复 `target/` 时保留了 sherpa-onnx-sys 的指纹，却删掉了它的构建脚本下载的运行时（`target/sherpa-onnx-prebuilt/`）和拷到二进制旁边的副本，cargo 认为构建脚本不用再跑。每个 rust-cache 步骤后的 `.github/scripts/forget-sherpa-onnx-build.sh` 删掉它的指纹与下载目录，让它重新下载（约 10 MB）。
- 已配对设备一直显示离线：先在两端看中继状态（「手机」页 / 设置），未连上时检查网络或中继地址；都已连上却不在线时点「连接自检」，它会让中继连接立即检查一次；日志里反复出现 `the relay refused an attach` 说明中继还留着旧连接，最多约半分钟后会放开。
