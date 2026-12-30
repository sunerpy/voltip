<div align="center">

<img src="../../apps/desktop/src-tauri/icons/128x128.png" alt="Voltip" width="96" />

# Voltip

### 按一下说话，再按一下，文字写入光标处。

[![CI](https://github.com/sunerpy/voltip/actions/workflows/ci.yml/badge.svg)](https://github.com/sunerpy/voltip/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/sunerpy/voltip)](https://github.com/sunerpy/voltip/releases)
[![codecov](https://codecov.io/gh/sunerpy/voltip/branch/main/graph/badge.svg)](https://codecov.io/gh/sunerpy/voltip)
[![License](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](../../LICENSE)

[网站](https://voltip.firlab.app/zh/) · [在线体验](https://voltip.firlab.app/zh/guide/try) · [视频](#视频) · [功能](#功能) · [安装](#安装) · [快速开始](#快速开始) · [隐私](#隐私) · [从源码构建](#从源码构建) · [文档](#文档) · [交流与反馈](#交流与反馈)

[English](../../README.md) · [**简体中文**](./README.zh-CN.md)

</div>

---

Voltip 是 Windows、Linux、macOS 和 Android 上的语音输入工具。在电脑上，按一下开始录音，再按一下结束，由云端或本机模型识别，可选用 LLM 润色，再粘贴到当前有焦点的应用里，也可以翻译说的话。AI 助手可以回答问题，或按你说的修改选中的文字。Android 应用可以单独使用，也可以当电脑的麦克风和键盘；iOS 版计划在后续发布。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../site/public/screens/home-zh-dark.webp">
  <img src="../site/public/screens/home-zh-light.webp" alt="Voltip 首页显示听写键为右 Alt，按一下开始说话，再按一下结束。下方列出当前麦克风和词典、最近记录、本机统计和正在使用的服务。">
</picture>

## 视频

说到一半把「两个」改成「三个」，Voltip 会去掉口头语，把「三个」写进消息。这段 80 秒的 Voltip 0.4.0 介绍片还演示了选中文字提问、语音改写、翻译、向 Claude Code 和 Codex 口述需求，以及十种主题。[观看英文版](../../README.md#video)

内置的 Qwen3-ASR-1.7B 负责识别。片中另配了 Amazon Bedrock 的 GPT-OSS 120B 用于润色、问答、改写和翻译，可能产生费用。部分场景使用自定义提示词。编程片段重录了 Voltip 悬浮窗，两个终端的执行画面沿用此前的实录。快捷键仅作示意，部分等待已缩短。

https://github.com/user-attachments/assets/9f996ca8-e93f-4a13-ab7c-1b5980cf8e23

## 功能

- 任意应用中只用一个键：新安装默认是右 Alt，Mac 上是右 Option（`Ctrl+Alt+Space` 同样可用）。按一下开始，再按一下结束，也可以改为按住说话；按键可以换成其他单键、鼠标侧键或组合键。录音时屏幕上的悬浮胶囊显示输入强度、实时文字和结果。详见[快捷键与录音方式](https://voltip.firlab.app/zh/dictation/shortcuts)。
- 翻译与 AI 助手：按住听写按键再按右 Shift，说的话译成另一种语言，只写入译文；再按 `/`（听写按键是右 Ctrl 时按空格）则使用 AI 助手，回答显示在悬浮窗中（Linux 上用 `Ctrl+Alt+Y` 和 `Ctrl+Alt+Q`）。先选中一段文字，对 AI 助手说「改得正式一点」，改写结果直接替换选区；也可以就这段文字提问。选中的文字不说话也能翻译：按住听写按键再按句号（Linux 上用 `Ctrl+Alt+U`），译文显示在悬浮窗中，再按一次替换原文。详见[三种说话方式](https://voltip.firlab.app/zh/dictation/shortcuts#三种说话方式)。
- 识别可以走云端服务商，也可以在本机跑。云端：OpenAI、Groq、xAI Grok、Mistral AI、硅基流动、阿里云百炼、火山引擎豆包语音、腾讯云、讯飞、百度智能云、阶跃星辰、智谱 GLM、小米 MiMo，或任意 OpenAI 兼容接口，其中阿里云百炼、豆包语音、腾讯云、讯飞、百度和阶跃星辰还能边说边识别。本机：Qwen3-ASR 0.6B / 1.7B 和 Google 用于英文医学口述的 MedASR（transcribe.cpp），SenseVoice、Paraformer（sherpa-onnx）。Qwen3-ASR 有 GPU 时在 GPU 上跑（Windows 和 Linux 用 Vulkan，在 NVIDIA 显卡上实测过；macOS 用 Metal），没有 GPU 时用 CPU。MedASR 要先同意 Google 的 HAI-DEF 使用条款才能下载，只用于你自己的听写。
- 边说边出字的实时预览（流式 Zipformer 模型）；输出方式可以是整段输出、流式定稿或逐句实时插入。
- 可选的 LLM 润色（2027 年 1 月 15 日之前可用内置服务，也可以用你自己的 AI 服务：OpenAI、Groq、Google AI Studio、xAI Grok、Mistral AI、硅基流动、阿里云百炼、DeepSeek、Kimi、智谱 GLM、火山方舟、腾讯混元、小米 MiMo、OpenRouter、本机的 Ollama，或任意 OpenAI 兼容接口）。支持字面和正则两种替换规则，中文可以统一为简体或繁体。
- 在电脑上可以勾选一本或多本[词典](https://voltip.firlab.app/zh/recognition/dictionary)，调整纠正顺序。采纳学习建议时，可以选择存入哪本词典。
- 设置[场景](https://voltip.firlab.app/zh/recognition/scenes)后，开始录音时会根据当前应用自动切换词典、润色风格、输出方式、语言和给 AI 的补充要求。
- 长录音：可以录麦克风、电脑播放的声音，或两者混合，单次最长 2 小时。录音时就分段识别，停止后很快出全文。在历史记录里可以用 AI 预设分段处理长文（例如用「要点整理」得到要点），也可以导出 SRT 字幕素材或纯文本。
- 手机当麦克风和键盘：Android 手机扫二维码或输入 6 位码完成配对。之后在手机上按住说话（音频经端到端加密、用 Opus 压缩传输），或输入文字、发送剪贴板，文字出现在电脑的光标处。电脑可以一直开着配对，等下一部手机。
- 手机单独使用：没有电脑在线时，手机自己识别，用手机上选择的 AI 服务润色，并把文字复制到剪贴板。手机有自己的语音和 AI 服务商、预设、词典、规则、场景和历史记录，除本地模型外功能齐全。已配对电脑的历史记录和设置会同步到手机供查看，手机单独识别的记录会把副本上传到电脑。

## 安装

### 一行命令安装

Windows 10/11，在 PowerShell 里执行：

```powershell
irm https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.ps1 | iex
```

Linux（x86_64）和 macOS（Apple 芯片或 Intel 芯片），在终端里执行：

```bash
curl -fsSL https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.sh | sh
```

脚本会挑出适合这台电脑的安装包，连同 release 里的 `SHA256SUMS` 一起下载，校验不通过就什么都不装：

- Windows：静默运行按用户安装的安装器（不弹管理员授权），装完自动启动 Voltip。
- Linux：有 apt 的系统用 `apt` 装 `.deb`（会请你输入密码），否则把 AppImage 放到 `~/.local/bin`，并加进应用菜单。
- macOS：自动识别芯片（在 Rosetta 终端里也一样），下载对应的 dmg，把应用放进「应用程序」（没有写权限时放进 `~/Applications`）。这样装的应用打开时不会被 Gatekeeper 拦下。

选项写在管道后面的 `sh` 前：`curl -fsSL … | VOLTIP_VERSION=0.0.4 sh` 安装指定版本而不是最新版，`VOLTIP_PACKAGE=appimage` 在 Debian 系的系统上也用 AppImage，`VOLTIP_INSTALL_DIR` 改变 AppImage 或 Mac 应用的位置。PowerShell 里先执行 `$env:VOLTIP_VERSION = "0.0.4"`。上面的命令从 `main` 读取脚本；想用某个版本随附的那一份，把 `main` 换成它的标签，比如 `v0.0.4`。

### 安装包

每个 [release](https://github.com/sunerpy/voltip/releases) 都附带安装包、`SHA256SUMS` 和构建证明：

| 平台 | 安装包 | 说明 |
|---|---|---|
| Windows 10/11 x64 | `*_x64-setup.exe`（按用户安装）、`*_x64-portable.zip`（解压后运行 `voltip-desktop.exe`，旁边的 DLL 不能删） | 还没有代码签名，首次启动时 SmartScreen 会提示。 |
| Linux x64 | `.deb`、`.AppImage` | 在 Ubuntu 22.04 上构建，要求 glibc 2.34 及以上；`.deb` 依赖 `libwebkit2gtk-4.1-0`、`libvulkan1` 和 BLAS（`libblas3`，0.0.5 起），AppImage 需要 FUSE 2（`libfuse2`）。支持 X11 和 Wayland。 |
| Linux x64 服务器 | `voltip-server-*-linux-x64.tar.gz` | 用于没有桌面的服务器的本机语音服务（见下文）；`install.sh --server` 安装，不需要 root。 |
| macOS 11+（Apple 芯片） | .dmg | M1 及更新 |
| macOS 11+（Intel 芯片） | .dmg | Intel 芯片的 Mac |
| Android 8.0+（64 位 Arm） | `Voltip_*_android_arm64.apk` | 在手机上打开即可安装。`.aab` 是上架 Google Play 用的安装包。从 0.0.50 起，应用界面使用 Android 原生控件；可直接覆盖安装 0.0.49 及更早的版本，配对、设置和记录都会保留。 |

Mac 的安装包是 `*_aarch64.dmg`（Apple 芯片）和 `*_x64.dmg`（Intel 芯片），用项目自己的自签名证书签名，没有公证。在 Mac 上手动安装：打开 dmg，把 Voltip 拖到「应用程序」。应用没有公证，第一次打开会被拦下：macOS 15 起到「系统设置 → 隐私与安全性」里点「仍要打开」；macOS 11 到 14 在「应用程序」里按住 Control 点 Voltip，选「打开」。也可以在终端执行 `xattr -dr com.apple.quarantine /Applications/Voltip.app`。之后的更新在应用里完成，麦克风和辅助功能的授权会保留。0.0.15 和 0.0.16 在安装后交接钥匙串条目的做法没有生效，所以 0.0.16 安装第一个带安装前交接修复的版本时，会为每个钥匙串条目各询问一次；两个都带修复的版本之间在应用内更新时不再询问。听写无效时，在系统设置的「辅助功能」和「麦克风」里把 Voltip 关掉再打开。

release 里的安装包内置了默认的识别和润色服务，装好就能直接听写，不用先配置。随时可以换成别的服务商或本机模型。使用人数增多，内置 AI 润色共用的额度已不够用，[将于 2027 年 1 月 15 日关闭](https://voltip.firlab.app/zh/recognition/cloud#内置-ai-润色将于-2027-年-1-月-15-日关闭)；语音识别不受影响，继续免费提供，无需配置。

想自己核对下载的文件：拿它和 `SHA256SUMS` 里对应的那一行比对（`sha256sum`，Mac 上用 `shasum -a 256`），再确认它出自这个仓库的发布流程：

```bash
gh attestation verify Voltip_0.0.4_amd64.deb --repo sunerpy/voltip \
  --signer-workflow sunerpy/voltip/.github/workflows/release-candidate.yml
```

## 快速开始

1. 启动 Voltip。全新安装第一次启动时会打开设置向导，依次设置权限、按键、语音模型和可选的 AI 润色，最后试说一句；点「稍后设置」可以跳过，默认的识别服务直接就能用。以后可以在「设置 → 通用与外观 → 设置向导」再次打开。之后缺少的权限（麦克风，macOS 上还有辅助功能）会显示在首页，点一下就能去授权。
2. 把光标放进任意输入框，按一下右 Alt（Mac 上为右 Option）说话，再按一下结束。首页显示当前的按键；从之前的版本更新后，原有的快捷键保持不变，缺少的按键会补上一次，按住说话会改为按一下开始、再按一下结束，可以在「设置 → 说话」改回。
3. 纯 Wayland 会话里没有全局热键：在合成器里给 `voltip-desktop --toggle` 绑一个快捷键（翻译、AI 助手和翻译选中文字分别用 `--translate-toggle`、`--ask-toggle` 和 `--translate-selection`）。

<p align="center">
  <img src="./media/voltip-dictation-zh.webp" width="720" alt="说话人把「两个问题」改口成「三个问题」。Voltip 去掉「嗯」「那个」，把「测试还有三个问题」写入消息框。" />
</p>

从 2027 年 1 月 15 日起，AI 润色、翻译和 AI 助手需要你自己的 AI 服务，文字只发送给你选择的服务。推荐使用 Groq：用 GitHub 账号注册，申请一个免费的 API 密钥，填到侧栏「AI 与模型」的「润色与问答模型」页的 Groq 中，约 3 分钟完成，图文步骤见[免费使用 Groq 进行 AI 润色](https://voltip.firlab.app/zh/recognition/groq)。

想完全在本机识别，打开侧栏的「AI 与模型」，在「语音模型」页选「本机」，下载一个模型：推荐 Qwen3-ASR 0.6B（690 MB），最轻的是 SenseVoice-small（240 MB）。下载完之后，音频不再离开这台电脑。

程序还带一套无界面的命令行，适合脚本和服务器：

```bash
voltip-desktop --list-models                      # 模型库，以及哪些已经装好
voltip-desktop --download-model qwen3-asr-0.6b    # 可续传，校验 sha256
voltip-desktop --transcribe-file sample.wav --json
voltip-desktop --list-compute                     # CPU 线程数和这个构建能用的 GPU
```

这台电脑上的其他程序（例如 Paseo 的手机听写）可以通过 OpenAI 兼容的 `/v1/audio/transcriptions`
使用 Voltip 的识别、词典和预设：在应用的「设置 → 连接 → 本机服务」中开启，或在没有桌面的 Linux 服务器上运行
`voltip-server`（`curl -fsSL https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.sh | sh -s -- --server`）。
服务只监听本机，每个请求都要携带令牌，详见[本机服务](https://voltip.firlab.app/zh/recognition/service)。

## 隐私

音频只发给你选的识别服务；用本机模型时哪儿也不发。引擎页和首页都写着音频和文字各发到哪里。服务商密钥存在系统钥匙串里（Windows 凭据管理器、macOS 钥匙串、Linux 的 Secret Service），保存后界面不再显示。历史记录只存在本机，可以限制条数或者关掉。

手机和电脑用 Noise XX 握手配对，两边屏幕上核对同一个安全码。两台设备经中继连接，传输本身是端到端加密的，中继看不到音频和文字；网络中断后会自动重新连接。防护范围见 [docs/threat-model.md](../threat-model.md)。

## 从源码构建

需要 Rust（版本见 `rust-toolchain.toml`）、Node 22 和 pnpm 9、`cmake`；Linux 上还要 Tauri 的系统依赖（`libwebkit2gtk-4.1-dev`、`libgtk-3-dev`、`libasound2-dev` 等，完整列表在 `.github/workflows/ci.yml`）。

```bash
pnpm install --frozen-lockfile
make desktop-dev      # 带热重载运行桌面端
make verify           # CI 跑的全部检查：格式、lint、测试、覆盖率、许可证
make help             # 其余目标

# 打包。没有内置默认服务（见下文）时，脚本会停下，除非明确说明就是要这样：
VOLTIP_ALLOW_NO_BUILTIN_ENGINES=1 make linux-x64     # dist/linux-x64 下的 .deb、.rpm、.AppImage
VOLTIP_ALLOW_NO_BUILTIN_ENGINES=1 make windows-x64   # 在 Linux 上交叉构建 Windows 安装器和便携版 zip
```

两个打包脚本都会构建 Vulkan 后端：固定版本的 Vulkan SDK（Windows 还有 Khronos loader `vulkan-1.dll`）会下载到 `~/.cache/voltip-vulkan`，并校验 SHA-256。

自己构建的版本没有默认服务，在应用里选一个服务商或本机模型即可。想内置自己的默认值，把 `.env.build.example` 复制成 `.env.build` 并填好，构建脚本会读取它，每个值的含义见 `.github/README-secrets.md`。

每个安装包都带 `THIRD-PARTY-NOTICES.txt`，列出它包含的 Rust crate、前端依赖、字体和原生库（sherpa-onnx、ONNX Runtime、transcribe.cpp / ggml、Vulkan loader）的许可证全文。它由 `scripts/release/third-party-notices.py` 生成，打包脚本为此需要 `cargo-about`（`cargo install cargo-about --locked --features cli`）。

## 文档

使用指南见 [voltip.firlab.app](https://voltip.firlab.app/zh/)，提供中文和英文版本，页面写在 [docs/site](../site/README.md) 中。

设计文档：

- [docs/architecture.md](../architecture.md)：Rust 核心、两个 Tauri 壳，以及它们之间怎么通信。
- [docs/dictation.md](../dictation.md)：听写流水线、引擎、模型、热键与文字插入。
- [docs/pairing.md](../pairing.md)、[docs/protocol.md](../protocol.md)、[docs/threat-model.md](../threat-model.md)：配对与加密通道。
- [docs/frontend.md](../frontend.md)：界面与 IPC 契约。
- [docs/runbook.md](../runbook.md)：构建、打包、中继与发版。
- [docs/feedback.md](../feedback.md)：应用内反馈发出哪些内容，以及背后的接口。
- [docs/acceptance.md](../acceptance.md)：每个功能对应的实现和测试。

## 交流与反馈

- Telegram：[Voltip 交流群](https://t.me/+gUetkPz35KgwNDg1)
- 微信：Voltip 交流群和公众号「FirLab」。交流群的二维码有效期为 7 天，每周更换一次；如果微信提示二维码已过期，请关注公众号或加入 Telegram 群。

| Telegram 交流群 | 微信交流群 | 公众号「FirLab」 |
| :---: | :---: | :---: |
| <img src="../site/public/community/telegram-group.png" width="180" alt="Voltip Telegram 交流群的二维码" /> | <img src="../site/public/community/wechat-group.png" width="180" alt="Voltip 微信交流群的二维码" /> | <img src="../site/public/community/wechat-official-account.jpg" width="180" alt="微信公众号「FirLab」的二维码" /> |

报告问题或提出功能建议，请在 [GitHub Issues](https://github.com/sunerpy/voltip/issues) 中提交，或使用应用侧栏底部的「反馈」。

## 参与贡献

欢迎提 issue 和 pull request。代码结构和约定见 [AGENTS.md](../../AGENTS.md)，流程见 [CONTRIBUTING.md](../../CONTRIBUTING.md)；安全问题请按 [SECURITY.md](../../SECURITY.md) 私下报告。

## 许可证

[GNU Affero 通用公共许可证 3.0 或更高版本](../../LICENSE)（AGPL-3.0-or-later）。0.0.20 及之前的版本以
Apache License 2.0 发布，仍适用该许可证。
