---
description: 用 GitHub 账号注册 GroqCloud，创建免费的 API 密钥，并在 Voltip 中设为 AI 润色服务，三个模型依次接替。
---

# 免费使用 Groq 进行 AI 润色

本页说明如何用 GitHub 账号注册 Groq、创建免费的 API 密钥，并在 Voltip 中用它进行 AI 润色。全部步骤约需 3 分钟。

内置 AI 润色不需要密钥，但将于 2027 年 1 月 15 日关闭；从这一天起，AI 润色，以及电脑上的翻译和 AI 助手，需要使用你自己的 AI 服务（见[内置 AI 润色将于 2027 年 1 月 15 日关闭](/zh/recognition/cloud#内置-ai-润色将于-2027-年-1-月-15-日关闭)）。使用 Groq 密钥时，需要润色的文字只发送给 Groq，只占用你自己的额度。语音识别不受影响，仍可以使用内置服务，无需任何设置。

## 准备

- 一个 GitHub 账号。推荐用 GitHub 登录 Groq，不需要另设密码；也可以用 Google 账号或邮箱登录。
- 能打开 [console.groq.com](https://console.groq.com/) 的网络。

## 免费额度

Groq 的免费套餐（Free Plan）按模型分别限制请求次数。Voltip 推荐的三个润色模型额度相同：

| 模型 | 每分钟请求 | 每天请求 | 每分钟 token | 每天 token |
| --- | --- | --- | --- | --- |
| `qwen/qwen3.8-27b`（默认） | 10 | 100 | 8K | 200K |
| `openai/gpt-oss-120b` | 10 | 100 | 8K | 200K |
| `openai/gpt-oss-20b` | 10 | 100 | 8K | 200K |

以上数字于 2026 年 12 月 21 日摘自 Groq 的[速率限制](https://console.groq.com/docs/rate-limits)页面，以你账号的 [Limits](https://console.groq.com/settings/limits) 页为准。

一次听写的 AI 润色计 1 次请求，翻译和使用 AI 助手也各计 1 次。一个模型每天最多约可润色 100 次，预设的提示词较长或文字较多时，token 的上限可能先用完；按[第 4 步](#第-4-步-三个模型依次接替)把另外两个模型设为备用后，最多约 300 次。

## 第 1 步：用 GitHub 登录 GroqCloud

1. 打开 [GroqCloud 控制台](https://console.groq.com/)，选择「Continue with GitHub」。

<ScreenFigure src="/screens/groq-console-login-en-light.webp" width="1280" height="800"
  alt="GroqCloud 的登录页：「Create Account or Login」下方依次是 Continue with Google、Continue with GitHub、Continue with SSO 和邮箱登录。"
  caption="选择「Continue with GitHub」。" />

2. 浏览器转到 GitHub。尚未登录 GitHub 时先登录，然后在授权页选择「Authorize groq」。Groq 请求的权限都是只读的：组织与团队、邮箱地址和个人资料，不包括仓库。

<ScreenFigure src="/screens/groq-console-authorize-en-light.webp" width="1280" height="800"
  alt="GitHub 的「Authorize Groq Console」授权页：列出只读的组织与团队、邮箱地址和个人资料权限，下方是 Cancel 和 Authorize groq 按钮。"
  caption="在 GitHub 中授权 Groq Console。" />

3. 授权后回到 GroqCloud 控制台。第一次登录时，Groq 会用这个 GitHub 账号创建 Groq 账号，新账号使用免费套餐。

## 第 2 步：创建 API 密钥

1. 选择控制台顶部的「API Keys」，或直接打开 [API Keys](https://console.groq.com/keys) 页面，然后选择「Create API Key」。

<ScreenFigure src="/screens/groq-console-keys-en-light.webp" width="1280" height="800"
  alt="GroqCloud 的 API Keys 页：右上方是「Create API Key」按钮，下方是密钥列表。"
  caption="API Keys 页面。" />

2. 在「Display Name」中填写一个便于识别的名称，例如 Voltip；「Expiration」保持「No expiration」，即密钥不过期。弹窗中出现 Cloudflare 的人机验证（「请验证您是真人」）时，先勾选它，勾选后才会出现「Submit」按钮。选择「Submit」。

<ScreenFigure src="/screens/groq-console-create-en-light.webp" width="1280" height="800"
  alt="「Create API Key」弹窗：Display Name 填写为 Voltip，Expiration 为 No expiration，右下角是 Submit 按钮。"
  caption="填写名称后提交。" />

3. 选择「Copy」复制密钥，然后选择「Done」。密钥只显示这一次，关闭弹窗后无法再次查看；遗失时在 API Keys 页面删除它，再新建一把。不要把密钥发给他人或贴到公开的地方。

<ScreenFigure src="/screens/groq-console-key-en-light.webp" width="1056" height="600"
  alt="密钥已创建的弹窗：提示立即复制，因为密钥不会再次显示；密钥框（图中已遮盖）右侧是 Copy 按钮。"
  caption="复制新密钥。图中的密钥已遮盖。" />

## 第 3 步：在 Voltip 中设置 Groq

1. 在侧栏打开「AI 与模型」，选择「润色与问答模型」。点击 Groq 的名称即可打开设置。首次配置时，通常可以在「更多服务商」中找到 Groq。点「查看全部」可展开完整列表，查看各家的模型和配置状态。内置 AI 润色关闭提醒中的「配置 Groq 密钥」也能打开同一处设置。

<ScreenFigure src="/screens/groq-card-zh-light.webp" width="1440" height="900"
  alt="「润色与问答模型」页的「更多服务商」列表中有 Groq。"
  caption="点击 Groq 的名称即可配置密钥。" />

2. 右侧打开 Groq 的设置。模型保持默认的 `qwen/qwen3.8-27b`，在「API 密钥」中粘贴第 2 步复制的密钥，然后选择「测试连接」。显示「连接正常」即表示密钥可用。

<ScreenFigure src="/screens/groq-key-zh-light.webp" width="1440" height="900"
  alt="Groq 的设置：「API 密钥」中已填写密钥，「测试连接」右侧显示「连接正常」。"
  caption="填写密钥并测试连接。" />

3. 如果 AI 润色处于关闭状态，选择「设为当前并开启润色」。如果已经开启，选择「保存并设为当前」。Groq 会出现在上方的服务商列表中，并标为「使用中」。点击列表下方的「试润色」，即可对照示例文字和 Groq 的润色结果。

<ScreenFigure src="/screens/groq-current-zh-light.webp" width="1440" height="900"
  alt="「润色与问答模型」页中，Groq 一行显示「使用中」，模型为 qwen/qwen3.8-27b。"
  caption="Groq 已设为 AI 润色服务。" />

密钥保存在系统钥匙串中，保存后界面不再显示。Groq 的语音识别与 AI 润色共用这把密钥。如果也想用 Groq 识别，在「语音模型」页找到 Groq，点击「设为当前」即可，无需再次填写。

如果正在使用设置向导，在第三步选择「配置 AI 润色」和「填写自己的 Groq 密钥」。密钥栏下方的「获取密钥」可打开 Groq 的密钥页。填好密钥后，「开启 AI 润色」会自动打开。点击「保存并继续」即可使用 Groq 润色。

手机上在底部的「设置」›「AI 与模型」›「润色与问答模型」中选择 Groq，填写同一把密钥，再用同样的方法设为当前。手机和电脑需要分别设置。

## 第 4 步：三个模型依次接替

推荐在电脑上把另外两个 Groq 模型设为备用模型。一个模型达到每分钟或每天的上限后，Voltip 改用下一个模型润色，这次听写照常完成。

1. 在「润色与问答模型」页找到「备用模型」，开启「额度用完后改用备用模型」。
2. 开启「服务出错时也改用备用模型」。
3. 点击「添加备用模型」。在「服务商」中选择 Groq，在「模型」中选择 `openai/gpt-oss-120b`，然后点击「添加」。
4. 保持服务商为 Groq，选择 `openai/gpt-oss-20b`，再点「添加」。列表第一行是当前模型。用上下箭头调整两个备用模型的顺序。

<ScreenFigure src="/screens/groq-fallback-zh-light.webp" width="1440" height="900"
  alt="「备用模型」中的两个开关均已开启，列表依次为 Groq 的 qwen/qwen3.8-27b、openai/gpt-oss-120b 和 openai/gpt-oss-20b。"
  caption="三个 Groq 模型依次接替。" />

第 2 项不能省略：Groq 的模型达到上限时，回复的是「请求过于频繁」，不是「额度已用完」，只开启第 1 项时 Voltip 不会改用其他模型。达到上限的模型约 1 分钟后再试，Groq 说明了等待时间时按它的时间。详见[额度用完后改用备用模型](/zh/recognition/cloud#额度用完后改用备用模型)。

手机上没有「服务出错时也改用备用模型」，备用模型只在额度用完时切换，因此不会因为 Groq 的上限而改用其他模型。

## 查看用量

在 GroqCloud 控制台的 [Limits](https://console.groq.com/settings/limits) 页可以查看账号中每个模型的上限，[Usage](https://console.groq.com/settings/organization/usage) 页可以查看已用的请求次数和 token。

<ScreenFigure src="/screens/groq-console-limits-en-light.webp" width="1440" height="516"
  alt="GroqCloud 的 Organization Limits 页：Chat Completions 表中，openai/gpt-oss-120b、openai/gpt-oss-20b 和 qwen/qwen3.8-27b 均为每分钟 10 次、每天 100 次请求，每分钟 8K、每天 200K token。"
  caption="免费套餐中三个润色模型的上限。" />

## 常见问题

**测试连接显示「密钥被拒绝」**：密钥没有复制完整，或已在 Groq 中删除。在 API Keys 页面新建一把密钥，重新填写。

**听写注明「未润色」，原因为「服务繁忙」**：所选模型达到了每分钟或每天的上限，这次写入的是识别结果。首页「最近记录」中的这条记录会注明这一点，历史记录的详情中会显示 Groq 返回的说明：其中写有 requests per day (RPD) 时，表示这个模型当天的请求次数已用完。按[第 4 步](#第-4-步-三个模型依次接替)设置备用模型；Groq 的说明中也写有需要等待多久。

**无法打开 GroqCloud，或测试连接超时**：GroqCloud 控制台在浏览器中打开，使用浏览器自己的代理设置；「测试连接」和 AI 润色按 Voltip「设置 → 连接 → 网络代理」中的[代理](/zh/recognition/cloud#网络代理)设置连接网络，请分别检查这两处。也可以改用其他有免费额度的服务商，例如智谱 GLM 的 `glm-4.7-flash`，见[服务商设置](/zh/recognition/providers#glm)。

**Groq 会收到哪些内容**：用于 AI 润色时，Groq 收到经过词典纠正后的识别文字、当前预设的处理要求、词典中的正确写法、当前场景的补充要求，以及你正在输入的应用的名称，不会收到音频。应用的名称可以在「设置 → 隐私与数据」的「发送给 AI 的上下文」中关闭，窗口标题只在你开启后发送；完整列表见 [AI 润色与预设](/zh/recognition/polish#ai-服务收到的内容)。如果在「语音模型」页也选择了 Groq，录音会发送给 Groq 识别。另见[隐私](/zh/privacy)。
