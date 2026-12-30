// 设置 › 连接 › 手机 (docs/frontend.md §4): the phones, the relay, 常开配对 and this computer's name.
import { MockBackend, sampleDevices } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

async function openDevices(backend = new MockBackend({ devices: sampleDevices(1_758_700_000) })) {
  renderApp({ path: "/settings/devices", backend });
  const pane = await screen.findByTestId("part-phones");
  // The link shows the part and gives it the focus once the core's state is there
  // (setting-anchor.ts); what a test focuses comes after that.
  await waitFor(() => {
    expect(pane).toHaveFocus();
  });
  return { backend, pane };
}

describe("Settings · 手机", () => {
  it("counts the phones and leads to their page", async () => {
    const user = userEvent.setup();
    const { pane } = await openDevices();
    expect(within(pane).getByTestId("devices-phones")).toHaveTextContent(/2/);
    await user.click(within(pane).getByTestId("devices-phones"));
    expect(await screen.findByTestId("page-devices")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
  });

  it("switches the relay and 常开配对, each with the state beside it", async () => {
    const user = userEvent.setup();
    const { backend, pane } = await openDevices();
    const relay = within(pane).getByTestId("devices-relay");
    // No relay in this build and none set: said once.
    expect(within(relay).getAllByText(/未配置/)).toHaveLength(1);
    act(() => {
      backend.simulateRelay({
        endpoint: "wss://relay.example.test",
        state: "connected",
        attempts: 0,
      });
    });
    expect(relay).toHaveTextContent("已连接");
    expect(relay).toHaveTextContent("wss://relay.example.test");
    const { relay_url } = backend.peek().settings;
    await user.click(within(relay).getByRole("switch", { name: "允许经中继连接" }));
    await waitFor(() => {
      expect(backend.peek().settings.relay_enabled).toBe(false);
    });
    expect(backend.peek().settings.relay_url).toEqual(relay_url);
    expect(relay).not.toHaveTextContent("已连接");
    expect(relay).toHaveTextContent("关闭中继后，手机无法与这台电脑配对或连接。");
    await user.click(within(pane).getByRole("switch", { name: "常开配对" }));
    await waitFor(() => {
      expect(backend.peek().settings.pairing_always_on).toBe(true);
    });
  });

  it("saves this computer's name on 保存 or Enter, takes typing back on Esc, and never sends an empty one", async () => {
    const user = userEvent.setup();
    const { backend, pane } = await openDevices();
    const before = backend.peek().identity?.name ?? "";
    expect(before).not.toBe("");
    const name = () => within(pane).getByRole("textbox", { name: "本机名称" });
    const save = () => within(pane).getByRole("button", { name: "保存" });
    expect(name()).toHaveValue(before);
    expect(save()).toBeDisabled();
    await user.clear(name());
    expect(save()).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(backend.peek().identity?.name).toBe(before);
    // Esc takes the typing back; the settings stay open. The next one closes them.
    await user.type(name(), "书房");
    await user.keyboard("{Escape}");
    expect(name()).toHaveValue(before);
    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();

    await user.clear(name());
    await user.type(name(), "  书房电脑 {Enter}");
    await waitFor(() => {
      expect(backend.peek().identity?.name).toBe("书房电脑");
    });
    expect(await screen.findByText("已更改本机名称")).toBeInTheDocument();
    await waitFor(() => {
      expect(name()).toHaveValue("书房电脑");
    });
    await user.type(name(), "2");
    await user.click(save());
    await waitFor(() => {
      expect(backend.peek().identity?.name).toBe("书房电脑2");
    });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
  });
});
