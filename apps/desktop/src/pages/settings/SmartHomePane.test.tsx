import { createTranslator, zhT } from "@voltip/shared";
import { MOCK_HOME_NAMES, MOCK_HOME_VERSION, MOCK_HOME_PROBE_MS } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PROBE_WAIT_MS } from "@voltip/ui";
import { MockBackend } from "../../test/mock";
import { renderApp } from "../../test/render";
import { NAMES_WAIT_MS, homeNamesText, homeProbeText } from "./SmartHomePane";

const URL = "http://192.168.1.20:8123";
const NOW = 1_758_700_000_000;

/** A desktop whose Home Assistant is set up: the address saved, a token in the keychain. */
function setUp(options: ConstructorParameters<typeof MockBackend>[0] = {}) {
  return new MockBackend({
    now: () => NOW,
    ...options,
    settings: { home: { url: URL }, ...options.settings },
    home: { tokenSaved: true, ...options.home },
  });
}

describe("Settings · 智能家居 (docs/dictation.md section 36)", () => {
  it("regression: the address, the pipeline and the token are checked as the core checks them, saved tidy, the token kept out of view, and the names sync after the save", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/smart_home" });
    const pane = await screen.findByTestId("smart-home-pane");
    const dialog = screen.getByRole("dialog", { name: "设置" });
    expect(within(dialog).getByRole("tab", { name: "连接", selected: true })).toBeVisible();
    expect(within(dialog).getByTestId("settings-heading")).toHaveTextContent("智能家居");
    expect(within(pane).getByTestId("smart-home-names-status")).toHaveTextContent(
      "保存地址和令牌后自动同步",
    );
    expect(within(pane).getByTestId("smart-home-sync")).toBeDisabled();
    expect(within(pane).getByTestId("smart-home-token")).toHaveAttribute("placeholder", "未设置");
    const url = within(pane).getByTestId("smart-home-url");
    await user.type(url, "http://ha.example.com:8123");
    await user.click(within(pane).getByTestId("smart-home-save"));
    expect(
      await within(pane).findByText(
        "只有局域网 IP 地址和 localhost 可以使用 http，其他地址请使用 https",
      ),
    ).toBeInTheDocument();
    await user.clear(url);
    await user.type(url, " http://192.168.1.20:8123/ ");
    await user.type(within(pane).getByTestId("smart-home-pipeline"), "two words");
    expect(
      await within(pane).findByText("管线 ID 无效：最多 64 个字符，不含空格"),
    ).toBeInTheDocument();
    await user.clear(within(pane).getByTestId("smart-home-pipeline"));
    await user.type(within(pane).getByTestId("smart-home-pipeline"), " 01hx ");
    await user.type(within(pane).getByTestId("smart-home-token"), "eyJ abc");
    expect(
      await within(pane).findByText("令牌无效：请粘贴 Home Assistant 中创建的长期访问令牌"),
    ).toBeInTheDocument();
    expect(backend.peek().settings.home).toEqual({});
    await user.clear(within(pane).getByTestId("smart-home-token"));
    await user.type(within(pane).getByTestId("smart-home-token"), "eyJ.token");
    await user.click(within(pane).getByTestId("smart-home-save"));
    await waitFor(() => {
      expect(backend.peek().settings.home).toEqual({ url: URL, pipeline: "01hx" });
    });
    expect(backend.savedHomeToken()).toBe("eyJ.token");
    expect(await screen.findByText("智能家居设置已保存")).toBeInTheDocument();
    const token = within(pane).getByTestId("smart-home-token");
    await waitFor(() => {
      expect(token).toHaveValue("");
    });
    expect(token).toHaveAttribute("placeholder", "已保存，输入新令牌可替换");
    expect(url).toHaveValue(URL);
    expect(document.body.textContent).not.toContain("eyJ.token");
    expect(JSON.stringify(backend.peek())).not.toContain("eyJ.token");
    // The core syncs the names after the save.
    await waitFor(() => {
      expect(within(pane).getByTestId("smart-home-names-status")).toHaveTextContent(
        `${MOCK_HOME_NAMES} 个名称`,
      );
    });
    expect(within(pane).getByTestId("smart-home-sync")).toBeEnabled();
    // 还原 puts the saved values back; 清除令牌 removes the token.
    await user.type(url, "x");
    await user.click(within(pane).getByRole("button", { name: "还原" }));
    expect(url).toHaveValue(URL);
    await user.click(within(pane).getByTestId("smart-home-token-clear"));
    await waitFor(() => {
      expect(backend.savedHomeToken()).toBeUndefined();
    });
    expect(await screen.findByText("Home Assistant 令牌已清除")).toBeInTheDocument();
    expect(within(pane).queryByTestId("smart-home-token-clear")).toBeNull();
    expect(within(pane).getByTestId("smart-home-sync")).toBeDisabled();
  });

  it("regression: 保存 with only white space in the token field keeps the saved token, and a typed token goes trimmed", async () => {
    const user = userEvent.setup();
    const backend = setUp();
    renderApp({ path: "/settings/smart_home", backend });
    const pane = await screen.findByTestId("smart-home-pane");
    const token = within(pane).getByTestId("smart-home-token");
    // The form reads a blank token as "keep the saved one"; the core reads a blank one it is sent
    // as "remove it", so the form must send none.
    await user.type(token, "   ");
    await user.click(within(pane).getByTestId("smart-home-save"));
    expect(await screen.findByText("智能家居设置已保存")).toBeInTheDocument();
    expect(backend.savedHomeToken()).toBe("saved");
    expect(backend.peek().home.token_saved).toBe(true);
    await user.type(token, "  eyJ.typed  ");
    await user.click(within(pane).getByTestId("smart-home-save"));
    await waitFor(() => {
      expect(backend.savedHomeToken()).toBe("eyJ.typed");
    });
  });

  it("测试连接 sends the form's values and says what Home Assistant answered, or why not with what the client saw", async () => {
    const user = userEvent.setup();
    const backend = setUp();
    renderApp({ path: "/settings/smart_home", backend });
    const pane = await screen.findByTestId("smart-home-pane");
    const probe = within(pane).getByTestId("smart-home-probe");
    await user.click(within(pane).getByTestId("smart-home-test"));
    expect(probe).toHaveTextContent("正在连接…");
    expect(within(pane).getByTestId("smart-home-test")).toBeDisabled();
    await waitFor(() => {
      expect(probe).toHaveTextContent(
        `已连接 · Home Assistant ${MOCK_HOME_VERSION} · ${MOCK_HOME_PROBE_MS} ms`,
      );
    });
    // The saved values stood in for the blank fields; nothing was saved by the test.
    expect(backend.homeProbes).toEqual([{ url: URL, pipeline: null }]);
    backend.setHome({ probe: { failure: "auth", detail: "auth_invalid" } });
    await user.type(within(pane).getByTestId("smart-home-token"), "draft-token");
    await user.click(within(pane).getByTestId("smart-home-test"));
    await waitFor(() => {
      expect(probe).toHaveTextContent("未能连接：Home Assistant 拒绝了令牌：auth_invalid");
    });
    expect(backend.savedHomeToken()).toBe("saved");
    // What the core refuses before any request comes back at once.
    await user.clear(within(pane).getByTestId("smart-home-url"));
    await user.type(within(pane).getByTestId("smart-home-url"), "http://ha.example.com");
    await user.click(within(pane).getByTestId("smart-home-test"));
    await waitFor(() => {
      expect(probe).toHaveTextContent(
        "未能连接：只有局域网 IP 地址和 localhost 可以使用 http，其他地址请使用 https",
      );
    });
    expect(backend.homeProbes).toHaveLength(2);
  });

  it("测试连接 that no answer reaches in time reads as timed out; one the shell refuses as not available here", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
      const backend = setUp();
      const invoke = backend.invoke.bind(backend);
      let answer: "none" | "reject" = "none";
      vi.spyOn(backend, "invoke").mockImplementation((name, ...args) => {
        if (name !== "home_probe") return invoke(name, ...args);
        return answer === "none" ? Promise.resolve() : Promise.reject(new Error("unknown command"));
      });
      renderApp({ path: "/settings/smart_home", backend });
      const pane = await screen.findByTestId("smart-home-pane");
      const probe = within(pane).getByTestId("smart-home-probe");
      await user.click(within(pane).getByTestId("smart-home-test"));
      expect(probe).toHaveTextContent("正在连接…");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PROBE_WAIT_MS);
      });
      expect(probe).toHaveTextContent("未能连接：Home Assistant 没有及时回应");
      answer = "reject";
      await user.click(within(pane).getByTestId("smart-home-test"));
      await waitFor(() => {
        expect(probe).toHaveTextContent("未能连接：此设备不能连接 Home Assistant");
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("立即同步 reads the names again and waits for the answer; a failed sync says why and keeps the names of the last one", async () => {
    const user = userEvent.setup();
    const backend = setUp();
    renderApp({ path: "/settings/smart_home", backend });
    const pane = await screen.findByTestId("smart-home-pane");
    const status = within(pane).getByTestId("smart-home-names-status");
    expect(status).toHaveTextContent(`${MOCK_HOME_NAMES} 个名称`);
    expect(within(pane).queryByTestId("smart-home-names-error")).toBeNull();
    backend.setHome({ names: "auth" });
    const sync = within(pane).getByTestId("smart-home-sync");
    await user.click(sync);
    expect(sync).toHaveTextContent("正在同步…");
    expect(sync).toBeDisabled();
    expect(await within(pane).findByTestId("smart-home-names-error")).toHaveTextContent(
      "上次同步失败：Home Assistant 拒绝了令牌",
    );
    expect(status).toHaveTextContent(`${MOCK_HOME_NAMES} 个名称`);
    expect(sync).toHaveTextContent("立即同步");
    expect(sync).toBeEnabled();
  });

  it("立即同步 gives up waiting after its deadline, and says why the shell refused it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
      const backend = setUp();
      const invoke = backend.invoke.bind(backend);
      let answer: "none" | "reject" = "none";
      vi.spyOn(backend, "invoke").mockImplementation((name, ...args) => {
        if (name !== "home_sync_names") return invoke(name, ...args);
        return answer === "none" ? Promise.resolve() : Promise.reject(new Error("unknown command"));
      });
      renderApp({ path: "/settings/smart_home", backend });
      const pane = await screen.findByTestId("smart-home-pane");
      const sync = within(pane).getByTestId("smart-home-sync");
      await user.click(sync);
      expect(sync).toBeDisabled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(NAMES_WAIT_MS);
      });
      expect(sync).toBeEnabled();
      answer = "reject";
      await user.click(sync);
      expect(await screen.findByText(/unknown command/)).toBeInTheDocument();
      expect(sync).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the shortcut row shows the home chord and opens the 快捷键 page; the notes say where the names help and where the answer shows with the pill off", async () => {
    const user = userEvent.setup();
    renderApp({
      path: "/settings/smart_home",
      backend: setUp({ settings: { home: { url: URL }, home_hotkey: "Ctrl+Alt+H" } }),
    });
    const pane = await screen.findByTestId("smart-home-pane");
    const notes = within(pane).getByTestId("smart-home-notes");
    expect(notes).toHaveTextContent("名称只对接收术语表的识别服务起作用");
    expect(notes).toHaveTextContent("本地模型不接收术语表");
    expect(notes).toHaveTextContent("悬浮窗关闭时，Home Assistant 的回答只显示在首页的状态行中。");
    const shortcut = within(pane).getByTestId("smart-home-shortcut");
    expect(shortcut).toHaveTextContent(/Ctrl\s*Alt\s*H/);
    await user.click(within(shortcut).getByRole("button", { name: "设置快捷键" }));
    expect(await screen.findByTestId("home-hotkey-recorder")).toBeInTheDocument();
    // None set: the row says so.
    renderApp({ path: "/settings/smart_home" });
    const panes = await screen.findAllByTestId("smart-home-shortcut");
    expect(panes.at(-1)).toHaveTextContent("未设置");
  });

  it("regression: the English interface names the fields, the problems and the answers in English", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/settings/smart_home", systemLanguage: "en-US" });
    const pane = await screen.findByTestId("smart-home-pane");
    expect(within(pane).getByText("Long-lived access token")).toBeInTheDocument();
    await user.type(within(pane).getByTestId("smart-home-url"), "ftp://192.168.1.20");
    await user.click(within(pane).getByTestId("smart-home-save"));
    expect(
      await within(pane).findByText("Only http and https addresses are supported"),
    ).toBeInTheDocument();
    await user.clear(within(pane).getByTestId("smart-home-url"));
    await user.click(within(pane).getByTestId("smart-home-test"));
    await waitFor(() => {
      expect(within(pane).getByTestId("smart-home-probe")).toHaveTextContent(
        "Could not connect: Enter the address",
      );
    });
  });

  it("regression: the token's help advises a user without administrator rights that can only log in from the local network", async () => {
    // Code review 2026-11-29: docs/threat-model.md and docs/dictation.md §36.4 said the pane
    // advises Home Assistant's 「只能从本地网络登录」; its help named the non-administrator user only.
    renderApp({ path: "/settings/smart_home" });
    const pane = await screen.findByTestId("smart-home-pane");
    expect(within(pane).getByText(/非管理员用户/)).toHaveTextContent(
      "在局域网中连接时，为这个用户打开「只能从本地网络登录」",
    );
  });

  it("regression: in English the help names Home Assistant's setting and the pane calls the overlay the overlay", async () => {
    // Code review 2026-11-29: the English pane said "the floating pill", a name no setting has
    // (Settings › Appearance calls it the overlay), and its token help left out the local login.
    renderApp({ path: "/settings/smart_home", systemLanguage: "en-US" });
    const pane = await screen.findByTestId("smart-home-pane");
    expect(within(pane).getByText(/without administrator rights/)).toHaveTextContent(
      "when Voltip connects over your local network, also turn on “Can only log in from the local network” for that user",
    );
    expect(pane).toHaveTextContent("and the overlay shows the answer");
    expect(within(pane).getByTestId("smart-home-notes")).toHaveTextContent(
      "With the overlay off, Home Assistant's answers show only in the status line on the home page.",
    );
    expect(pane).not.toHaveTextContent(/floating pill/i);
  });

  it("names what 测试连接 found and where the name sync stands, every case", () => {
    const { t } = zhT;
    expect(homeProbeText({ result: "ok", latency_ms: 40 }, t)).toEqual({
      tone: "ok",
      text: "已连接 · 40 ms",
    });
    expect(homeProbeText({ result: "ok" }, t).text).toBe("已连接 · 0 ms");
    expect(homeProbeText({ result: "failed", reason: "token_missing" }, t)).toEqual({
      tone: "danger",
      text: "未能连接：请填写令牌",
    });
    // A failure without its reason reads as an answer that could not be read.
    expect(homeProbeText({ result: "failed" }, t).text).toBe(
      "未能连接：Home Assistant 的回应无法识别",
    );
    expect(
      homeProbeText(
        { result: "failed", reason: "tls", detail: "handshake" },
        createTranslator("en").t,
      ).text,
    ).toBe(
      "Could not connect: The TLS connection failed: the certificate is not trusted or not for this address: handshake",
    );
    const status = { token_saved: true, names_count: 3 };
    expect(homeNamesText(status, false, t, "zh-CN")).toEqual({ text: "保存地址和令牌后自动同步" });
    expect(homeNamesText({ ...status, error: "timeout" }, true, t, "zh-CN")).toEqual({
      text: "尚未同步",
      error: "上次同步失败：Home Assistant 没有及时回应",
    });
    expect(
      homeNamesText(
        { ...status, names_count: 1, synced_at_ms: NOW },
        true,
        createTranslator("en").t,
        "en",
      ).text,
    ).toMatch(/^1 name · synced /);
  });
});
