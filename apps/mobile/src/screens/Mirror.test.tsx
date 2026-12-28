import {
  type DeviceView,
  type HistoryEntry,
  MAX_PASTE_TEXT_CHARS,
  type MirrorProfile,
} from "@voltip/shared";
import {
  MOCK_PUBLIC_KEYS,
  MockBackend,
  type MockMirror,
  mockMirrorProfile,
} from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";
import { chooseOption, selectTrigger } from "../test/select";

// A computer's history and settings on the phone (docs/dictation.md §20.8; user decision
// 2026-10-02: the 记录 tab switches between this phone and each computer; the computer's settings
// are under 设置 › 电脑, read-only).
const NOW = Date.now();
const DESK = MOCK_PUBLIC_KEYS.laptop;

function take(n: number, extra: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    at_ms: NOW - n * 60_000,
    raw_text: `原文 ${n}`,
    text: `第 ${n} 条记录。`,
    refined: true,
    refine_model: "clean-up",
    asr_model: "Qwen/Qwen3-ASR-1.7B",
    duration_ms: 3000,
    asr_ms: 300,
    refine_ms: 200,
    outcome: { kind: "inserted", via: "clipboard" },
    starred: false,
    mode: "whole_take",
    kind: "dictation",
    ...extra,
  };
}

const COMPUTER: DeviceView = {
  device: {
    device_id: "b08f44e7-5a91-4e2d-8c3f-071b5c3f071b",
    name: "MacBook Pro",
    platform: "macos",
    public_key: DESK,
    fingerprint: "B0:8F:44:E7 · 5A:91:E2:D8",
    trusted_at: Math.floor(NOW / 1000) - 86_400,
    sync: true,
    sync_gen: 0,
  },
  connection: { state: "online" },
};

function mirror(extra: Partial<MockMirror> = {}): MockMirror {
  const history = [
    take(1, { text: "电脑上说的话。" }),
    take(2, { origin: { device: "Pixel 8", kind: "standalone" }, text: "手机上传的副本。" }),
  ];
  return {
    view: {
      desktop: DESK,
      name: "MacBook Pro",
      state: "up_to_date",
      entries: history.length,
      synced_at_ms: NOW,
    },
    history,
    profile: mockMirrorProfile(undefined, {
      dictionary: [
        {
          id: "3b241101-e2bb-4255-8caf-4136c566a962",
          term: "Voltip",
          heard_as: ["沃尔提普"],
          enabled: true,
          source: { kind: "manual" },
          created_at_ms: 1,
          updated_at_ms: 1,
        },
      ],
    }),
    ...extra,
  };
}

/** The value beside `label` in a read-only list of facts. */
function fact(region: HTMLElement, label: string): string | null | undefined {
  return within(region).getByText(label, { selector: "dt" }).nextElementSibling?.textContent;
}

function phone(
  mirrors: MockMirror[] = [mirror()],
  history: HistoryEntry[] = [take(5, { text: "这部手机的记录。" })],
) {
  return new MockBackend({ role: "phone", devices: [COMPUTER], mirrors, history });
}

