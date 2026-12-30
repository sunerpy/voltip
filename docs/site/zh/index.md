---
layout: home
markdownStyles: false
title: Voltip 开源语音输入工具，支持 Windows、macOS、Linux 和 Android
titleTemplate: false
description: 按一下说话，再按一下，去掉口头禅的文字就写在光标处。AI 润色、提问、修改选中的文字和翻译都用一个按键；识别可以用本地模型离线完成，也可以选择云端服务。

hero:
  text: "按一下，\n开口说"
  tagline: 再按一下，去掉口头禅的通顺文字就写在光标处。开源的语音输入工具，支持 Windows、macOS、Linux 和 Android。
  actions:
    - theme: brand
      text: 下载安装
      link: /zh/guide/install
    - theme: alt
      text: 在线体验
      link: /zh/guide/try

home:
  take:
    voice: zh
    still:
      src: /screens/take-hero-zh-light.webp
      dark: /screens/take-hero-zh-dark.webp
      width: 1100
      height: 371
      alt: 说话时的悬浮窗：文字框里是边说边出现的原话「那个就是评审会定在周一上午十点，呃，不对，应该是下午两点，请大家带上最新的数据。」，下方的胶囊里是波形、取消和结束按钮。
      wave: talk
    frames:
      src: /screens/take-hero-frames-zh-light.webp
      dark: /screens/take-hero-frames-zh-dark.webp
      at: [0, 1.9, 2.3, 2.7, 3.6, 4.1, 4.9, 5.4, 6.5, 7.0, 8.4]
    key: 右 Alt，播放一次听写示范
    hints:
      start: 按一下这个键
      stop: 再按一下结束
      again: 再按一次重新播放
    caption: 一次实际听写。悬浮窗为应用界面截图。

  polish:
    title: 嗯、那个、然后就是，|不会写进文字
    intro: 边想边说，难免有口头禅，也会说到一半改口。AI 润色删去口头禅，补全标点，只保留改口之后的说法，写入的是一句通顺的话。
    labels:
      said: 你说的话
      written: 写入的文字
    said: ~~嗯，那个，然后就是，~~周四的发布~~，呃，~~先推到下周一吧，测试那边~~，那个，~~还有~~两个问题，哦不对，是~~三个，修完了我再通知大家。
    written: 周四的发布先推到下周一吧，测试那边还有三个问题，修完了我再通知大家。
    tally: 删去 5 处口头禅，采纳 1 处改口
    examples:
      - where: 约朋友
        said: ~~嗯，那个，~~周六~~，呃，~~我们去爬山吧，早上~~七点，啊不对，~~七点半，~~就是，~~在地铁站门口见。
        written: 周六我们去爬山吧，早上七点半，在地铁站门口见。
      - where: 给家里留言
        said: 妈，~~那个，~~我~~周五晚上，呃，不对，~~周六上午到家，~~嗯，~~你们先吃，不用等我。
        written: 妈，我周六上午到家，你们先吃，不用等我。
      - where: 回复同事
        said: ~~嗯，就是说，~~这个方案整体没问题，然后~~那个，~~预算那块~~，呃，~~最好再压一压。
        written: 这个方案整体没问题，然后预算那块最好再压一压。
    note: 以上写入的文字是 GPT-OSS 120B 使用内置「校对」预设得到的实际输出，其他模型的结果会有差别。AI 润色可以随时关闭，关闭后写入识别出的原话。

  film:
    title: 从开口到写入
    src: /media/voltip-film-zh.mp4
    poster: /media/voltip-film-zh-poster.webp
    portrait:
      src: /media/voltip-film-zh-portrait.mp4
      poster: /media/voltip-film-zh-portrait-poster.webp
    play: 播放介绍片
    link: 观看介绍片
    caption: 听写时说了「嗯」或中途改口，AI 润色会怎样处理？片中还演示了提问、语音编辑、翻译、在 Claude Code 和 Codex 里口述提示词，以及十种主题。部分等待时间已缩短。
    failed: 介绍片加载失败。点「播放介绍片」重试。

  scenes:
    label: 功能演示
    labels:
      live: 说话时
      done: 写入的文字
    ask:
      name: 提问与修改
      title: 选中文字，|提问或修改
      text: AI 助手就选中的文字回答问题，回答显示在悬浮窗里。提出修改要求时，改写结果直接替换选中的文字。
      cases:
        - label: 选中报错，问「这个报错是什么意思？」
          selection: "Error: listen EADDRINUSE: address already in use :::8080\n    at Server.setupListenHandle (node:net:1463:16)"
          code: true
          done:
            src: /screens/take-ask-reply-zh-light.webp
            dark: /screens/take-ask-reply-zh-dark.webp
            width: 1320
            height: 596
            alt: 悬浮窗里 AI 助手的回答：该错误表示端口 8080 已被其他进程占用，导致服务器无法监听该端口。需要关闭占用该端口的进程或改用其他端口。
        - label: 选中一段文字，说「改成三条要点。」
          selection: 周四的发布推迟到下周一。测试那边还有三个问题没有修完，修完后再通知大家。发布说明由文档组在周五之前更新。
          done:
            src: /screens/take-edit-done-zh-light.webp
            dark: /screens/take-edit-done-zh-dark.webp
            width: 1320
            height: 527
            alt: 悬浮窗里的最终文字，已替换选中的文字：周四的发布推迟到下周一。测试那边还有三个问题未修完，修完后再通知大家。发布说明由文档组在周五之前更新。
    translate:
      name: 翻译
      title: 说中文，|写英文
      text: 按住主键，再按右 Shift，写入的就是译文。目标语言在首页选择，说话时也可以切换。阅读外文时，选中文字，按住主键再按句号，不说话也能看到译文。
      said: 麻烦把会议改到明天下午三点。我需要多一点时间准备材料。
      live:
        src: /screens/take-translate-live-zh-light.webp
        dark: /screens/take-translate-live-zh-dark.webp
        width: 1320
        height: 455
        alt: 翻译时的悬浮窗，译为 English，文字框里是说出的话：麻烦把会议改到明天下午三点。我需要多一点时间准备材料。
        wave: translate
      done:
        src: /screens/take-translate-done-zh-light.webp
        dark: /screens/take-translate-done-zh-dark.webp
        width: 1320
        height: 455
        alt: "悬浮窗里的最终文字：Please reschedule the meeting to 3 PM tomorrow. I need a little more time to prepare the materials."
    agents:
      name: 编程助手
      title: "把需求说给 Claude\u00a0Code\u00a0和\u00a0Codex"
      text: 光标停在终端的输入框里，直接说。「提示词优化」预设把口述整理成可以直接发送的提示词。
      said: 把三个登录组件里的表单校验抽成一个 hook，~~嗯，~~再把密码为空的测试补上。
      live:
        src: /screens/take-agent-live-zh-light.webp
        dark: /screens/take-agent-live-zh-dark.webp
        width: 1320
        height: 445
        alt: 说话时的悬浮窗，写入 Windows Terminal：把三个登录组件里的表单校验抽成一个 hook，嗯，再把密码为空的测试补上。
        wave: talk
      done:
        src: /screens/take-agent-done-zh-light.webp
        dark: /screens/take-agent-done-zh-dark.webp
        width: 1320
        height: 445
        alt: 悬浮窗里的最终文字：请把三个登录组件里的表单校验抽成一个 hook，并补上密码为空的测试。
    themes:
      name: 主题
      title: 十种主题，|整体换色
      text: 窗口、悬浮窗和波形的颜色一起更换，也可以跟随系统的浅色和深色。
      items:
        - name: 明亮
          image: { src: /screens/theme-light-zh.webp, width: 960, height: 600, alt: Voltip 首页，「明亮」主题 }
        - name: 暗黑
          image: { src: /screens/theme-dark-zh.webp, width: 960, height: 600, alt: Voltip 首页，「暗黑」主题 }
        - name: 澄空
          image: { src: /screens/theme-glass-zh.webp, width: 960, height: 600, alt: Voltip 首页，「澄空」主题 }
        - name: 夜空
          image: { src: /screens/theme-glass-dark-zh.webp, width: 960, height: 600, alt: Voltip 首页，「夜空」主题 }
        - name: 晨曦
          image: { src: /screens/theme-dawn-zh.webp, width: 960, height: 600, alt: Voltip 首页，「晨曦」主题 }
        - name: 暮霞
          image: { src: /screens/theme-dusk-zh.webp, width: 960, height: 600, alt: Voltip 首页，「暮霞」主题 }
        - name: 青岚
          image: { src: /screens/theme-mint-zh.webp, width: 960, height: 600, alt: Voltip 首页，「青岚」主题 }
        - name: 深海
          image: { src: /screens/theme-deepsea-zh.webp, width: 960, height: 600, alt: Voltip 首页，「深海」主题 }
        - name: 暖纸
          image: { src: /screens/theme-warm-zh.webp, width: 960, height: 600, alt: Voltip 首页，「暖纸」主题 }
        - name: 石墨
          image: { src: /screens/theme-graphite-zh.webp, width: 960, height: 600, alt: Voltip 首页，「石墨」主题 }

  prompts:
    title: 在终端里，|用说话写提示词
    intro: 写入之后由你检查，再发送给 Claude Code、Codex 或其他编程助手。
    labels:
      said: 你说的话
    examples:
      - said: 帮我做一个待办清单的网页应用要能添加删除和标记完成数据存在浏览器本地不需要后端界面要支持深色模式手机上也要能用然后不要用任何框架就用原生的html css和javascript写完之后告诉我怎么在本地运行
        label: 用「提示词优化」整理后写入
        written: 请帮我制作一个待办清单的网页应用，要求如下：
        list:
          - 能添加、删除和标记完成事项；
          - 数据存储在浏览器本地，不需要后端；
          - 界面支持深色模式；
          - 在手机上也能使用；
          - 不使用任何框架，仅使用原生 HTML、CSS 和 JavaScript；
          - 完成后说明如何在本地运行。
      - said: 在终端里跑docker compose up杠d然后看一下web那个容器的日志用docker logs杠f web
        label: 在「编程开发」场景中写入
        written: 在终端里跑 `docker compose up -d`，然后看一下 web 那个容器的日志，用 `docker logs -f web`。
    columns:
      - title: 在编辑器和终端里自动切换
        text: 开启「编程开发」场景后，保留代码、命令、路径、英文标识符和 Markdown，不把技术词译成中文。
        apps:
          - { name: VS Code, mark: vscode }
          - { name: Cursor, mark: cursor }
          - { name: Kiro, mark: kiro }
          - { name: JetBrains, mark: jetbrains }
          - { name: iTerm2, mark: iterm2 }
          - { name: Warp, mark: warp }
          - { name: Ghostty, mark: ghostty }
          - { name: Alacritty, mark: alacritty }
          - { name: WezTerm, mark: wezterm }
      - title: 让 AI 工具改进识别
        text: Claude Code、Codex 等工具可以通过 MCP 读取历史记录和词典，汇总反复听错的词，在你的授权下添加词条和规则。每次修改都可以撤销。
        link: /zh/recognition/mcp
        linkText: AI 工具接入
    note: 以上文字是 GPT-OSS 120B 使用应用内置提示词得到的实际输出，其他模型的结果会有差别。

  ways:
    title: "三个相邻的键，\n三种说话方式"
    label: 说话方式
    alt: 键盘右下角：带 Voltip 标志的黑色主键是右 Alt，旁边是 / 键和右 Shift 键。
    items:
      - name: 说话
        way: talk
        text: 轻按并松开右 Alt 后说话，再按一下结束。整理好的文字写在光标处。
        done:
          src: /screens/take-daily-done-zh-light.webp
          dark: /screens/take-daily-done-zh-dark.webp
          width: 1320
          height: 445
          alt: 悬浮窗里的最终文字：周四的发布先推到下周一吧，测试那边还有三个问题，修完了我再通知大家。
      - name: 翻译
        way: translate
        text: 按住右 Alt，再按右 Shift，然后说话。只写入译文，原文保存在历史记录中。选中文字后按住右 Alt 再按句号，直接翻译这段文字。
        done:
          src: /screens/take-translate-done-zh-light.webp
          dark: /screens/take-translate-done-zh-dark.webp
          width: 1320
          height: 455
          alt: "悬浮窗里的最终文字：Please reschedule the meeting to 3 PM tomorrow. I need a little more time to prepare the materials."
      - name: AI 助手
        way: ask
        text: 按住右 Alt，再按 /，然后说话。没有选中文字时直接提问；选中文字后，可以就它提问，也可以让它修改。
        done:
          src: /screens/take-ask-reply-zh-light.webp
          dark: /screens/take-ask-reply-zh-dark.webp
          width: 1320
          height: 596
          alt: 悬浮窗里 AI 助手的回答：该错误表示端口 8080 已被其他进程占用，导致服务器无法监听该端口。需要关闭占用该端口的进程或改用其他端口。
    note: Mac 上主键是右 Option。主键可以换成右 Ctrl、Mac 的 Fn 键或鼠标键，也可以改为按住说话。Linux（X11）上翻译是 Ctrl + Alt + Y，翻译选中的文字是 Ctrl + Alt + U，AI 助手是 Ctrl + Alt + Q。详见[快捷键与录音方式](/zh/dictation/shortcuts)。

  presets:
    title: 同一句话，|四种写法
    intro: 预设决定文字怎样整理。每个预设的提示词都可以查看，也可以复制后修改。
    label: 预设
    saidLabel: 你说的话
    said: 嗯，那个，然后就是，周四的发布，呃，先推到下周一吧，测试那边，那个，还有两个问题，哦不对，是三个，修完了我再通知大家。
    outputs:
      - name: 校对
        label: 校对，默认使用：修正错字和标点，删去口头禅
        text: 周四的发布先推到下周一吧，测试那边还有三个问题，修完了我再通知大家。
      - name: 要点整理
        label: 要点整理：几件事整理成列表
        text: "- 周四的发布推到下周一；\n- 测试那边有三个问题，修完后再通知大家。"
      - name: 书面语
        label: 书面语：改写为完整、规范的书面语
        text: 周四的发布推迟到下周一。测试那边还有三个问题，修复完毕后再通知大家。
      - name: 输出 English
        label: 书面语，「输出语言」选 English：整理后译成英文
        text: The Thursday release will be postponed to next Monday; there are three issues on the testing side, and I will notify everyone after they are resolved.
        lang: en
    scenes:
      - title: 编程开发
        text: 使用「校对」预设，保留代码、命令、路径和英文标识符。
        apps:
          - { name: VS Code, mark: vscode }
          - { name: Cursor, mark: cursor }
          - { name: Kiro, mark: kiro }
          - { name: JetBrains, mark: jetbrains }
          - { name: iTerm2, mark: iterm2 }
          - { name: Warp, mark: warp }
      - title: 办公写作
        text: 使用「书面语」预设，句子完整，自然分段，不编造称呼和事实。
        apps:
          - { name: Notion, mark: notion }
          - { name: Obsidian, mark: obsidian }
          - { name: Thunderbird, mark: thunderbird }
          - { name: LibreOffice Writer, mark: libreoffice-writer }
      - title: 即时聊天
        text: 使用「口语聊天」预设，口语化的短句，句末不加句号。
        apps:
          - { name: 微信, mark: wechat }
          - { name: QQ, mark: qq }
          - { name: Telegram, mark: telegram }
          - { name: Discord, mark: discord }
    note: 开启场景后，按正在使用的应用自动选择预设。以上四段文字是 GPT-OSS 120B 的实际输出，其他模型的结果会有差别。

  modes:
    title: 你的声音|会经过哪里
    intro: 可以随时在本地识别、内置服务和你自己的云端服务之间切换。
    columns:
      - name: 本机识别
      - name: 内置服务
        tag: 默认
      - name: 你的服务商
    rows:
      - name: 录音发到哪里
        cells: [不离开这台电脑, Voltip 的服务器，不记录录音和文字, 只发给你选择的服务商]
      - name: 费用
        cells: [免费, 免费，每台设备每天限量, 按服务商的价格，部分有免费额度]
      - name: 准备
        cells: [下载一个模型，128 MB 到 1.7 GB, 不需要, 服务商的 API 密钥，存入系统钥匙串]
      - name: 没有网络时
        cells: [照常使用, 需要网络, 需要网络]
      - name: 模型
        cells: [Qwen3-ASR、SenseVoice Small、Paraformer、MedASR, Qwen3-ASR 1.7B, 由你选择]
    vendors:
      title: 识别服务商
      items:
        - { name: OpenAI, mark: openai }
        - { name: Groq, mark: groq }
        - { name: xAI Grok, mark: xai }
        - { name: Mistral AI, mark: mistral }
        - { name: 硅基流动, mark: siliconflow }
        - { name: 阿里云百炼, mark: aliyun }
        - { name: 豆包语音, mark: volcengine_speech }
        - { name: 腾讯云, mark: tencent }
        - { name: 讯飞, mark: iflytek }
        - { name: 百度智能云, mark: baidu }
        - { name: 阶跃星辰, mark: stepfun }
        - { name: 智谱 GLM, mark: glm }
        - { name: 小米 MiMo, mark: mimo }
        - { name: OpenAI 兼容接口, icon: plug }
    note: AI 润色、翻译和 AI 助手只发送文字，不发送音频。内置 AI 润色将于 2027 年 1 月 15 日关闭，此后需要你自己的 AI 服务，或在本机运行的 Ollama。实测：NVIDIA L40S 上，Qwen3-ASR 0.6B 识别一段 16 秒的中文语音用时 0.16 秒，8 个处理器线程用时 2.87 秒。详见[隐私](/zh/privacy)、[本地识别](/zh/recognition/local)和[云端服务](/zh/recognition/cloud)。

  phone:
    title: 把手机用作|电脑的麦克风和键盘
    intro: Android 手机与电脑配对后，在手机上按住说话，文字写在电脑的光标处。
    image:
      src: /screens/phone-pair-zh-light.webp
      dark: /screens/phone-pair-zh-dark.webp
      width: 2283
      height: 666
      alt: 电脑上的「手机」页显示配对二维码和 6 位验证码。
    narrow:
      src: /screens/phone-live-zh-light.webp
      dark: /screens/phone-live-zh-dark.webp
      width: 760
      height: 148
      alt: 手机麦克风显示 Pixel 8 在线，可以在手机上按住说话。
    caption: 电脑上「手机」页的配对和连接状态。
    items:
      - title: 扫码配对一次
        text: 扫码后在手机上确认。也可以输入 6 位验证码，再核对两台设备上的安全码。
      - title: 端到端加密
        text: 不在同一网络也能连接，中继只转发加密数据。
      - title: 发送文字和剪贴板
        text: 手机上输入或复制的内容，直接写到电脑上。
      - title: 单独使用
        text: 没有电脑在线时，Android 手机可以单独听写，也能编辑本机录音稿。[了解手机端](/zh/phone/)

  more:
    label: 更多功能
    items:
      - title: 词典与替换规则
        text: 可以勾选一本或多本词典，也可以按应用自动切换。替换规则在最后改写文字。
        link: /zh/recognition/dictionary
      - title: 系统音频与长录音
        text: 录制麦克风、系统音频，或两者同时录制。单次最长 2 小时，可以导出 SRT 字幕和文本。
        link: /zh/dictation/shortcuts#录音来源
      - title: 备用模型
        text: 识别和 AI 润色各有一张列表，最多 8 个模型。所选模型的额度用完时，按顺序改用下一个。
        link: /zh/recognition/cloud#额度用完后改用备用模型
      - title: 本机服务
        text: 其他程序通过 OpenAI 兼容接口发送录音，得到经过同样识别和整理的文字。默认只接受来自本机的连接。
        link: /zh/recognition/service

  install:
    title: 一条命令|完成安装
    cards:
      - name: Windows 10 和 11
        lines: [安装包或便携版，x64, 显卡加速使用 Vulkan]
      - name: macOS 11 及以上
        lines: [Apple 芯片与 Intel 芯片各一个 dmg, 显卡加速使用 Metal]
      - name: Linux
        lines: [.deb 或 AppImage，x64, 支持 X11 和 Wayland，显卡加速使用 Vulkan]
      - name: Android 8.0 及以上
        lines: [APK，64 位 Arm, 由配对的电脑识别，也可以单独使用]
    note: 命令会选择合适的安装包，并按发布附带的 SHA256SUMS 校验后安装。安装包和校验值都在[发布页面](https://github.com/sunerpy/voltip/releases)，各平台的安装方法见[安装指南](/zh/guide/install)。iOS 版计划在后续发布；暂不提供 Windows ARM 和 Linux ARM 的安装包。

  faq:
    title: 常见问题
    intro: 更多问题和故障处理，见[常见问题](/zh/reference/faq)页。
    items:
      - q: 没有网络时能用吗？
        a: 可以，使用[本地模型](/zh/recognition/local)即可。模型下载一次后，识别可以离线进行。AI 润色需要服务，除非你在本机运行 Ollama。
      - q: Voltip 会一直监听吗？
        a: 不会。麦克风只在录音或测试麦克风时打开。Voltip 没有唤醒词，也不会因为检测到静音而停止。
      - q: 录音和文字会发送到哪里？
        a: 取决于你选择的服务。本地识别不发送任何内容；云端识别把录音发送给内置服务或你配置的服务商；AI 润色、翻译和 AI 助手只发送文字，不发送音频，并且只发给当前使用的 AI 服务。详见[隐私](/zh/privacy)。
      - q: 内置服务需要付费或填写密钥吗？
        a: 不需要。内置语音识别免费，不需要密钥。它由 Voltip 项目运营，所有用户共用，因此每台设备[每天限量](/zh/recognition/cloud#内置服务的用量)。内置 AI 润色同样不需要密钥，将于 [2027 年 1 月 15 日关闭](/zh/recognition/cloud#内置-ai-润色将于-2027-年-1-月-15-日关闭)。
      - q: 使用 AI 润色需要什么？
        a: 2027 年 1 月 15 日之前不需要准备，内置 AI 润色无需密钥。[此后](/zh/recognition/cloud#内置-ai-润色将于-2027-年-1-月-15-日关闭)，润色、翻译和 AI 助手需要你自己的 AI 服务；没有设置时，写入的是识别结果。推荐使用 Groq 密钥，约 3 分钟即可完成设置，见[免费使用 Groq 进行 AI 润色](/zh/recognition/groq)。
      - q: 必须一直按住快捷键吗？
        a: 不必。默认按一下开始、再按一下结束；也可以改为按住说话，或在「按住或按一下」方式中短按锁定录音。录音达到设置的最长时长时自动停止。见[快捷键与录音方式](/zh/dictation/shortcuts)。
      - q: 网络需要经过代理怎么办？
        a: 在「设置 → 连接 → 网络代理」中选择代理方式：默认跟随系统的代理设置，也可以手动填写代理服务器。识别、润色、模型下载、更新和与手机的连接都按这个设置连接。
      - q: 安装包经过签名吗？
        a: Windows 安装包尚未进行代码签名，首次启动时 SmartScreen 会提示；macOS 版用项目自己的证书签名，但未经 Apple 公证，首次打开时需要确认一次。每个版本都附带 SHA256SUMS 和构建证明，一键安装会按 SHA256SUMS 校验下载的文件，见[安装](/zh/guide/install)。
      - q: 支持 iPhone 吗？
        a: iOS 版计划在后续发布，目前提供 Android 应用。

  closer:
    title: 下载 Voltip
    body: 各平台版本均可免费下载，源代码按 AGPL-3.0 许可开放。
    actions:
      - { text: 下载安装, link: /zh/guide/install, theme: brand }
      - { text: GitHub, link: "https://github.com/sunerpy/voltip", theme: alt }
---

<HomePage>

::: code-group

```powershell [Windows]
irm https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.ps1 | iex
```

```bash [Linux 和 macOS]
curl -fsSL https://raw.githubusercontent.com/sunerpy/voltip/main/scripts/install.sh | sh
```

:::

</HomePage>
