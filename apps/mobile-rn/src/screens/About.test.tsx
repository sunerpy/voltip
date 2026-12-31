// Updates on the phone (docs/dictation.md §20.9), apps/mobile's About tests on this app: Google Play
// updates what it installed; any other install asks GitHub and opens the newer release's APK. The
// Tauri phone app had this up to 0.0.49; this app has it again from the version after 0.0.50.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import {
  MOCK_AVAILABLE_VERSION,
  MOCK_CURRENT_VERSION,
  MOCK_UPDATE_NOTES,
} from "@voltip/shared/mock";

import type { SaveQrCode } from "../backend/qr-code";
import { openTab, renderApp } from "../test/render";
import { sampleContent, withWhatsNew } from "../test/whats-new";
import { appTheme } from "../theme/themes";
import { toneColor } from "../ui/kit";

async function openAbout() {
  await openTab("settings");
  await fireEvent.press(await screen.findByTestId("settings-group-about"));
  return screen.findByTestId("phone-update");
}

describe("updates on the phone", () => {
  it("an install from outside Google Play checks GitHub, opens the new version's APK and follows 自动检查更新", async () => {
    const { backend } = await renderApp();
    const card = await openAbout();
    expect(within(card).getByText("软件更新")).toBeOnTheScreen();
    expect(within(card).getByText(/检查更新时会查询 GitHub 上的最新发布/)).toBeOnTheScreen();
    expect(within(card).getByTestId("phone-update-status")).toHaveTextContent("尚未检查更新");
    expect(within(card).queryByTestId("phone-update-download")).toBeNull();
    await fireEvent.press(within(card).getByTestId("phone-update-check"));
    await waitFor(() => {
      expect(within(card).getByTestId("phone-update-status")).toHaveTextContent(
        `有新版本 ${MOCK_AVAILABLE_VERSION} · 当前 ${MOCK_CURRENT_VERSION}`,
      );
    });
    await fireEvent.press(within(card).getByTestId("phone-update-notes"));
    expect(await within(card).findByText(MOCK_UPDATE_NOTES)).toBeOnTheScreen();
    await fireEvent.press(within(card).getByTestId("phone-update-download"));
    expect(backend.updatePagesOpened).toEqual([MOCK_AVAILABLE_VERSION]);
    expect(within(card).getByText(/Android 只接受与当前版本签名相同的安装包/)).toBeOnTheScreen();
    // 自动检查更新 is the shared `auto_update` setting, off by default as on the desktop.
    expect(within(card).getByTestId("phone-update-auto")).not.toBeChecked();
    await fireEvent.press(within(card).getByTestId("phone-update-auto"));
    await waitFor(() => {
      expect(within(card).getByTestId("phone-update-auto")).toBeChecked();
    });
    expect(backend.peek().settings.auto_update).toBe(true);
  });

  it("the update line says where a check ended, with the desktop's lamp for it", async () => {
    const { backend } = await renderApp();
    const card = await openAbout();
    const status = () => within(card).getByTestId("phone-update-status");
    const lamp = (tone: Parameters<typeof toneColor>[1]) => {
      expect(within(card).getByTestId("phone-update-status-lamp")).toHaveStyle({
        backgroundColor: toneColor(appTheme("light"), tone),
      });
    };
    lamp("idle");
    await act(async () => {
      backend.simulateUpdate({ state: "checking" });
    });
    expect(status()).toHaveTextContent("正在检查更新…");
    lamp("accent");
    expect(within(card).getByTestId("phone-update-check")).toBeDisabled();
    await act(async () => {
      backend.simulateUpdate({ state: "up_to_date", version: "0.0.1", checked_at: 1_790_000_000 });
    });
    expect(status()).toHaveTextContent(/^已是最新 · 0\.0\.1 · 检查于 /);
    lamp("ok");
    await act(async () => {
      backend.simulateUpdate({ state: "failed", message: "update: 无法连接 GitHub" });
    });
    // The machine prefix goes; the lamp turns the danger colour.
    expect(status()).toHaveTextContent("更新失败 · 无法连接 GitHub");
    lamp("danger");
  });

  it("an install from Google Play is updated by Play: the card opens the listing and checks nothing", async () => {
    const { backend } = await renderApp({
      mock: { update: { state: "store", version: MOCK_CURRENT_VERSION } },
    });
    const card = await openAbout();
    expect(within(card).getByText("由 Google Play 更新")).toBeOnTheScreen();
    expect(within(card).getByText(/Google Play 会自动更新它/)).toBeOnTheScreen();
    expect(within(card).queryByTestId("phone-update-check")).toBeNull();
    expect(within(card).queryByTestId("phone-update-auto")).toBeNull();
    await fireEvent.press(within(card).getByText("在 Google Play 中打开"));
    expect(backend.updatePagesOpened).toEqual(["store"]);
    expect(backend.peek().update).toEqual({ state: "store", version: MOCK_CURRENT_VERSION });
  });
});

