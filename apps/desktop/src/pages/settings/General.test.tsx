import { LOCALE_SETTINGS, createTranslator, localeLabel, resolveLocale, zhT } from "@voltip/shared";
import {
  MOCK_AVAILABLE_VERSION,
  MOCK_UPDATE_CHECK_MS,
  MOCK_UPDATE_TICK_MS,
  MOCK_UPDATE_TICKS,
  MockBackend,
  desktopIdentity,
} from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";
import { downloadProgress, updateStatusLine } from "./General";

describe("Settings · 通用与外观 / 关于与更新", () => {
  it("regression: the setup guide opens from here once the first start is behind", async () => {
    const user = userEvent.setup();
    renderApp({ path: "/settings/general" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(within(dialog).getByText("设置向导")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "打开向导" }));
    expect(await screen.findByRole("heading", { name: "系统权限", level: 2 })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "设置" })).not.toBeInTheDocument();
  });

  it("regression: the language segmented control writes settings_set_locale for every option", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/general" });
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(
      within(dialog).getByRole("heading", { name: "通用与外观", level: 2 }),
    ).toBeInTheDocument();
    const group = within(dialog).getByRole("radiogroup", { name: "界面语言" });
    // PR #301: the settings control has only 60% of a row. New endonyms must be able to wrap.
    expect(group).toHaveClass("max-w-full", "flex-wrap");
    const choices = within(group).getAllByRole("radio");
    expect(choices.map((choice) => choice.textContent)).toEqual(
      LOCALE_SETTINGS.map((locale) => localeLabel(locale, zhT.t)),
    );
    // Visit every language, ending back on the first option (Follow system).
    const [system, ...languages] = LOCALE_SETTINGS;
    const order = [...languages, system];
    const before = backend.log.length;
    for (const locale of order) {
      const { t } = createTranslator(resolveLocale(backend.peek().settings.locale, "zh-CN"));
      const choice = within(group).getByRole("radio", { name: localeLabel(locale, t) });
      await user.click(choice);
      await waitFor(() => expect(backend.peek().settings.locale).toBe(locale));
      expect(choice).toBeChecked();
    }
    // Each click is one settings event from the core; nothing else fires.
    const events = backend.log.slice(before);
    expect(events.map((e) => e.type)).toEqual(order.map(() => "settings"));
    expect(events.map((e) => (e.type === "settings" ? e.locale : ""))).toEqual(order);
  });

  it("regression: the auto-update toggle writes settings_set_auto_update and reflects the core", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/about" });
    await screen.findByRole("dialog", { name: "设置" });
    const toggle = screen.getByRole("switch", { name: "自动更新" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await user.click(toggle);
    await waitFor(() => {
      expect(backend.peek().settings.auto_update).toBe(true);
    });
    expect(screen.getByRole("switch", { name: "自动更新" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(screen.getByRole("switch", { name: "自动更新" }));
    await waitFor(() => {
      expect(backend.peek().settings.auto_update).toBe(false);
    });
    // A core that already has it on renders it on.
    const { unmount } = renderApp({
      path: "/settings/about",
      backend: new MockBackend({ settings: { auto_update: true } }),
    });
    expect((await screen.findAllByRole("switch", { name: "自动更新" })).at(-1)).toHaveAttribute(
      "aria-checked",
      "true",
    );
    unmount();
  });

  it("regression: 检查更新 → 立即更新 → downloading → 重启并更新 → installing renders every updater state", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    try {
      const { backend } = renderApp({ path: "/settings/about" });
      await screen.findByRole("dialog", { name: "设置" });
      const status = () => screen.getByTestId("update-status");
      expect(status()).toHaveTextContent("尚未检查更新");
      await user.click(screen.getByRole("button", { name: "检查更新" }));
      await waitFor(() => {
        expect(backend.peek().update.state).toBe("checking");
      });
      expect(status()).toHaveTextContent("正在检查更新…");
      expect(screen.getByRole("button", { name: "检查中…" })).toBeDisabled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_UPDATE_CHECK_MS);
      });
      expect(status()).toHaveTextContent(`有新版本 ${MOCK_AVAILABLE_VERSION} · 当前 0.0.1`);
      expect(screen.queryByRole("button", { name: "检查更新" })).toBeNull();
      // The row opens the update dialog with the notes; its 立即更新 starts the download.
      await user.click(screen.getByRole("button", { name: "查看新版本" }));
      const dialog = screen.getByRole("dialog", { name: `发现新版本 ${MOCK_AVAILABLE_VERSION}` });
      await user.click(within(dialog).getByRole("button", { name: "立即更新" }));
      await waitFor(() => {
        expect(backend.peek().update.state).toBe("downloading");
      });
      expect(status()).toHaveTextContent(`正在下载 ${MOCK_AVAILABLE_VERSION} · 33%`);
      await user.click(screen.getByRole("button", { name: "后台下载" }));
      expect(screen.queryByRole("button", { name: "立即更新" })).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MOCK_UPDATE_TICK_MS * MOCK_UPDATE_TICKS);
      });
      expect(backend.peek().update.state).toBe("ready");
      expect(status()).toHaveTextContent(`${MOCK_AVAILABLE_VERSION} 已下载 · 重启后生效`);
      await user.click(screen.getByRole("button", { name: "重启并更新" }));
      await waitFor(() => {
        expect(backend.peek().update.state).toBe("installing");
      });
      expect(status()).toHaveTextContent(`正在安装 ${MOCK_AVAILABLE_VERSION}…`);
      expect(screen.getByRole("button", { name: "检查更新" })).toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders the up-to-date, failed and disabled states, in 关于与更新 only", async () => {
    const { backend } = renderApp({
      path: "/settings/about",
      backend: new MockBackend({ update: { state: "disabled" } }),
    });
    await screen.findByRole("dialog", { name: "设置" });
    expect(screen.getByTestId("update-status")).toHaveTextContent("此版本未配置更新源");
    expect(screen.getByRole("button", { name: "检查更新" })).toBeDisabled();
    act(() => {
      backend.simulateUpdate({ state: "failed", message: "offline" });
    });
    expect(screen.getByTestId("update-status")).toHaveTextContent("更新失败 · offline");
    expect(screen.getByRole("button", { name: "检查更新" })).toBeEnabled();
    act(() => {
      backend.simulateUpdate({
        state: "up_to_date",
        version: "0.0.1",
        checked_at: 1_758_700_000,
      });
    });
    expect(screen.getByTestId("update-status")).toHaveTextContent(/已是最新 · 0\.0\.1 · 检查于 /);
    // The updates have one place: 通用与外观, which held them too, does not repeat them.
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: /通用与外观/ }));
    expect(screen.queryByTestId("update-status")).toBeNull();
    expect(screen.queryByRole("switch", { name: "自动更新" })).toBeNull();
    expect(screen.queryByRole("button", { name: "检查更新" })).toBeNull();
  });

  it("updateStatusLine and downloadProgress cover every state in both locales", () => {
    const en = createTranslator("en").t;
    const at = () => "2026-09-25";
    expect(downloadProgress(12, 48)).toBe("25%");
    expect(downloadProgress(1_048_576 * 2.5, undefined)).toBe("2.5 MB");
    expect(downloadProgress(5, 0)).toBe("0.0 MB");
    expect(updateStatusLine({ state: "idle" }, zhT.t, at)).toEqual({
      text: "尚未检查更新",
      tone: "idle",
    });
    expect(updateStatusLine({ state: "checking" }, en, at).text).toBe("Checking for updates…");
    expect(
      updateStatusLine({ state: "up_to_date", version: "1", checked_at: 0 }, en, at).text,
    ).toBe("Up to date · 1 · checked 2026-09-25");
    expect(updateStatusLine({ state: "available", version: "2", current: "1" }, en, at).text).toBe(
      "Version 2 available · current 1",
    );
    expect(
      updateStatusLine({ state: "downloading", version: "2", received: 5, total: 10 }, en, at).text,
    ).toBe("Downloading 2 · 50%");
    expect(updateStatusLine({ state: "ready", version: "2" }, en, at)).toEqual({
      text: "2 downloaded · applies after a restart",
      tone: "ok",
    });
    expect(updateStatusLine({ state: "installing", version: "2" }, en, at).text).toBe(
      "Installing 2…",
    );
    expect(updateStatusLine({ state: "failed", message: "x" }, en, at)).toEqual({
      text: "Update failed · x",
      tone: "danger",
    });
    expect(updateStatusLine({ state: "disabled" }, en, at).text).toBe(
      "This build has no update source",
    );
  });
});

