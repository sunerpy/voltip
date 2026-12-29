---
description: voltip-desktop 的命令行选项，用于控制正在运行的应用，以及在不打开窗口的情况下识别音频或视频文件、导出字幕；以及用于没有桌面的电脑的本机服务 voltip-server 的选项。
---

# 命令行

Voltip 的程序 `voltip-desktop`（Windows 上为 `voltip-desktop.exe`）接受的选项有两种用途：控制已经在运行的 Voltip，以及在不打开窗口的情况下识别音频或视频文件。

## 控制正在运行的应用

这些选项会转交给已经在运行的 Voltip。没有运行中的 Voltip 时，`--quit`、`--copy-last` 和 `--learn-selection` 直接退出，其他选项会正常启动程序。

| 选项 | 作用 |
| --- | --- |
| `--toggle` | 开始听写，或结束听写并写入文字 |
| `--translate-toggle` | 开始或结束一次[翻译](/zh/dictation/shortcuts#三种说话方式) |
| `--translate-selection` | [翻译选中文字](/zh/dictation/shortcuts#翻译选中文字)并显示译文；译文还显示时再运行一次，替换原文 |
| `--ask-toggle` | 开始使用 [AI 助手](/zh/dictation/voice-edit)提问或修改选中的文字，或结束录音 |
| `--edit-toggle` | 开始或结束一次[语音编辑](/zh/dictation/voice-edit#单独的语音编辑快捷键)，只修改选中的文字 |
| `--cancel` | 取消当前的录音或结果 |
| `--start-hidden` | 本次启动不显示主窗口。再次打开 Voltip 可恢复窗口。要随系统登录启动，见[启动与关闭](/zh/guide/updates#启动与关闭) |
| `--quit` | 退出正在运行的 Voltip，与托盘菜单中的「退出 Voltip」相同 |
| `--copy-last` | 把最近一次结果放到剪贴板，与托盘菜单中的「复制上一条结果」相同 |
| `--learn-selection` | 从当前应用中选中的文字学习，见[从选中文字学习](/zh/recognition/dictionary#从选中文字学习) |
| `--home-toggle` | 开始一条[智能家居指令](/zh/dictation/smart-home)，或结束录音并把指令交给 Home Assistant <StatusTag status="building" /> |

在 Linux 的 Wayland 会话中，请为 `--toggle`、`--translate-toggle`、`--translate-selection`、`--ask-toggle`、`--edit-toggle`、`--cancel`、`--copy-last`、`--learn-selection` 和 `--home-toggle` 绑定系统快捷键，见[快捷键与录音方式](/zh/dictation/shortcuts#linux-与-wayland)。

## 在 Mac 上安装签名更新包 <StatusTag status="building" />

先打开已安装的 Voltip，结束录音和文件导入。下载与你的 Mac 匹配的更新包和同名的 `.sig` 文件，放在同一目录。Apple 芯片选 `_aarch64.app.tar.gz`，Intel 芯片选 `_x64.app.tar.gz`。保留原文件名。

从已安装的应用运行以下命令，把路径换成实际下载的文件。

```bash
/Applications/Voltip.app/Contents/MacOS/voltip-desktop --install-update "$HOME/Downloads/Voltip_<版本>_aarch64.app.tar.gz"
```

- `--install-update` 只接受更高版本。
- 测试同版本的另一个签名候选包时，把选项改为 `--install-candidate`。两个选项都拒绝降级。

Voltip 使用应用内更新的签名校验和钥匙串交接流程。命令等到应用确认安装后输出 `installed`，随后 Voltip 重新启动。若命令未能确认结果，先检查应用状态。若当前版本的 `--help` 未列出这两个选项，请先通过应用内的「检查更新」升级。直接覆盖应用可能再次触发钥匙串授权。

## 不打开窗口

这些选项输出结果后即退出。它们不会打开窗口、托盘图标、快捷键或麦克风，适合在脚本和服务器上使用。

| 选项 | 输出 |
| --- | --- |
| `--list-devices` | 输入设备，每行一个：标识、制表符、名称；默认设备排在最前 |
| `--list-models` | 本地模型及各自是否已安装 |
| `--list-compute` | 处理器线程数，以及这个版本可以使用的每块显卡 |
| `--download-model <id>` | 下载模型，可接着上次中断的位置继续，并校验哈希值。进度输出到标准错误。`medasr` 需要先在应用里同意它的使用条款才能下载（「语音模型 › 本机」，见[医学口述](/zh/recognition/local#医学口述)） |
| `--transcribe-file <文件>` | 用本地模型识别音频或视频文件并输出文字 |

`--transcribe-file` 还接受以下选项：

| 选项 | 作用 |
| --- | --- |
| `--model <id>` | 使用的模型。默认为应用中选用的模型，否则为 Qwen3-ASR 0.6B |
| `--json` | 输出 `{ "text", "model", "latency_ms", "backend" }`，而不只是文字 |
| `--srt <文件.srt>` | 同时把字幕（SRT）写入这个文件 |
| `--device auto\|cpu\|gpu` | 模型的运行设备。默认使用应用中的设置 |
| `--gpu <名称>` | 使用哪块显卡，名称见 `--list-compute` 的输出 |
| `--threads <n>` | 使用的处理器线程数 |

支持的格式与[导入音频或视频](/zh/dictation/history#导入音频或视频)相同：WAV、MP3、AAC、M4A、FLAC、Ogg（Vorbis、Opus）、MP4、MOV、MKV 和 WebM，视频文件识别其中的音轨。WAV 文件整段识别，最好是 16 kHz 单声道，其他采样率会自动转换。其他格式的文件，以及加了 `--srt` 的 WAV 文件，按停顿分成 3 到 15 秒的段依次识别，文字按顺序拼接；字幕中每段的时间与文件对应，较长的段分成几行。模型标识为 `qwen3-asr-0.6b`、`qwen3-asr-1.7b`、`sense-voice-small`、`paraformer-zh` 和 `medasr`（[医学口述](/zh/recognition/local#医学口述)，只识别英文）。

## 退出码

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 模型未安装、文件无法解码、识别失败，或字幕无法写入；原因输出到标准错误 |
| 2 | 无法读取输入文件 |

## 示例

```bash
voltip-desktop --download-model sense-voice-small
voltip-desktop --transcribe-file meeting-note.wav --model sense-voice-small --json
voltip-desktop --transcribe-file talk.mp4 --srt talk.srt
```

在 Windows 上，程序按桌面应用构建，因此 PowerShell 不会直接显示它的输出。请把输出重定向到文件：`voltip-desktop.exe --transcribe-file a.wav --json > out.json`。

## voltip-server

`voltip-server` 在没有桌面的电脑上运行[本机服务](/zh/recognition/service)。它适用于 Linux x64，用 `install.sh --server` 安装。不带选项时，它在 `127.0.0.1:47840` 上监听，直到按下 Ctrl+C 或收到 `SIGTERM`。

| 选项 | 作用 |
| --- | --- |
| `--listen <地址:端口>` | 监听的地址。默认为 `127.0.0.1:47840`。其他电脑可以访问的地址还需要加上 `--allow-remote` |
| `--allow-remote` | 允许使用这类地址。连接不加密 |
| `--token-file <路径>` | 访问令牌的文件，第一次运行时生成。默认为 `~/.local/share/voltip/serve/token` |
| `--scene <场景>` | 每个 `voltip` 请求使用的场景：内置场景（`coding`、`office`、`chat`、`legal`、`medical`、`finance`、`academic`）或场景的名称 |
| `--app <应用标识>` | 代替 `--scene`：使用列出了这个应用的场景，如同它是前台应用 |
| `--preset <预设>` | AI 润色使用的预设：内置预设（`proofread`、`prompt`、`notes`、`formal`，也可以用 `chat`、`translate`、`punctuation`；`intent` 等同于 `notes`）或预设的名称 |
| `--refine on\|off` | 每个 `voltip` 请求是否进行 AI 润色。默认使用设置或场景中的选择 |
| `--language <代码>` | 每个请求使用的识别语言（`zh`、`en` 等；`auto` 表示由模型判断） |
| `--script simplified\|traditional\|as_is` | 中文字形 |
| `--asr <服务商>`、`--llm <服务商>` | 改用其他识别或 AI 润色服务商，例如 `groq` 或 `aliyun`。`local` 只能用于识别；`builtin` 可以用于润色到 [2027 年 1 月 15 日](/zh/recognition/cloud#内置-ai-润色将于-2027-年-1-月-15-日关闭) |
| `--local-model <id>`、`--device`、`--gpu`、`--threads` | 用本地模型识别，含义与 `--transcribe-file` 相同，但不能用 `medasr`：它的使用条款不允许把它提供给其他程序 |
| `--max-minutes <1–120>` | 每个请求的音频最长时长（分钟）。默认为 120 |
| `--concurrency <1–8>` | 同时处理的请求数。默认为 2 |
| `--no-preload` | 启动时不加载本地模型，第一个请求会等待模型加载 |

以下选项输出结果后即退出：

| 选项 | 输出 |
| --- | --- |
| `--check` | 使用的服务、网络代理、默认处理方式、各项上限和提示 |
| `--print-token` | 访问令牌，第一次运行时生成 |
| `--list-models`、`--download-model <id>`、`--list-compute` | 与 `voltip-desktop` 相同，但不包括 MedASR：它的使用条款不允许把它提供给其他程序 |

| 退出码 | 含义 |
| --- | --- |
| 0 | 服务正常停止，或 `--check` 判定可以识别 |
| 1 | 服务无法启动，或无法识别 |
| 2 | 选项不能同时使用，或选项未知 |

没有系统钥匙串时，服务商的密钥可以用环境变量提供，环境变量优先于钥匙串：`VOLTIP_KEY_OPENAI`、`VOLTIP_KEY_GROQ`、`VOLTIP_KEY_SILICONFLOW`、`VOLTIP_KEY_ALIYUN`、`VOLTIP_KEY_DEEPSEEK`、`VOLTIP_KEY_CUSTOM_ASR`、`VOLTIP_KEY_CUSTOM_LLM`。见[本机服务](/zh/recognition/service#在没有桌面的服务器上运行)。

`voltip-server` 按应用中的[网络代理](/zh/recognition/cloud#网络代理)设置连接，设置变化时随之应用；代理的密码在启动时从钥匙串读取一次。跟随系统时，它读取环境变量 `HTTPS_PROXY`、`HTTP_PROXY`、`ALL_PROXY` 和 `NO_PROXY`；在没有钥匙串的服务器上，用户名和密码也可以写在其中：`HTTPS_PROXY=http://<用户名>:<密码>@<主机>:<端口>`。`--download-model` 使用同一个代理。