describe("关于", () => {
  it("says a newer version during the download steps, and shows no update card in a build without updates", async () => {
    const { backend } = await renderApp();
    const card = await openAbout();
    for (const update of [
      { state: "downloading" as const, version: "9.9.9", received: 1 },
      { state: "ready" as const, version: "9.9.9" },
      { state: "installing" as const, version: "9.9.9" },
    ]) {
      await act(async () => {
        backend.simulateUpdate(update);
        await Promise.resolve();
      });
      expect(within(card).getByTestId("phone-update-status")).toHaveTextContent(
        `有新版本 9.9.9 · 当前 ${MOCK_CURRENT_VERSION}`,
      );
    }
    await act(async () => {
      backend.simulateUpdate({ state: "disabled" });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByTestId("phone-update")).toBeNull();
    });
  });

  it("opens the source and the releases", async () => {
    const { backend } = await renderApp();
    await openAbout();
    const page = within(screen.getByTestId("phone-about"));
    await fireEvent.press(page.getByText("源代码"));
    await fireEvent.press(page.getByText("发布版本"));
    await waitFor(() => {
      expect(backend.linksOpened).toEqual(["source", "releases"]);
    });
  });

  // One failure a test: each says so in a toast, and toasts wait their turn.
  it.each([
    ["opening the source", "源代码", "projectLinkOpen", new Error("没有浏览器"), /没有浏览器/],
    ["opening the privacy policy", "隐私政策", "guideOpen", "打不开", /打不开/],
    ["the update check", "检查更新", "invoke", new Error("检查失败"), /检查失败/],
  ] as const)("says why %s did not go through", async (_what, button, method, error, shown) => {
    const { backend } = await renderApp();
    await openAbout();
    jest.spyOn(backend, method).mockRejectedValueOnce(error);
    await fireEvent.press(within(screen.getByTestId("phone-about")).getByText(button));
    expect(await screen.findByText(shown)).toBeOnTheScreen();
  });
});