describe("a computer's history on the phone", () => {
  it("the 记录 tab switches to a computer and back, and an entry opened there returns to it", async () => {
    const user = userEvent.setup();
    const backend = phone();
    renderApp({ backend });
    await user.click(await screen.findByTestId("tab-history"));
    const page = screen.getByTestId("phone-history");
    const source = within(page).getByRole("radiogroup", { name: "记录来源" });
    expect(
      within(source)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["这部手机", "MacBook Pro"]);
    expect(await within(page).findByText("这部手机的记录。")).toBeInTheDocument();
    expect(within(page).getByTestId("phone-history-stats")).toBeInTheDocument();

    await user.click(within(source).getByRole("radio", { name: "MacBook Pro" }));
    expect(await within(page).findByText("电脑上说的话。")).toBeInTheDocument();
    expect(within(page).queryByText("这部手机的记录。")).toBeNull();
    expect(within(page).queryByTestId("phone-history-stats")).toBeNull();
    expect(within(page).getByTestId("phone-history-mirror-state")).toHaveTextContent(
      "已同步 2 条 · 刚刚",
    );
    // A copy the phone uploaded is named after it.
    expect(within(page).getByText("手机 · Pixel 8")).toHaveAttribute("data-origin", "standalone");

    await user.click(within(page).getByText("电脑上说的话。"));
    const entry = await screen.findByTestId("phone-mirror-entry");
    expect(screen.getByRole("heading", { name: "电脑上的记录", level: 1 })).toBeInTheDocument();
    expect(within(entry).getByTestId("phone-mirror-entry-text")).toHaveTextContent(
      "电脑上说的话。",
    );
    expect(within(entry).queryByRole("button", { name: "收藏" })).toBeNull();
    expect(within(entry).queryByRole("button", { name: "删除" })).toBeNull();
    expect(
      within(entry).getByText("电脑上的记录在手机上只能查看，不能收藏或删除。"),
    ).toBeInTheDocument();
    await user.click(within(entry).getByRole("button", { name: "复制" }));
    await waitFor(async () => {
      expect(await backend.phoneClipboardRead()).toBe("电脑上说的话。");
    });

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(await screen.findByTestId("phone-history-mirror-state")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "MacBook Pro" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // The tab bar returns to this phone.
    await user.click(screen.getByTestId("tab-settings"));
    await user.click(screen.getByTestId("tab-history"));
    expect(await screen.findByText("这部手机的记录。")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "这部手机" })).toHaveAttribute("aria-checked", "true");
    backend.destroy();
  });

  it("a shortened entry says so, and one past the copy limit cannot be copied or shared", async () => {
    const user = userEvent.setup();
    const long = take(3, { text: "字".repeat(MAX_PASTE_TEXT_CHARS + 1) });
    const backend = phone([mirror({ history: [long], shortened: [long.id] })]);
    renderApp({ backend, initialScreen: "history" });
    await user.click(await screen.findByRole("radio", { name: "MacBook Pro" }));
    await user.click(await screen.findByTestId("phone-history-row"));
    const entry = await screen.findByTestId("phone-mirror-entry");
    expect(within(entry).getByTestId("phone-mirror-entry-shortened")).toHaveTextContent(
      "这条记录太长",
    );
    expect(within(entry).getByRole("button", { name: "复制" })).toBeDisabled();
    expect(within(entry).getByRole("button", { name: "分享" })).toBeDisabled();
    expect(within(entry).getByTestId("phone-mirror-entry-too-long")).toHaveTextContent(
      "超过 5 万字",
    );
    backend.destroy();
  });

  it("each state of a copy is worded, and a revoked copy is empty", async () => {
    const user = userEvent.setup();
    const backend = phone();
    renderApp({ backend, initialScreen: "history" });
    await user.click(await screen.findByRole("radio", { name: "MacBook Pro" }));
    act(() => {
      backend.simulateMirror({
        view: { desktop: DESK, name: "MacBook Pro", state: "revoked", entries: 0 },
        history: [],
        profile: null,
      });
    });
    expect(await screen.findByText("这台电脑关闭了同步")).toBeInTheDocument();
    expect(await screen.findByText("尚无记录")).toBeInTheDocument();
    for (const [state, text] of [
      ["needs_upgrade", "电脑上的 Voltip 需要升级才能同步"],
      ["limit", "最多同步 5 台电脑，这台电脑没有同步"],
      ["syncing", "正在同步 · 已收到 0 条"],
    ] as const) {
      act(() => {
        backend.simulateMirror({
          view: { desktop: DESK, name: "MacBook Pro", state, entries: 0 },
          history: [],
          profile: null,
        });
      });
      expect(await screen.findByText(text)).toBeInTheDocument();
    }
    backend.destroy();
  });

  it("the source switch returns to this phone, and an empty 已收藏 on a computer does not ask for a star", async () => {
    const user = userEvent.setup();
    const backend = phone();
    renderApp({ backend, initialScreen: "history" });
    const page = await screen.findByTestId("phone-history");
    await user.click(await within(page).findByRole("radio", { name: "MacBook Pro" }));
    expect(await within(page).findByText("电脑上说的话。")).toBeInTheDocument();
    // The computer's entries cannot be starred on the phone: the empty filter names another range.
    await chooseOption(user, selectTrigger("筛选", page), "starred");
    expect(await within(page).findByText("已收藏暂无结果。")).toBeInTheDocument();
    expect(within(page).getByText("可选择其他时间范围。")).toBeInTheDocument();
    expect(within(page).queryByText("在记录详情中点「收藏」。")).toBeNull();
    await user.click(within(page).getByRole("radio", { name: "这部手机" }));
    // This phone's own entries can be starred, so its empty filter says how.
    expect(await within(page).findByText("在记录详情中点「收藏」。")).toBeInTheDocument();
    expect(within(page).getByTestId("phone-history-stats")).toBeInTheDocument();
    expect(within(page).queryByTestId("phone-history-mirror-state")).toBeNull();
    backend.destroy();
  });

  it("an entry of a computer reads as polished, as recognised and as processed, with where and how it was made", async () => {
    const user = userEvent.setup();
    const full = take(4, {
      text: "润色后的一段话。",
      raw_text: "识别出的一段话",
      processed: {
        text: "处理后的会议纪要。",
        preset: { id: "4f9c2a10-7b3e-4c1d-9e8f-0a1b2c3d4e5f", name: "会议纪要" },
        at_ms: NOW,
      },
      preset: { id: "proofread", name: "校对" },
      app: { id: "com.tencent.xinWeChat", name: "微信" },
      scene: { id: "builtin-chat", name: "Chat", builtin: "chat" },
      origin: { device: "Pixel 8", kind: "standalone" },
    });
    const plain: HistoryEntry = {
      id: "00000000-0000-4000-8000-000000000006",
      at_ms: NOW - 6 * 60_000,
      raw_text: "未润色的一条",
      text: "未润色的一条。",
      refined: false,
      asr_model: "Qwen/Qwen3-ASR-1.7B",
      duration_ms: 2000,
      asr_ms: 300,
      outcome: { kind: "inserted", via: "clipboard" },
      starred: false,
      mode: "whole_take",
      kind: "dictation",
      preset: { id: "7d1e5b20-3c4a-4b6f-8a9d-1e2f3a4b5c6d", name: "我的预设" },
    };
    const backend = phone([mirror({ history: [full, plain] })]);
    renderApp({ backend, initialScreen: "history" });
    await user.click(await screen.findByRole("radio", { name: "MacBook Pro" }));
    await user.click(await screen.findByText("润色后的一段话。"));
    const entry = await screen.findByTestId("phone-mirror-entry");
    const text = within(entry).getByTestId("phone-mirror-entry-text");
    expect(text).toHaveTextContent("润色后的一段话。");
    const views = within(entry).getByRole("radiogroup", { name: "文本视图" });
    await user.click(within(views).getByRole("radio", { name: "原文" }));
    expect(text).toHaveTextContent("识别出的一段话");
    await user.click(within(views).getByRole("radio", { name: "处理后" }));
    expect(text).toHaveTextContent("处理后的会议纪要。");
    expect(within(entry).getByText("由「会议纪要」处理 · 原文保留")).toBeInTheDocument();
    expect(fact(entry, "来源")).toBe("手机 · Pixel 8");
    expect(fact(entry, "润色预设")).toBe("校对");
    expect(fact(entry, "应用")).toBe("微信");
    expect(fact(entry, "场景")).toBe("即时聊天");
    expect(fact(entry, "润色模型")).toBe("clean-up");
    expect(fact(entry, "耗时")).toBe("总计 500 ms");

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(await screen.findByText("未润色的一条。"));
    await waitFor(() => {
      expect(screen.getByTestId("phone-mirror-entry-text")).toHaveTextContent("未润色的一条。");
    });
    const second = screen.getByTestId("phone-mirror-entry");
    // Neither polished nor processed: one text, no views to switch.
    expect(within(second).queryByRole("radiogroup", { name: "文本视图" })).toBeNull();
    expect(fact(second, "润色模型")).toBe("未润色");
    expect(fact(second, "润色预设")).toBe("我的预设");
    expect(fact(second, "耗时")).toBe("总计 300 ms");
    expect(within(second).queryByText("来源")).toBeNull();
    backend.destroy();
  });

  it("a question and a translation of a computer say what they are and name their texts", async () => {
    const user = userEvent.setup();
    const question = take(4, {
      kind: "ask",
      raw_text: "几点开会",
      text: "上午十点。",
      outcome: { kind: "answered" },
    });
    const translation = take(5, {
      kind: "translate",
      raw_text: "十点开会",
      text: "The meeting is at ten.",
      output_language: "en",
    });
    const backend = phone([mirror({ history: [question, translation] })]);
    renderApp({ backend, initialScreen: "history" });
    await user.click(await screen.findByRole("radio", { name: "MacBook Pro" }));
    await user.click(await screen.findByText("上午十点。"));
    const entry = await screen.findByTestId("phone-mirror-entry");
    expect(fact(entry, "类型")).toBe("AI 助手");
    expect(entry).toHaveTextContent("已显示结果");
    await user.click(within(entry).getByRole("radio", { name: "问题" }));
    expect(within(entry).getByTestId("phone-mirror-entry-text")).toHaveTextContent("几点开会");
    expect(within(entry).getByRole("radio", { name: "回答" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(await screen.findByText("The meeting is at ten."));
    await waitFor(() => {
      expect(fact(screen.getByTestId("phone-mirror-entry"), "类型")).toBe("翻译");
    });
    const second = screen.getByTestId("phone-mirror-entry");
    expect(within(second).getByRole("radio", { name: "译文（English）" })).toBeInTheDocument();
    expect(within(second).getByRole("radio", { name: "识别的原文" })).toBeInTheDocument();
    expect(fact(second, "输出语言")).toBe("English · en");
    backend.destroy();
  });

  it("a computer's translation of selected text shows both texts and nothing about a recording", async () => {
    const user = userEvent.setup();
    const selected = take(6, {
      kind: "translate_selection",
      raw_text: "Ship it on Friday.",
      text: "周五发布。",
      asr_model: "",
      duration_ms: 0,
      asr_ms: 0,
      output_language: "zh",
      outcome: { kind: "answered" },
    });
    const backend = phone([mirror({ history: [selected] })]);
    renderApp({ backend, initialScreen: "history" });
    await user.click(await screen.findByRole("radio", { name: "MacBook Pro" }));
    await user.click(await screen.findByText("周五发布。"));
    const entry = await screen.findByTestId("phone-mirror-entry");
    expect(fact(entry, "类型")).toBe("翻译选中文字");
    expect(entry).toHaveTextContent("已显示结果");
    expect(within(entry).queryByText("识别模型")).toBeNull();
    expect(within(entry).queryByText("时长")).toBeNull();
    await user.click(within(entry).getByRole("radio", { name: "选中的原文" }));
    expect(within(entry).getByTestId("phone-mirror-entry-text")).toHaveTextContent(
      "Ship it on Friday.",
    );
    expect(within(entry).getByRole("radio", { name: "译文（中文）" })).toBeInTheDocument();
    backend.destroy();
  });

  it("regression: a computer's translations and questions are named in the list, have their filters and say when an answer replaced the selection", async () => {
    const user = userEvent.setup();
    const edit = { instruction: "译成英文", selection: "周四见" };
    const history = [
      take(1, { text: "听写的一条。" }),
      take(2, { kind: "translate", text: "Ten o'clock.", output_language: "en" }),
      take(3, { kind: "ask", text: "**上午**十点。", outcome: { kind: "answered" } }),
      take(4, { kind: "ask", raw_text: "译成英文", text: "See you.", edit }),
    ];
    const backend = phone([mirror({ history })]);
    renderApp({ backend, initialScreen: "history" });
    const page = await screen.findByTestId("phone-history");
    const options = () =>
      within(page)
        .getAllByTestId("phone-history-kind")
        .map((b) => b.textContent);
    // This phone's own takes are dictations: it does not offer the two.
    await user.click(selectTrigger("筛选", page));
    expect(await screen.findByRole("option", { name: "已收藏" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "AI 助手" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(await within(page).findByRole("radio", { name: "MacBook Pro" }));
    expect(await within(page).findByText("听写的一条。")).toBeInTheDocument();
    expect(options()).toEqual(["翻译", "AI 助手", "AI 助手"]);
    await chooseOption(user, selectTrigger("筛选", page), "translate");
    await waitFor(() => {
      expect(options()).toEqual(["翻译"]);
    });
    await chooseOption(user, selectTrigger("筛选", page), "ask");
    await waitFor(() => {
      expect(options()).toEqual(["AI 助手", "AI 助手"]);
    });
    await user.click(within(page).getByText("上午十点。"));
    const answered = await screen.findByTestId("phone-mirror-entry");
    expect(within(answered).queryByText("已替换选中的文字")).toBeNull();
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(await screen.findByText("See you."));
    expect(await screen.findByText("已替换选中的文字")).toBeInTheDocument();
    // Back to this phone: the filter it does not have is off.
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(await screen.findByRole("radio", { name: "这部手机" }));
    await waitFor(() => {
      expect(selectTrigger("筛选", screen.getByTestId("phone-history"))).toHaveTextContent("全部");
    });
    backend.destroy();
  });

  it("regression: a computer's translation that failed says that the text is not a translation", async () => {
    const user = userEvent.setup();
    const failed = take(1, {
      kind: "translate",
      text: "十点开会。",
      refined: false,
      refine_failure: "failed",
      output_language: "en",
      outcome: { kind: "failed", reason: "translate: HTTP 500" },
    });
    const backend = phone([mirror({ history: [failed] })]);
    renderApp({ backend, initialScreen: "history" });
    const page = await screen.findByTestId("phone-history");
    await user.click(await within(page).findByRole("radio", { name: "MacBook Pro" }));
    await user.click(await within(page).findByText("十点开会。"));
    expect(await screen.findByTestId("phone-mirror-entry")).toHaveTextContent(
      "没有得到译文，未写入任何文字。",
    );
    backend.destroy();
  });

  it("a copy or a share of a computer's entry that fails says so", async () => {
    const user = userEvent.setup();
    const backend = phone();
    renderApp({ backend, initialScreen: "history" });
    await user.click(await screen.findByRole("radio", { name: "MacBook Pro" }));
    await user.click(await screen.findByText("电脑上说的话。"));
    const entry = await screen.findByTestId("phone-mirror-entry");
    vi.spyOn(backend, "pasteText").mockResolvedValueOnce({ kind: "failed", reason: "inject" });
    await user.click(within(entry).getByRole("button", { name: "复制" }));
    expect(await screen.findByText("复制失败")).toBeInTheDocument();
    vi.spyOn(backend, "pasteText").mockRejectedValueOnce(new Error("no clipboard"));
    await user.click(within(entry).getByRole("button", { name: "复制" }));
    await waitFor(() => {
      expect(screen.getAllByText("复制失败")).toHaveLength(2);
    });
    vi.spyOn(backend, "invoke").mockRejectedValueOnce(new Error("share: 没有可以分享的应用"));
    await user.click(within(entry).getByRole("button", { name: "分享" }));
    expect(await screen.findByText("出错了 · 没有可以分享的应用")).toBeInTheDocument();
    backend.destroy();
  });

  it("an entry the computer deletes while it is open says it is gone", async () => {
    const user = userEvent.setup();
    const backend = phone();
    renderApp({ backend, initialScreen: "history" });
    await user.click(await screen.findByRole("radio", { name: "MacBook Pro" }));
    await user.click(await screen.findByText("电脑上说的话。"));
    await screen.findByTestId("phone-mirror-entry");
    act(() => {
      const copy = mirror();
      backend.simulateMirror({
        ...copy,
        view: { ...copy.view, entries: 1 },
        history: copy.history.slice(1),
      });
    });
    expect(await screen.findByText("这条记录已删除。")).toBeInTheDocument();
    expect(screen.getByText("这条记录已被删除或清空。")).toBeInTheDocument();
    expect(screen.queryByTestId("phone-mirror-entry")).toBeNull();
    backend.destroy();
  });

  it("a copy that cannot be read shows no entry and no settings instead of waiting", async () => {
    const user = userEvent.setup();
    const backend = phone();
    vi.spyOn(backend, "mirrorHistoryEntry").mockRejectedValue(new Error("bad copy"));
    vi.spyOn(backend, "mirrorProfile").mockRejectedValue(new Error("bad copy"));
    renderApp({ backend, initialScreen: "history" });
    await user.click(await screen.findByRole("radio", { name: "MacBook Pro" }));
    await user.click(await screen.findByText("电脑上说的话。"));
    expect(await screen.findByText("这条记录已删除。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "返回" }));
    await user.click(await screen.findByTestId("tab-settings"));
    await user.click(await screen.findByTestId(`settings-computerSettings-${DESK}`));
    expect(await screen.findByText("尚未收到这台电脑的设置。")).toBeInTheDocument();
    backend.destroy();
  });
});

describe("a computer's settings on the phone", () => {
  it("设置 › 电脑 lists the computer and opens its settings, read-only", async () => {
    const user = userEvent.setup();
    const backend = phone();
    renderApp({ backend, initialScreen: "settings" });
    const row = await screen.findByTestId(`settings-computerSettings-${DESK}`);
    expect(row).toHaveTextContent("MacBook Pro 的设置");
    expect(row).toHaveTextContent("已同步 2 条");
    await user.click(row);
    const page = await screen.findByTestId("phone-computer-settings");
    expect(screen.getByRole("heading", { name: "电脑设置", level: 1 })).toBeInTheDocument();
    expect(
      within(page).getByText("MacBook Pro 的设置，在手机上只能查看；在电脑上修改后会同步到手机。"),
    ).toBeInTheDocument();
    expect(within(page).getByRole("region", { name: "外观" })).toHaveTextContent("跟随系统");
    expect(within(page).getByRole("region", { name: "个人词典" })).toHaveTextContent("Voltip");
    expect(within(page).getByRole("region", { name: "个人词典" })).toHaveTextContent(
      "听成：沃尔提普",
    );
    expect(within(page).getByRole("region", { name: "替换规则" })).toHaveTextContent("无");
    expect(within(page).queryByRole("button")).toBeNull();
    backend.destroy();
  });

  it("before any settings arrived the page says so", async () => {
    const user = userEvent.setup();
    const backend = phone([mirror({ profile: null })]);
    renderApp({ backend, initialScreen: "settings" });
    await user.click(await screen.findByTestId(`settings-computerSettings-${DESK}`));
    expect(await screen.findByText("尚未收到这台电脑的设置。")).toBeInTheDocument();
    backend.destroy();
  });

  it("reads the settings as set there: the system theme, polish off, no model chosen, and the lists", async () => {
    const user = userEvent.setup();
    const quiet: MirrorProfile = {
      ...mockMirrorProfile(undefined, {
        dictionary: [
          {
            id: "5c8d2e40-1a3b-4c5d-8e6f-7a8b9c0d1e2f",
            term: "Voltip",
            heard_as: [],
            enabled: true,
            source: { kind: "manual" },
            created_at_ms: 1,
            updated_at_ms: 1,
          },
        ],
        rules: [
          {
            id: "rule-1",
            name: "去掉语气词",
            kind: "literal",
            pattern: "嗯",
            replacement: "",
            case_sensitive: false,
            enabled: true,
            created_at_ms: 1,
            updated_at_ms: 1,
            source: { kind: "manual" },
            pending: false,
          },
        ],
        scenes: [
          {
            id: "builtin-chat",
            name: "Chat",
            builtin: "chat",
            enabled: true,
            match: { apps: [], title_contains: [] },
            overrides: {},
            created_at_ms: 1,
            updated_at_ms: 1,
          },
          {
            id: "scene-2",
            name: "写周报",
            enabled: true,
            match: { apps: [], title_contains: ["周报"] },
            overrides: {},
            created_at_ms: 1,
            updated_at_ms: 1,
          },
        ],
      }),
      follow_system_theme: true,
      asr_model: "",
      refine_enabled: false,
      refine_model: "",
    };
    delete quiet.llm_provider;
    const backend = phone([mirror({ profile: quiet })]);
    renderApp({ backend, initialScreen: "settings" });
    await user.click(await screen.findByTestId(`settings-computerSettings-${DESK}`));
    const page = await screen.findByTestId("phone-computer-settings");
    expect(fact(within(page).getByRole("region", { name: "外观" }), "主题")).toBe("跟随系统");
    expect(fact(within(page).getByRole("region", { name: "识别" }), "语音模型")).toBe(
      "内置服务 · —",
    );
    const polish = within(page).getByRole("region", { name: "AI 润色" });
    expect(fact(polish, "状态")).toBe("未开启");
    expect(fact(polish, "润色模型")).toBe("— · —");
    const dictionary = within(page).getByRole("region", { name: "个人词典" });
    expect(dictionary).toHaveTextContent("Voltip");
    expect(dictionary).not.toHaveTextContent("听成");
    expect(within(page).getByRole("region", { name: "替换规则" })).toHaveTextContent(
      "去掉语气词嗯 →",
    );
    const scenes = within(page).getByRole("region", { name: "场景" });
    expect(
      within(scenes)
        .getAllByRole("listitem")
        .map((i) => i.textContent),
    ).toEqual(["即时聊天", "写周报"]);
    expect(within(page).getByRole("region", { name: "自定义预设" })).toHaveTextContent("无");
    backend.destroy();
  });
});

describe("the state of a computer's AI polish", () => {
  // A computer with no polish service chosen sends no provider: 「已开启」 beside a model of 「— · —」.
  it("regression: on without a service, it says that it still has to be set up", async () => {
    const user = userEvent.setup();
    const profile = { ...mockMirrorProfile(), refine_enabled: true, refine_model: "" };
    delete profile.llm_provider;
    const backend = phone([mirror({ profile })]);
    renderApp({ backend, initialScreen: "settings" });
    await user.click(await screen.findByTestId(`settings-computerSettings-${DESK}`));
    const page = await screen.findByTestId("phone-computer-settings");
    const polish = within(page).getByRole("region", { name: "AI 润色" });
    expect(fact(polish, "状态")).toBe("待配置 · 仅识别尚未选择 AI 服务，直接写入识别原文");
    expect(fact(polish, "润色模型")).toBe("— · —");
    backend.destroy();
  });

  // Groq chosen on the computer without a key: its own pages say 「缺少密钥」 and paste the text as
  // recognised, while the phone said 「已开启」.
  it("regression: a polish whose service has no key says so instead of 已开启", async () => {
    const user = userEvent.setup();
    const open = async (profile: MirrorProfile) => {
      const backend = phone([mirror({ profile })]);
      const { unmount } = renderApp({ backend, initialScreen: "settings" });
      await user.click(await screen.findByTestId(`settings-computerSettings-${DESK}`));
      const page = await screen.findByTestId("phone-computer-settings");
      const polish = within(page).getByRole("region", { name: "AI 润色" });
      return {
        state: fact(polish, "状态"),
        model: fact(polish, "润色模型"),
        close: () => {
          unmount();
          backend.destroy();
        },
      };
    };
    const keyless: MirrorProfile = {
      ...mockMirrorProfile(),
      refine_enabled: true,
      llm_provider: "groq",
      refine_model: "openai/gpt-oss-120b",
      refine_issue: "key_missing",
    };
    const shown = await open(keyless);
    expect(shown.state).toBe("待配置 · 仅识别Groq：缺少密钥");
    expect(shown.model).toBe("Groq · openai/gpt-oss-120b");
    shown.close();
    // Off is the computer's choice, whatever its service lacks.
    const off = await open({ ...keyless, refine_enabled: false });
    expect(off.state).toBe("未开启");
    off.close();
    const ready = { ...keyless };
    delete ready.refine_issue;
    const on = await open(ready);
    expect(on.state).toBe("已开启");
    on.close();
  });
});

describe("the phone's other sync surfaces", () => {
  it("the computer's card says how its copy stands, and forgetting it says the copy goes", async () => {
    const user = userEvent.setup();
    const backend = phone();
    renderApp({ backend, initialScreen: "devices" });
    const card = await screen.findByTestId("device-card");
    expect(within(card).getByTestId("device-sync")).toHaveTextContent("已同步 2 条 · 刚刚");
    await user.click(within(card).getByRole("button", { name: "与 MacBook Pro 解除配对" }));
    expect(await screen.findByText(/这台电脑同步到手机的记录和设置也会删除/)).toBeInTheDocument();
    backend.destroy();
  });

  it("the phone's own entry too large to upload says so", async () => {
    const user = userEvent.setup();
    const own = take(7, { text: "很长的一条。" });
    const backend = phone([mirror()], [own]);
    renderApp({ backend, initialScreen: "history" });
    // The interface folds events only once its first state is in.
    const row = await screen.findByText("很长的一条。");
    act(() => {
      backend.simulateTooLarge([own.id]);
    });
    await user.click(row);
    expect(await screen.findByTestId("phone-entry-too-large")).toHaveTextContent(
      "这条记录太大，没有上传到电脑。",
    );
    backend.destroy();
  });
});
