---
description: Voltip 是什么，一次听写从快捷键到光标处的过程，以及它刻意不做的事。
---

# Voltip 是什么

Voltip 是 Windows、macOS、Linux 和 [Android](/zh/phone/) 上的语音输入工具。在电脑上，轻按一下听写键，看到悬浮窗后开始说话。录音结束后，文字会出现在当前应用的光标处。它也可以翻译你说的话。AI 助手可以回答你的问题，或按你说的修改选中的文字。

<div id="观看教程视频" aria-hidden="true"></div>

## 观看介绍片

<VideoFigure src="/media/voltip-film-zh.mp4" poster="/media/voltip-film-zh-poster.webp" width="1920" height="1080" title="Voltip 介绍片" caption="时长 1 分 20 秒，部分等待时间已缩短。英文版见英文页面。" />

| 时间 | 内容 |
| --- | --- |
| 0:05 | 日常听写，文字随说话出现 |
| 0:17 | AI 润色去掉口头禅，保留改口后的说法 |
| 0:28 | 选中文字并提问 |
| 0:35 | 选中文字，说出修改要求 |
| 0:42 | 说中文，写入英文 |
| 0:51 | 在 Codex 和 Claude Code 中说提示词 |
| 1:05 | 十种主题 |

片中使用内置的 Qwen3-ASR-1.7B 识别语音，另配了 Amazon Bedrock 的 GPT-OSS 120B 用于 AI 润色、翻译和 AI 助手，可能产生费用。部分场景使用自定义提示词。设置方法见[云端服务](/zh/recognition/cloud)。安装和第一次听写的步骤见[快速开始](/zh/guide/quick-start)。

## 一次听写的过程

1. **轻按并松开听写键。** 默认使用右 Alt，Mac 上为右 Option。用这两个键按默认方式听写时，松开按键才会打开麦克风。请等悬浮窗出现后再说话。
2. **说话。** 使用内置服务、实时识别模型或已下载的本地实时识别模型时，识别出的文字会随着说话显示在悬浮窗里，并写明来源。
3. **结束录音。** 再按一次按键，或松开按键，由你选择的[录音方式](/zh/dictation/shortcuts#录音方式)决定。录音交给本机下载好的模型或云端服务识别，随后按顺序使用已启用的词典，经过 AI 润色（已开启时）和替换规则。
4. **文字粘贴到光标处**，写入你正在使用的应用，同时在本机的历史记录中保存一份。

听写过程中任何时候按 Esc 都可以取消。

## 可以调整的地方

- **录音的开始与结束方式**：按一下开始再按一下结束、按住说话，或短按锁定长段录音；可以使用单个按键、组合键或鼠标键。见[快捷键与录音方式](/zh/dictation/shortcuts)。
- **说的话用来做什么**：写入文字、翻译，或交给 AI 助手。见[三种说话方式](/zh/dictation/shortcuts#三种说话方式)。
- **在哪里识别**：用本地模型在这台电脑上识别，或使用内置服务、你选择的云端服务商。见[本地识别](/zh/recognition/local)和[云端服务](/zh/recognition/cloud)。
- **文字如何整理**：AI 润色、一本或多本词典、替换规则，以及针对特定应用的场景。见[AI 润色与预设](/zh/recognition/polish)、[词典与替换规则](/zh/recognition/dictionary)和[场景](/zh/recognition/scenes)。
- **文字如何写入**：粘贴到光标处或仅复制到剪贴板；整段写入或边说边输入。见[文字的写入方式](/zh/dictation/output)。

## Voltip 不做的事

听写只写入文字，没有唤醒词，不会打开应用或执行命令。如果配置了自己的 Home Assistant，可以用单独的[智能家居快捷键](/zh/dictation/smart-home)发送家居指令。只有在你使用 [AI 助手](/zh/dictation/voice-edit)或语音编辑时，它才会回答问题或改写选中的文字。麦克风只在录音或测试时打开。

键盘和输入法照常使用，因为 Voltip 像普通应用一样通过粘贴写入文字。少数场合不接受粘贴的文字，原因见[文字的写入方式](/zh/dictation/output#无法粘贴时)。

## 下一步

- [安装 Voltip](/zh/guide/install)
- [快速开始](/zh/guide/quick-start)
- [对比 Voltip 与其他语音输入工具](/zh/guide/compare)