// docs/dictation.md §40: what the app shows by itself now and then, here whenever the user wants it.
// Nothing opened from here counts as an automatic prompt.
describe("关于 · 新功能介绍, 支持 Voltip, 公众号 FirLab", () => {
  const about = async () => {
    await openTab("settings");
    await fireEvent.press(await screen.findByTestId("settings-group-about"));
    return screen.findByTestId("phone-about");
  };

  it("新功能介绍 lists the phone's last versions, goes where an item leads and writes nothing", async () => {
    const { backend } = await renderApp({ wrapper: withWhatsNew() });
    const invoke = jest.spyOn(backend, "invoke");
    await about();
    await fireEvent.press(screen.getByTestId("about-whats-new"));
    const dialog = within(await screen.findByTestId("whats-new"));
    expect(dialog.getByText("新功能介绍")).toBeOnTheScreen();
    expect(dialog.getByTestId("whats-new-page")).toHaveTextContent("1 / 4");
    expect(dialog.queryByTestId("whats-new-later")).toBeNull();
    await fireEvent.press(dialog.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(screen.queryByTestId("whats-new")).toBeNull();
    });
    await fireEvent.press(screen.getByTestId("about-whats-new"));
    await fireEvent.press(await screen.findByTestId("whats-new-notes"));
    expect(backend.releasePagesOpened).toEqual(["0.4.3"]);
    await fireEvent.press(screen.getByTestId("whats-new-go"));
    expect(await screen.findByTestId("phone-history")).toBeOnTheScreen();
    expect(invoke.mock.calls.filter(([name]) => name === "prompt_shown")).toEqual([]);
  });

  it("新功能介绍 shows the phone's items of the bundled lists", async () => {
    await renderApp();
    await about();
    await fireEvent.press(screen.getByTestId("about-whats-new"));
    const dialog = within(await screen.findByTestId("whats-new"));
    expect(dialog.getByTestId("whats-new-page")).toHaveTextContent("1 / 1");
    expect(dialog.getByTestId("whats-new-item-phoneWhatsNew")).toBeOnTheScreen();
    expect(dialog.getByText(/也可以在「设置 › 关于与更新」里再看/)).toBeOnTheScreen();
    expect(dialog.queryByTestId("whats-new-item-whatsNew")).toBeNull();
  });

  it("新功能介绍 says when the last versions have nothing to introduce, and opens the notes of a page", async () => {
    // Lists of their own: the bundle has items to introduce.
    const { backend } = await renderApp({ wrapper: withWhatsNew(sampleContent([])) });
    await about();
    await fireEvent.press(screen.getByTestId("about-whats-new"));
    const sheet = within(await screen.findByTestId("whats-new-compact-sheet"));
    expect(sheet.getByTestId("whats-new-empty")).toHaveTextContent(
      "最近的版本没有需要介绍的新功能。",
    );
    expect(sheet.queryByTestId("whats-new-notes")).toBeNull();
    await fireEvent.press(sheet.getByTestId("whats-new-done"));
    await waitFor(() => {
      expect(screen.queryByTestId("whats-new-compact-sheet")).toBeNull();
    });
    expect(backend.releasePagesOpened).toEqual([]);
  });

  it("支持 Voltip opens the project's page, and thanks once it did", async () => {
    const { backend } = await renderApp();
    const page = within(await about());
    expect(page.getByText("支持 Voltip")).toBeOnTheScreen();
    expect(page.getByText("在 GitHub 上为 Voltip 点 Star，让更多人看到它。")).toBeOnTheScreen();
    expect(page.queryByTestId("about-star-thanks")).toBeNull();
    await fireEvent.press(page.getByTestId("about-star"));
    expect(await page.findByTestId("about-star-thanks")).toHaveTextContent("感谢你的支持");
    expect(backend.linksOpened).toEqual(["source"]);
    expect(backend.peek().prompts?.star_opened).toBe(true);
  });

  it("公众号 FirLab copies the name and saves the code, each saying how it went", async () => {
    const save = jest.fn<ReturnType<SaveQrCode>, []>(() => Promise.resolve("saved"));
    const { backend } = await renderApp({ saveQrCode: save });
    const page = within(await about());
    expect(page.getByText("公众号 FirLab")).toBeOnTheScreen();
    expect(page.getByTestId("about-wechat-copy")).toHaveTextContent(/复制名称$/);
    await fireEvent.press(page.getByTestId("about-wechat-copy"));
    expect(await screen.findByText("已复制“FirLab”，请在微信中搜索")).toBeOnTheScreen();
    expect(backend.phoneClipboard).toBe("FirLab");
    expect(page.getByTestId("about-wechat-save")).toHaveTextContent(/保存二维码$/);
    await fireEvent.press(page.getByTestId("about-wechat-save"));
    expect(await screen.findByText("二维码已保存到相册")).toBeOnTheScreen();
    save.mockRejectedValueOnce(new Error("no gallery"));
    await fireEvent.press(page.getByTestId("about-wechat-save"));
    expect(await screen.findByText("无法保存二维码")).toBeOnTheScreen();
    expect(backend.peek().prompts?.wechat_followed).toBe(false);
  });

  it("公众号 FirLab has no 保存二维码 without a way to save it, in English too", async () => {
    await renderApp({ language: "en-US" });
    await openTab("settings");
    await fireEvent.press(await screen.findByTestId("settings-group-about"));
    const page = within(await screen.findByTestId("phone-about"));
    expect(page.getByText("Official Account FirLab")).toBeOnTheScreen();
    expect(page.getByTestId("about-wechat-copy")).toHaveTextContent(/Copy name$/);
    expect(page.queryByTestId("about-wechat-save")).toBeNull();
  });
});
