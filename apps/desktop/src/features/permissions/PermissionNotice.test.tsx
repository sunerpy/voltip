import { type PermissionReport, defaultEngineSettings, translate } from "@voltip/shared";
import { MockBackend, desktopIdentity, sampleDevices } from "@voltip/shared/mock";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

const mac = () => ({ ...desktopIdentity(), platform: "macos" as const, name: "MacBook Pro" });

const macReport = (overrides: Partial<PermissionReport> = {}): PermissionReport => ({
  platform: "macos",
  microphone: "granted",
  accessibility: "granted",
  ...overrides,
});

describe("the home page's permission notice", () => {
  it("regression: an install that was used before opens no guide, so macOS asks for Accessibility on the home page and the notice leaves once granted", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      mock: { identity: mac(), permissions: macReport({ accessibility: "not_determined" }) },
    });
    expect(await screen.findByTestId("permission-notice")).toHaveTextContent(
      "Voltip 需要「辅助功能」权限，才能把识别结果写入其他应用",
    );
    expect(screen.getByText("还差一个系统权限")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "去授权" }));
    expect(backend.permissionRequests).toEqual(["accessibility"]);
    await waitFor(() => {
      expect(screen.queryByTestId("permission-notice")).not.toBeInTheDocument();
    });
  });

  it("regression: the Accessibility notice says the grant works at once, without a restart", async () => {
    // User feedback 2026-09-29: the notice said to restart Voltip after granting Accessibility,
    // yet it worked without one: the paste and the focused-field lookup ask the system on every
    // use, the notice leaves on the next poll, and a lone-key trigger that failed for the
    // permission is watched again once it is granted.
    renderApp({ mock: { identity: mac(), permissions: macReport({ accessibility: "denied" }) } });
    const notice = await screen.findByTestId("permission-notice");
    expect(notice).toHaveTextContent("开启后立即生效，无需重启 Voltip");
    expect(notice).not.toHaveTextContent("授予后需重启");
    const en = translate("en", "home.permission.accessibility");
    expect(en).toContain("no need to restart Voltip");
    expect(en).not.toMatch(/restart Voltip after/);
    // The setup guide's permission table says the same.
    for (const locale of ["zh-CN", "en"] as const) {
      const purpose = translate(locale, "onboarding.permission.row.accessibility.purpose");
      expect(purpose).not.toMatch(/重启|restart/);
    }
  });

  // The notice said that nothing could be recorded, and the card under it 「点击麦克风开始说话」, to
  // a screen reader 「可以开始听写」.
  it("regression: a denied microphone stops the page itself: its title, what a screen reader hears and the way out agree", async () => {
    const user = userEvent.setup();
    const { backend } = renderApp({
      mock: {
        identity: mac(),
        permissions: macReport({ microphone: "denied", accessibility: "denied" }),
      },
    });
    expect(
      await screen.findByRole("heading", { level: 2, name: "需要麦克风权限" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("home-readiness")).toHaveTextContent(/^需要麦克风权限$/);
    expect(screen.getByTestId("home-phase")).toHaveTextContent("麦克风权限已被拒绝");
    expect(screen.getByRole("button", { name: "开始录音" })).toBeDisabled();
    expect(screen.getByTestId("home-mic-caption")).toHaveTextContent("暂不可用");
    expect(screen.getByTestId("home-mic-state")).toHaveTextContent("不可用");
    // The notice above is about the other permission, and says nothing twice.
    expect(screen.getByTestId("permission-notice")).toHaveTextContent("辅助功能");
    const guide = within(screen.getByTestId("home-guide"));
    await user.click(guide.getByRole("button", { name: "打开系统设置" }));
    expect(backend.permissionRequests).toEqual(["microphone"]);
    await waitFor(() => {
      expect(screen.getByTestId("home-readiness")).toHaveTextContent(/^可以开始听写/);
    });
    expect(screen.getByRole("button", { name: "开始录音" })).toBeEnabled();
  });

  it("the card leads to the setup guide as well, and a missing service is said before the permission", async () => {
    const user = userEvent.setup();
    const permissions = macReport({ microphone: "denied" });
    const { unmount } = renderApp({ mock: { identity: mac(), permissions } });
    await screen.findByRole("heading", { level: 2, name: "需要麦克风权限" });
    expect(screen.queryByTestId("permission-notice")).toBeNull();
    await user.click(screen.getByRole("button", { name: "打开设置向导" }));
    expect(await screen.findByRole("heading", { name: "系统权限", level: 2 })).toBeInTheDocument();
    unmount();
    renderApp({
      mock: {
        identity: mac(),
        permissions,
        settings: { engines: { ...defaultEngineSettings(), asr_provider: "groq" } },
      },
    });
    await screen.findByRole("button", { name: "填写密钥" });
    // The system's answer comes after the page, which waits for the core.
    expect(await screen.findByTestId("permission-notice")).toHaveTextContent("麦克风权限已被拒绝");
  });

  it("stays away where nothing blocks: granted macOS, Windows, Linux", async () => {
    for (const permissions of [
      macReport(),
      { platform: "windows", microphone: "granted", accessibility: "not_applicable" },
      { platform: "linux", microphone: "not_applicable", accessibility: "not_applicable" },
    ] satisfies PermissionReport[]) {
      const backend = new MockBackend({
        devices: sampleDevices(1_758_700_000),
        now: () => 1_758_700_000_000,
        permissions,
      });
      const reads = vi.spyOn(backend, "permissionsStatus");
      const { unmount } = renderApp({ backend });
      expect(await screen.findByTestId("page-home")).toBeInTheDocument();
      await waitFor(() => {
        expect(reads).toHaveBeenCalled();
      });
      expect(screen.queryByTestId("permission-notice")).not.toBeInTheDocument();
      unmount();
    }
  });
});
