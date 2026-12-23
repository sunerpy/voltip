---
title: Voltip 与 Wispr Flow 等语音输入工具对比
description: 比较 Voltip、Wispr Flow、Superwhisper、Typeless、Handy、OpenWhispr 和 VoiceInk 支持的平台、离线听写、收费方式与公开的源代码。
---

# Voltip 与其他语音输入工具对比

下表可以帮你查找适合自己设备的语音输入工具，了解哪些工具支持在电脑上离线听写。

## 平台与识别方式

「支持的平台」包括电脑和手机系统，识别方式以电脑版为准。表中的链接指向各产品的官方资料，核对日期为 2026 年 12 月 21 日。

| 工具 | 支持的平台 | 电脑上的语音识别 |
| --- | --- | --- |
| [Voltip](/zh/guide/install) | Windows、macOS、Linux、Android | [本地模型离线识别](/zh/recognition/local)或[云端服务](/zh/recognition/cloud) |
| [Wispr Flow](https://wisprflow.ai/) | Windows、macOS、[Linux](https://wisprflow.ai/post/flow-on-linux)、iOS、Android | [云端识别](https://wisprflow.ai/data-controls) |
| [Superwhisper](https://superwhisper.com/docs/get-started/introduction) | Windows、macOS、Linux、iOS、Android | [本地模型或云端模型](https://superwhisper.com/models) |
| [Typeless](https://www.typeless.com/downloads) | Windows、macOS、Linux、iOS、Android | [云端识别](https://www.typeless.com/data-controls) |
| [Handy](https://handy.computer/download) | Windows、macOS、Linux | [本地模型离线识别](https://handy.computer/) |
| [OpenWhispr](https://openwhispr.com/download) | Windows、macOS、Linux、iOS、Android | [本地模型、内置云端服务或自己的服务商](https://openwhispr.com/privacy) |
| [VoiceInk](https://tryvoiceink.com/) | macOS、[iOS](https://tryvoiceink.com/ios) | [本地模型或云端服务](https://tryvoiceink.com/docs/introduction) |

## 费用与源代码

- Voltip 和 [Handy](https://handy.computer/) 可免费下载。Voltip 的[内置语音识别](/zh/recognition/cloud)免费，由所有用户共用；内置 AI 润色在 [2027 年 1 月 15 日](/zh/recognition/cloud#内置-ai-润色将于-2027-年-1-月-15-日关闭)之前可以免费使用，之后 AI 润色使用自己的 AI 服务。使用自己的云端服务时，费用取决于服务商。
- [Wispr Flow](https://wisprflow.ai/pricing)、[Superwhisper](https://superwhisper.com/docs/billing/plans)、[Typeless](https://www.typeless.com/pricing) 和 [OpenWhispr](https://openwhispr.com/pricing) 均有免费和付费方案。[VoiceInk 的 Mac 版](https://tryvoiceink.com/pricing)提供一次性购买的许可。

下列项目提供源代码。每项许可证对应表中链接的代码仓库。

| 项目 | 许可证 |
| --- | --- |
| [Voltip](https://github.com/sunerpy/voltip) | [AGPL-3.0-or-later](https://github.com/sunerpy/voltip#license) |
| [Handy](https://github.com/cjpais/Handy) | [MIT](https://github.com/cjpais/Handy/blob/main/LICENSE) |
| [OpenWhispr 桌面版](https://github.com/OpenWhispr/openwhispr) | [MIT](https://github.com/OpenWhispr/openwhispr/blob/main/LICENSE) |
| [VoiceInk 的 Mac 版](https://github.com/Beingpax/VoiceInk) | [GPL-3.0](https://github.com/Beingpax/VoiceInk/blob/main/LICENSE) |

## 用 Voltip 听写

- 要在电脑上离线听写，请下载并选用[本地模型](/zh/recognition/local)，再关闭 AI 润色。语音识别和润色分别设置。即使在本地识别，开启云端润色后，识别出的文字也会[发送给所选的 AI 服务](/zh/privacy)。
- 将 [Android 手机与电脑配对](/zh/phone/)后，对着手机说话，文字会出现在电脑的光标处。单独使用手机时，由内置服务或你选择的服务商识别。

继续了解[一次听写的过程](/zh/guide/what-is-voltip)，或直接[安装 Voltip](/zh/guide/install)。