describe("Startup and close", () => {
  it("regression: closing the window and starting at login are independent device choices", async () => {
    // Linux 0.3.3 feedback 4398c645. Only a user's own choice creates a login item.
    const user = userEvent.setup();
    const { backend } = renderApp({ path: "/settings/general" });
    const login = await screen.findByRole("switch", { name: "登录时启动 Voltip" });
    expect(login).not.toBeChecked();
    expect(screen.queryByRole("switch", { name: "启动时隐藏主窗口" })).toBeNull();
    await user.click(login);
    const quiet = await screen.findByRole("switch", { name: "启动时隐藏主窗口" });
    expect(quiet).toBeChecked();
    await user.click(quiet);
    await user.click(screen.getByRole("radio", { name: "退出应用" }));
    expect(await backend.desktopStartup()).toMatchObject({ background: false, login: "visible" });
    await user.click(login);
    expect(await backend.desktopStartup()).toMatchObject({ background: false, login: "off" });
  });
});

it("explains launcher-only recovery before hiding, with a separate choice to quit now", async () => {
  const user = userEvent.setup();
  const { backend } = renderApp({
    path: "/settings/general",
    mock: {
      identity: { ...desktopIdentity(), platform: "linux" },
      startup: { background: false, login: "off", recovery: "launcher", launcher_confirmed: false },
    },
  });
  await user.click(await screen.findByRole("radio", { name: "后台运行" }));
  const ask = await screen.findByRole("button", { name: "知道了，允许隐藏" });
  expect(await backend.desktopStartup()).toMatchObject({ background: false });
  await user.click(ask);
  await waitFor(() => expect(screen.getByRole("radio", { name: "后台运行" })).toBeChecked());
  expect(await backend.desktopStartup()).toMatchObject({
    background: true,
    launcher_confirmed: true,
  });
  const save = vi.spyOn(backend, "desktopStartup");
  await user.click(screen.getByRole("button", { name: "退出 Voltip" }));
  expect(save).not.toHaveBeenCalledWith({ kind: "quit" });
  const proceed = within(
    await screen.findByRole("dialog", { name: "要退出 Voltip 吗？" }),
  ).getByRole("button", { name: "退出 Voltip" });
  await user.click(proceed);
  await waitFor(() => expect(save).toHaveBeenCalledWith({ kind: "quit" }));
});
it("keeps login visible when recovery is unavailable and rolls back a rejected request", async () => {
  const user = userEvent.setup();
  const { backend } = renderApp({
    path: "/settings/general",
    mock: { identity: { ...desktopIdentity(), platform: "linux" } },
  });
  const toggle = await screen.findByRole("switch", { name: "登录时启动 Voltip" });
  await user.click(toggle);
  expect(await screen.findByRole("switch", { name: "启动时隐藏主窗口" })).toBeDisabled();
  vi.spyOn(backend, "desktopStartup").mockRejectedValueOnce(new Error("registration"));
  await user.click(toggle);
  expect(await screen.findByRole("alert")).toHaveTextContent("更改没有保存");
  expect(toggle).toBeChecked();
});
it("does not offer Windows or Linux startup actions on macOS", async () => {
  const { backend } = renderApp({
    path: "/settings/general",
    mock: { identity: { ...desktopIdentity(), platform: "macos" } },
  });
  expect(await screen.findByText("设置向导")).toBeInTheDocument();
  expect(await backend.desktopStartup()).toBeNull();
  expect(screen.queryByRole("switch", { name: "登录时启动 Voltip" })).toBeNull();
});
