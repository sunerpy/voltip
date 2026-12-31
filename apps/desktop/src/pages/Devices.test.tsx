import {
  MOCK_CONNECTIVITY_MS,
  MOCK_PUBLIC_KEYS,
  MockBackend,
  sampleDevices,
} from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../test/render";

/** Fixed pixel panel sizes and two-fixed-column grids broke the 1440 / 1920 px windows (Windows
 *  test 2026-09-24); `max-w-[…]` / `min-w-[…]` caps stay allowed (the root is `max-w-(--desktop-page-width)`). */
const FIXED_SIZE = /(?:^|\s)w-\[\d+px\]|(?:^|\s)h-\[604px\]|grid-cols-\[[^\]]*\d+px_\d+px[^\]]*\]/;

/** Allow-list: the QR code placeholder keeps the QR's 168 px module size while the session is
 *  being created ; the rendered QrCode itself sizes through its SVG attributes. */
function isAllowedFixedSize(el: Element): boolean {
  return el.getAttribute("aria-label") === "正在生成二维码";
}

function fixedSizeOffenders(root: HTMLElement): string[] {
  return [...root.querySelectorAll("*")]
    .filter((el) => !isAllowedFixedSize(el))
    .map((el) => el.getAttribute("class") ?? "")
    .filter((cls) => FIXED_SIZE.test(cls));
}

function mount(options: { devices?: ReturnType<typeof sampleDevices> } = {}) {
  const backend = new MockBackend({
    devices: options.devices ?? sampleDevices(Math.floor(Date.now() / 1000)),
  });
  return renderApp({ path: "/devices", backend });
}

/** 设置 › 连接, where the phones' page leads for the relay and 常开配对: opened from the page
 *  (`from`, a 「在设置中更改」), or with Ctrl+, while the page only says the relay is on. */
async function deviceSettings(user: ReturnType<typeof userEvent.setup>, from?: HTMLElement) {
  if (from !== undefined) {
    await user.click(within(from).getByRole("button", { name: "在设置中更改" }));
  } else {
    await user.keyboard("{Control>},{/Control}");
    await user.click(screen.getByRole("tab", { name: "连接" }));
  }
  return screen.findByTestId("part-phones");
}

/** 开始配对 of the pairing panel; the empty device list has one of its own. */
const startButton = async () =>
  within(await screen.findByTestId("pairing-panel")).getByRole("button", { name: /^开始配对/ });

describe("Devices page", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // With no phone paired nothing on the page said where the app comes from, and the empty list
  // pointed at a QR code that was not there yet.
  it("regression: without a phone the page says where to install the app, what to press on it, and starts the pairing from the list too", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount({ devices: [] });
    const steps = within(await screen.findByTestId("pairing-steps")).getAllByRole("listitem");
    expect(steps).toHaveLength(3);
    const [install, open, scan] = steps as [HTMLElement, HTMLElement, HTMLElement];
    expect(install).toHaveTextContent("在手机上安装 Voltip");
    const code = within(install).getByRole("img", { name: "手机应用下载页的二维码" });
    expect(code).toHaveAttribute("width", "120");
    await user.click(within(install).getByRole("button", { name: "打开下载页" }));
    expect(backend.guidesOpened).toEqual([{ page: "phone", locale: "zh-CN" }]);
    expect(open).toHaveTextContent("打开手机上的 Voltip，点「连接电脑」");
    expect(within(scan).getByRole("button", { name: /^开始配对/ })).toBeEnabled();
    const list = screen.getByTestId("paired-devices");
    expect(list).toHaveTextContent("尚未配对手机");
    expect(list).not.toHaveTextContent("上方二维码");
    await user.click(within(list).getByRole("button", { name: "开始配对" }));
    expect(screen.getByTestId("pairing-panel")).toHaveAttribute("data-phase", "creating_session");
    // While a code is on screen the list points at it.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(within(list).queryByRole("button", { name: "开始配对" })).toBeNull();
    expect(list).toHaveTextContent("用手机扫描上方的二维码");
  });

  it("a page with a phone keeps the short introduction and still opens the install page", async () => {
    mount();
    await screen.findByText("Pixel 8 · Android");
    const panel = screen.getByTestId("pairing-panel");
    expect(within(panel).queryByTestId("pairing-steps")).toBeNull();
    expect(within(panel).getByRole("button", { name: "打开下载页" })).toBeInTheDocument();
  });

  // The right column was a level meter with its scale, the audio format, a table of six rows, the
  // cipher suite and four limits marked × like errors; the operation on top was lost beside them.
  it("regression: the connection panel holds the phone microphone in one line and the check; privacy and limits are folded away", async () => {
    mount();
    const panel = await screen.findByTestId("live-panel");
    await within(panel).findByText("Pixel 8 在线 · 在手机上按住「按住说话」");
    expect(within(panel).queryByRole("meter")).toBeNull();
    expect(panel.textContent).not.toMatch(/dBFS|Opus/);
    const about = screen.getByTestId("devices-privacy");
    expect(about.tagName).toBe("DETAILS");
    expect(about).not.toHaveAttribute("open");
    expect(within(about).getByText("隐私与限制")).toBeInTheDocument();
    expect(about.textContent).toContain("Noise XX · X25519 · ChaCha20-Poly1305");
    expect(about.textContent).toContain("手机不是输入法");
    expect(about.textContent).not.toContain("×");
    expect(panel.parentElement).not.toContainElement(about);
  });

  it("regression: a code says how long it lasts once", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    mount();
    await user.click(await startButton());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300);
    });
    const panel = screen.getByTestId("pairing-panel");
    expect(panel.textContent?.match(/01:59/g)).toHaveLength(1);
    expect(panel).toHaveTextContent("剩余 01:59");
    expect(panel).not.toHaveTextContent(/有效期|120 秒/);
  });

  // At a font size of 18 px the two buttons ran out of a column of 68 px, and 「..」 stood after them.
  it("regression: the column of a phone's actions is as wide as they are", async () => {
    mount();
    await screen.findByText("Pixel 8 · Android");
    const [forget] = screen.getAllByRole("button", { name: "解除配对" });
    expect(forget?.closest("td")).toHaveStyle({ width: "1%" });
    expect(forget?.closest("td")?.style.maxWidth).toBe("");
  });

  // 「忘记」, 「忘记设备」 and 「解除配对」 were one operation, with a dustbin for its icon.
  it("regression: ending a pairing is called 解除配对 everywhere", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    mount();
    await screen.findByText("Pixel 8 · Android");
    const [first] = screen.getAllByRole("button", { name: "解除配对" });
    expect(first?.querySelector("svg")).toHaveAttribute("data-icon", "unlink");
    await user.click(first as HTMLElement);
    const dialog = screen.getByRole("dialog", { name: "与「Pixel 8」解除配对？" });
    await user.click(within(dialog).getByRole("button", { name: "解除配对" }));
    expect(await screen.findByText("已与 Pixel 8 解除配对")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("忘记");
  });

  it("regression: devices is fluid (no fixed-width panels)", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    mount();
    const page = await screen.findByTestId("page-devices");
    expect(page).toHaveClass("mx-auto", "w-full", "max-w-(--desktop-page-width)", "p-6");
    // The device list now gets the full width. The connection details below
    // it can still split into two columns as the container, and font, allow.
    const paired = await screen.findByTestId("paired-devices");
    const connection = screen.getByTestId("pairing-connect");
    expect(paired.parentElement).toBe(page);
    expect(paired.nextElementSibling).toBe(connection);
    expect(connection.parentElement).toBe(page);
    expect(within(connection).getByTestId("devices-privacy").querySelector(".grid")).toHaveClass(
      "grid-cols-1",
      "@min-[56rem]:grid-cols-2",
    );
    expect(fixedSizeOffenders(page)).toEqual([]);
    // The pairing panel's QR / code / countdown state and the key-exchange state are fluid too.
    await user.click(await startButton());
    expect(fixedSizeOffenders(page)).toEqual([]);
    expect(page.querySelector('[aria-label="正在生成二维码"]')).toHaveClass("w-[168px]");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.getByRole("img", { name: "配对二维码" })).toBeInTheDocument();
    expect(fixedSizeOffenders(page)).toEqual([]);
  });

  it("regression: last seen and state are as wide as their text, and a cut device name reads whole on hover", async () => {
    // The 1440 px English check (plan 1.2): 「14 minutes ago」 and 「Online · direct」 (the state's
    // text then) were cut in 76 and 92 px columns.
    mount();
    const table = await screen.findByRole("table", { name: "已配对设备" });
    const header = (name: string) =>
      within(table)
        .getAllByRole("columnheader")
        .find((h) => h.textContent === name);
    expect(header("最近在线")).toHaveAttribute("style", "width: 1%;");
    expect(header("状态")).toHaveAttribute("style", "width: 1%;");
    expect(await within(table).findByText("Pixel 8 · Android")).toHaveAttribute(
      "title",
      "Pixel 8 · Android",
    );
  });

  it("renders the device table with the design's columns and readouts", async () => {
    mount();
    const table = await screen.findByRole("table", { name: "已配对设备" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    // 同步 (docs/dictation.md §20.8, M7 design 2026-10-02): the switch per phone.
    expect(headers).toEqual(["设备", "最近在线", "状态", "同步", ""]);
    // The table exists before `core_state` resolves (empty placeholder); wait for the first row.
    expect(await within(table).findByText("Pixel 8 · Android")).toBeInTheDocument();
    expect(within(table).getByText("在线")).toBeInTheDocument();
    expect(within(table).getByText("离线")).toBeInTheDocument();
    expect(within(table).getByText("3 分钟前")).toBeInTheDocument();
    expect(screen.getByText("2 台已配对 · 1 在线")).toBeInTheDocument();
    expect(screen.getByText("Pixel 8 在线 · 在手机上按住「按住说话」")).toBeInTheDocument();
    expect(screen.getByText("手机与电脑之间传输的内容")).toBeInTheDocument();
    expect(screen.getByText("使用限制")).toBeInTheDocument();
  });

  it("regression: the transfer panel lists the synced history and the phone's uploads, and no longer says the history stays here", async () => {
    // 2026-10-02 (docs/dictation.md §20.8): the panel said 「历史记录、词典、规则和设置只保存在这台
    // 电脑上」 while a phone with Sync on received them.
    mount();
    await screen.findByText("手机与电脑之间传输的内容");
    // The rows are in the page while it is folded: the webview's own find opens it.
    const rows = within(screen.getByTestId("devices-privacy"))
      .getAllByRole("listitem", { hidden: true })
      .map((r) => r.textContent ?? "")
      .slice(0, 6);
    expect(rows).toEqual([
      "文本消息：手机 ⇄ 电脑 · 端到端加密",
      "手机录音：手机 → 电脑 · Opus 音频 · 端到端加密",
      "识别结果：电脑 → 手机 · 端到端加密",
      "历史记录与设置：电脑 → 手机 · 端到端加密 · 手机上只读",
      "手机识别的记录：手机 → 电脑 · 端到端加密 · 上传副本",
      "解除配对：手机 ⇄ 电脑 · 两边都删除记录",
    ]);
    expect(
      screen.getByText(/历史记录和设置只同步到开启「同步」的手机，在手机上只能查看。/),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("只保存在这台电脑上");
  });

  it("each phone has a sync switch; a sixth phone's stays off, and forgetting an offline phone says its copy stays", async () => {
    // docs/dictation.md §20.8 (M7 design, user decisions 2026-10-02).
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const now = Math.floor(Date.now() / 1000);
    const [pixel, laptop] = sampleDevices(now);
    if (pixel === undefined || laptop === undefined) throw new Error("sample devices");
    const { backend } = mount({ devices: [pixel, laptop] });
    const table = await screen.findByRole("table", { name: "已配对设备" });
    const toggle = await within(table).findByRole("switch", { name: "与 Pixel 8 同步记录" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(within(table).queryByRole("switch", { name: "与 MacBook Pro 同步记录" })).toBeNull();
    expect(screen.getByTestId("devices-sync-note")).toHaveTextContent(
      "关闭后，手机上这台电脑的记录会被删除。",
    );
    await user.click(toggle);
    await waitFor(() => {
      expect(within(table).getByRole("switch", { name: "与 Pixel 8 同步记录" })).toHaveAttribute(
        "aria-checked",
        "false",
      );
    });
    expect(backend.peek().devices.find((d) => d.device.name === "Pixel 8")?.device.sync_gen).toBe(
      1,
    );

    // Five other phones sync: the sixth's switch cannot be turned on, and the note says why.
    backend.destroy();
    const others = Array.from({ length: 5 }, (_, i) => ({
      ...pixel,
      device: { ...pixel.device, name: `手机${i}`, public_key: `${i}`.repeat(64) },
    }));
    const offline = {
      ...pixel,
      device: { ...pixel.device, sync: false },
      connection: { state: "offline" as const },
    };
    mount({ devices: [offline, ...others] });
    const crowded = (await screen.findAllByRole("table", { name: "已配对设备" })).at(-1);
    if (crowded === undefined) throw new Error("table");
    const sixth = await within(crowded).findByRole("switch", { name: "与 Pixel 8 同步记录" });
    expect(sixth).toBeDisabled();
    expect(sixth.closest("[data-testid=device-sync]")).toHaveAttribute(
      "title",
      "最多与 5 部手机同步",
    );
    expect(screen.getAllByTestId("devices-sync-note").at(-1)).toHaveTextContent(
      "最多与 5 部手机同步",
    );
    // Forgetting the offline phone: its copy of this computer stays until it forgets the computer.
    const row = within(crowded).getByText("Pixel 8 · Android").closest("tr");
    if (row === null) throw new Error("row");
    await user.click(within(row).getByRole("button", { name: "解除配对" }));
    expect(
      await screen.findByText(/这部手机现在不在线，它上面这台电脑的记录不会删除/),
    ).toBeInTheDocument();
  });

  it("regression: the phone microphone panel follows a phone's take — its name, the timer, the meter, the result — and nothing on the page is marked not wired", async () => {
    const { backend } = mount();
    const panel = await screen.findByTestId("live-panel");
    await within(panel).findByText("Pixel 8 在线 · 在手机上按住「按住说话」");
    expect(within(panel).queryByRole("meter")).toBeNull();
    act(() => {
      backend.simulatePhoneTake("Pixel 8");
    });
    expect(panel).toHaveAttribute("data-remote", "Pixel 8");
    expect(await within(panel).findByText(/^Pixel 8 · 正在录音 00:0\d$/)).toBeInTheDocument();
    // The meter shows the phone's audio while it records (the shell feeds its levels).
    await waitFor(() => {
      expect(
        Number(
          within(panel)
            .getByRole("meter", { name: "来自手机的声音强度" })
            .getAttribute("aria-valuenow"),
        ),
      ).toBeGreaterThan(0);
    });
    act(() => {
      backend.simulatePhoneTakeStop();
    });
    expect(await within(panel).findByText("Pixel 8 · 正在识别")).toBeInTheDocument();
    expect(
      await within(panel).findByText(/^Pixel 8 · 已写入 \d+ 字$/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    // Opus used to be promised for a later phase; the phone streams it now (docs/dictation.md §20),
    // so the list of what travels names it and only the placeholder wording is banned.
    expect(document.body.textContent).not.toMatch(/尚未接入|计划|第二阶段/);
    expect(screen.queryByTestId("deferred-badge")).toBeNull();
    // The channel carries text, the phone's audio and the recognised text, and since 2026-10-02
    // the synced history (see the regression test on the transfer panel below).
    const travels = screen.getByTestId("devices-privacy");
    for (const what of ["手机录音", "识别结果", "解除配对", "两边都删除记录"])
      expect(travels).toHaveTextContent(what);
    mount({ devices: [] });
    expect((await screen.findAllByText("当前没有手机在线")).length).toBeGreaterThan(0);
  });

  it("regression: the pairing footer says how devices connect and shows the relay's real state; no self-check chips that probe nothing", async () => {
    mount();
    const footer = await screen.findByTestId("pairing-connect");
    expect(footer).toHaveTextContent(
      "使用二维码或 6 位验证码配对；之后两台设备经中继连接，中继只转发加密数据。网络中断或切换后会自动重新连接。",
    );
    expect(within(footer).getByText(/^中继 · /)).toBeInTheDocument();
    expect(screen.queryByTestId("self-check")).toBeNull();
    expect(document.body.textContent).not.toMatch(/mDNS|防火墙规则|AP 客户端隔离/);
  });

  it("regression: the connection check reports the relay and each phone's channel, and nothing of a LAN", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount();
    const check = await screen.findByTestId("connectivity");
    expect(within(check).queryByRole("list")).toBeNull();
    await user.click(within(check).getByRole("button", { name: "开始自检" }));
    expect(within(check).getByRole("button", { name: "自检中…" })).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOCK_CONNECTIVITY_MS);
    });
    expect(within(check).queryByTestId("connectivity-lan")).toBeNull();
    expect(within(check).getByTestId("connectivity-relay")).toHaveTextContent("未配置中继");
    const peers = within(check).getAllByTestId("connectivity-peer");
    expect(peers.map((p) => p.textContent)).toEqual([
      "Pixel 8 · 在线 · 加密往返 61 ms",
      "MacBook Pro · 离线",
    ]);
    expect(check.textContent).not.toMatch(/局域网|47831/);
    expect(within(check).getByRole("button", { name: "重新自检" })).toBeEnabled();
    expect(backend.peek().connectivity.report?.peers).toHaveLength(2);
  });

  it("walks the full pairing flow: start → code + QR + countdown → verification → confirm → trusted → device online", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount({ devices: [] });
    expect(await screen.findByText("尚未配对手机")).toBeInTheDocument();
    await user.click(await startButton());
    expect(screen.getByTestId("pairing-panel")).toHaveAttribute("data-phase", "creating_session");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.getByTestId("pairing-panel")).toHaveAttribute("data-phase", "waiting_for_peer");
    expect(screen.getByTestId("pairing-code")).toHaveTextContent(/^\d{3} \d{3}$/);
    expect(screen.getByRole("img", { name: "配对二维码" })).toBeInTheDocument();
    expect(screen.getByTestId("pairing-countdown")).toHaveTextContent("剩余 02:00");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(13_000);
    });
    expect(screen.getByTestId("pairing-countdown")).toHaveTextContent("剩余 01:47");

    act(() => {
      backend.simulatePeerJoined();
    });
    expect(screen.getByText(/已加入，正在建立加密连接/)).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(screen.getByTestId("pairing-panel")).toHaveAttribute(
      "data-phase",
      "awaiting_verification",
    );
    expect(screen.getByRole("list", { name: "安全码" }).children).toHaveLength(4);
    expect(screen.getByText("Pixel 8")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "确认配对" }));
    expect(screen.getByRole("button", { name: "等待对方确认…" })).toBeDisabled();
    act(() => {
      backend.simulatePeerConfirmed();
    });
    expect(screen.getByTestId("pairing-panel")).toHaveAttribute("data-phase", "trusted");
    expect(screen.getAllByText("已信任 · Pixel 8").length).toBeGreaterThan(0);
    const table = screen.getByRole("table", { name: "已配对设备" });
    expect(within(table).getByText("在线")).toBeInTheDocument();
    expect(screen.getByText("1 台已配对 · 1 在线")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "完成" }));
    expect(screen.getByTestId("pairing-panel")).toHaveAttribute("data-phase", "idle");
  });

  it("regression: a phone that scanned the QR code needs no click here, and the panel says so (issue #193)", async () => {
    // The phone's user confirmed, nobody clicked on the computer, and the pairing ran out.
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount({ devices: [] });
    await user.click(await startButton());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.getByText(/扫到这个二维码的手机无需在这里确认即可配对/)).toBeInTheDocument();
    act(() => {
      backend.simulatePeerJoined(undefined, true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const panel = screen.getByTestId("pairing-panel");
    expect(panel).toHaveAttribute("data-phase", "awaiting_verification");
    expect(
      within(panel).getByText(/已扫码。在手机上点「确认并信任」即完成配对/),
    ).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "确认配对" })).toBeNull();
    expect(within(panel).getByText("等待手机确认…")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "拒绝" })).toBeEnabled();
    act(() => {
      backend.simulatePeerConfirmed();
    });
    expect(panel).toHaveAttribute("data-phase", "trusted");
  });

  it("regression: countdown reaching zero shows the expired state with a 重新生成 action that restarts", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    mount({ devices: [] });
    await user.click(await startButton());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300 + 119_000);
    });
    expect(screen.getByTestId("pairing-countdown")).toHaveTextContent("剩余 00:01");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByTestId("pairing-panel")).toHaveAttribute("data-phase", "expired");
    expect(screen.queryByTestId("pairing-countdown")).toBeNull();
    expect(screen.getAllByText("已过期").length).toBeGreaterThan(0);
    expect(screen.getByRole("img", { name: "配对二维码" })).toHaveClass("opacity-40");
    await user.click(screen.getByRole("button", { name: /^重新生成/ }));
    expect(screen.getByTestId("pairing-panel")).toHaveAttribute("data-phase", "creating_session");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.getByTestId("pairing-panel")).toHaveAttribute("data-phase", "waiting_for_peer");
  });

  it("regression: Ctrl R starts a code when idle, regenerates a shown one and never interrupts a handshake", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount({ devices: [] });
    await screen.findByText("尚未配对手机");
    const panel = () => screen.getByTestId("pairing-panel");
    // With the shell's shortcut footer gone (board 01, 0.1.1) the buttons the key presses show it.
    expect(
      within(within(panel()).getByRole("button", { name: /^开始配对/ })).getByLabelText("Ctrl R"),
    ).toBeInTheDocument();
    await user.keyboard("{Control>}r{/Control}");
    expect(panel()).toHaveAttribute("data-phase", "creating_session");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(panel()).toHaveAttribute("data-phase", "waiting_for_peer");
    expect(
      within(screen.getByRole("button", { name: /^重新生成二维码/ })).getByLabelText("Ctrl R"),
    ).toBeInTheDocument();
    const code = screen.getByTestId("pairing-code").textContent;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await user.keyboard("{Control>}r{/Control}");
    expect(panel()).toHaveAttribute("data-phase", "creating_session");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.getByTestId("pairing-countdown")).toHaveTextContent("剩余 02:00");
    expect(screen.getByTestId("pairing-code").textContent).not.toBe(code);
    act(() => {
      backend.simulatePeerJoined();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(panel()).toHaveAttribute("data-phase", "awaiting_verification");
    await user.keyboard("{Control>}r{/Control}");
    expect(panel()).toHaveAttribute("data-phase", "awaiting_verification");
  });

  it("regression: rejection ends the session and the peer's rejection is reflected too", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount({ devices: [] });
    await user.click(await startButton());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    act(() => {
      backend.simulatePeerJoined();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    await user.click(screen.getByRole("button", { name: "拒绝" }));
    expect(screen.getByText("配对已被拒绝，本次配对已取消。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^重新开始/ }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByText(/配对失败 · 已取消/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^重新开始/ }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    act(() => {
      backend.simulatePeerLeft();
    });
    expect(screen.getAllByText(/对方设备已离开/).length).toBeGreaterThan(0);
  });

  it("copies the link and fingerprint while waiting", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mount({ devices: [] });
    await user.click(await startButton());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await user.click(screen.getByRole("button", { name: "复制链接" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^voltip:\/\/pair/));
    expect(await screen.findByText("已复制配对链接")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "复制指纹" }));
    expect(writeText).toHaveBeenCalledWith("A7:C4:19:8E · 3D:F2:61:09");
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("denied")) },
      configurable: true,
    });
    await user.click(screen.getByRole("button", { name: "复制链接" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法访问剪贴板 · 未复制");
  });

  it("regression: an identity change raises a banner, marks the row and never auto-trusts; forgetting clears it", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount();
    await screen.findByRole("table", { name: "已配对设备" });
    act(() => {
      backend.simulateIdentityChanged(MOCK_PUBLIC_KEYS.phone, "FF:00:11:22 · 33:44:55:66");
    });
    const banner = await screen.findByText("「Pixel 8」出示了不同的身份密钥");
    expect(banner).toBeInTheDocument();
    expect(screen.getByText(/本次出示的是 FF:00:11:22 · 33:44:55:66/)).toBeInTheDocument();
    expect(
      within(screen.getByRole("table", { name: "已配对设备" })).getByText("身份已变化"),
    ).toBeInTheDocument();
    expect(
      backend.peek().devices.find((d) => d.device.public_key === MOCK_PUBLIC_KEYS.phone)?.device
        .fingerprint,
    ).toBe("5B:0F:E2:91 · C3:7A:0D:44");
    await user.click(screen.getByRole("button", { name: "稍后处理" }));
    expect(screen.queryByText("「Pixel 8」出示了不同的身份密钥")).toBeNull();
    act(() => {
      backend.simulateIdentityChanged(MOCK_PUBLIC_KEYS.laptop, "AA:BB");
    });
    await user.click(await screen.findByTestId("identity-unpair"));
    await user.click(
      screen.getByRole("dialog").querySelector("button[data-variant='danger']") as HTMLElement,
    );
    await waitFor(() => {
      expect(
        backend.peek().devices.some((d) => d.device.public_key === MOCK_PUBLIC_KEYS.laptop),
      ).toBe(false);
    });
    expect(await screen.findByText("已与 MacBook Pro 解除配对")).toBeInTheDocument();
  });

  it("below the relay's minimum version the page says which version it needs and pairing waits for the update (docs/pairing.md 「最低版本」)", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount();
    await screen.findByRole("table", { name: "已配对设备" });
    expect(screen.queryByTestId("devices-too-old")).toBeNull();
    const invoke = vi.spyOn(backend, "invoke");
    act(() => {
      backend.simulateRelay({
        state: "reconnecting",
        attempts: 1,
        last_failure: { kind: "too_old", min_version: "0.2.0", at: 1 },
      });
    });
    const banner = await screen.findByTestId("devices-too-old");
    expect(banner).toHaveTextContent("需要更新才能连接手机");
    expect(banner).toHaveTextContent("中继现在要求 Voltip 0.2.0 或更高版本，这台电脑是 0.0.1。");
    const panel = screen.getByTestId("pairing-panel");
    expect(within(panel).getByTestId("pairing-too-old")).toHaveTextContent("无法创建配对");
    expect(panel).toHaveTextContent("错误代码：client_too_old · 最低 0.2.0");
    expect(panel).toHaveTextContent("中继 · 需要更新");
    expect(within(panel).queryByRole("button", { name: /^开始配对/ })).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "立即更新" }));
    expect(invoke).toHaveBeenCalledWith("update_check");
    expect(await screen.findByTestId("update-dialog")).toBeInTheDocument();

    // The relay lowered its minimum: connected again, pairing is back.
    act(() => {
      backend.simulateRelay({ state: "connected", attempts: 0, last_failure: undefined });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("devices-too-old")).toBeNull();
    });
    expect(screen.queryByTestId("pairing-too-old")).toBeNull();
  });

  it("regression: relay reconnecting shows a readout with the attempt count; the relay toggle drives settings", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount();
    await screen.findByRole("table", { name: "已配对设备" });
    act(() => {
      backend.simulateRelay({
        endpoint: "wss://relay.example.test",
        state: "reconnecting",
        attempts: 3,
      });
    });
    expect((await screen.findAllByText("中继 · 重连中 · 第 3 次")).length).toBeGreaterThan(0);
    act(() => {
      backend.simulateRelay({ state: "connected", attempts: 0 });
    });
    expect((await screen.findAllByText("中继 · 已连接")).length).toBeGreaterThan(0);
    // The page itself has no second switch (docs/frontend.md §4).
    expect(screen.queryByRole("switch", { name: /中继/ })).toBeNull();
    const settings = await deviceSettings(user);
    await user.click(within(settings).getByRole("switch", { name: /允许经中继连接/ }));
    await waitFor(() => {
      expect(backend.peek().settings.relay_enabled).toBe(false);
    });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(screen.getAllByText("中继 · 未配置").length).toBeGreaterThan(0);
  });

  it("regression: only the relay connects phones (docs/pairing.md 「只走中继」): no LAN switch or note, and switching the relay off says phones cannot connect", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount();
    await screen.findByRole("table", { name: "已配对设备" });
    expect(screen.queryByRole("switch", { name: /局域网发现/ })).toBeNull();
    await user.click(await startButton());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.queryByTestId("pairing-lan-note")).toBeNull();
    expect(screen.queryByTestId("devices-relay-off-note")).toBeNull();
    const settings = await deviceSettings(user);
    await user.click(within(settings).getByRole("switch", { name: /允许经中继连接/ }));
    await waitFor(() => {
      expect(backend.peek().settings.relay_enabled).toBe(false);
    });
    await user.keyboard("{Escape}");
    const note = screen.getByTestId("devices-relay-off-note");
    expect(note).toHaveTextContent("关闭中继后，手机无法与这台电脑配对或连接。");
    // The note leads back to the switch.
    await user.click(within(note).getByRole("button", { name: "在设置中更改" }));
    expect(
      await screen.findByRole("switch", { name: /允许经中继连接/, checked: false }),
    ).toHaveFocus();
    expect(document.body.textContent).not.toMatch(/局域网|附近的电脑/);
  });

  it("regression: always-on pairing keeps the window open: the switch drives settings, the code renews before it lapses, always-on replaces 取消, and turning it off closes the window", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount();
    await screen.findByTestId("pairing-panel");
    // Read anew each time: opening the settings over the page mounts it again.
    const panel = () => screen.getByTestId("pairing-panel");
    expect(panel()).toHaveAttribute("data-phase", "idle");
    const line = () => within(panel()).getByTestId("pairing-always-on");
    expect(line()).toHaveTextContent("常开配对 · 关");
    let settings = await deviceSettings(user, line());
    await user.click(within(settings).getByRole("switch", { name: "常开配对" }));
    await waitFor(() => {
      expect(backend.peek().settings.pairing_always_on).toBe(true);
    });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(line()).toHaveTextContent("常开配对 · 开");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(panel()).toHaveAttribute("data-phase", "waiting_for_peer");
    expect(within(panel()).getByText(/^常开 · 本码剩余 /)).toBeInTheDocument();
    expect(within(panel()).queryByRole("button", { name: "取消" })).toBeNull();
    const first = backend.peek().pairing.session_id;
    // 120 s session, renewed with 10 s left: a new code, never the expired screen.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(110_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(panel()).toHaveAttribute("data-phase", "waiting_for_peer");
    expect(backend.peek().pairing.session_id).not.toBe(first);
    // A phone pairs; the safety code is still confirmed here, then the next window opens.
    act(() => {
      backend.simulatePeerJoined();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    await user.click(within(panel()).getByRole("button", { name: "确认配对" }));
    act(() => {
      backend.simulatePeerConfirmed();
    });
    expect(panel()).toHaveAttribute("data-phase", "trusted");
    expect(within(panel()).getByText("常开配对：稍后自动开始下一次配对。")).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_300);
    });
    expect(panel()).toHaveAttribute("data-phase", "waiting_for_peer");
    settings = await deviceSettings(user, line());
    await user.click(within(settings).getByRole("switch", { name: "常开配对" }));
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(panel()).toHaveAttribute("data-phase", "idle");
    });
    expect(backend.peek().settings.pairing_always_on).toBe(false);
    expect(within(panel()).queryByText("常开配对已打开，连上中继后自动开始。")).toBeNull();
  });

  it("sends a test message to an online device and forgets through the confirm dialog", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount();
    await screen.findByRole("table", { name: "已配对设备" });
    // One icon button per row; only the online device's is enabled.
    const sendButtons = screen.getAllByRole("button", { name: "发测试消息" });
    expect(sendButtons).toHaveLength(2);
    expect(sendButtons[1]).toBeDisabled();
    // The speech bubble stands for 反馈 in the sidebar and in 关于.
    expect(sendButtons[0]?.querySelector("svg")).toHaveAttribute("data-icon", "send");
    await user.click(sendButtons[0] as HTMLElement);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(backend.textsSent).toEqual([
      { publicKey: MOCK_PUBLIC_KEYS.phone, body: "来自电脑的测试消息" },
    ]);
    // Said by this computer about what it sent; 「Pixel 8：…」 reads like a message from the phone.
    expect(await screen.findByText("已向 Pixel 8 发送测试消息")).toBeInTheDocument();
    expect(screen.queryByText(/Pixel 8：/)).toBeNull();
    const forgetButtons = screen.getAllByRole("button", { name: "解除配对" });
    await user.click(forgetButtons[1] as HTMLElement);
    expect(screen.getByRole("dialog", { name: "与「MacBook Pro」解除配对？" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(backend.peek().devices).toHaveLength(2);
  });

  it("regression: a test message that was not sent says why, and nothing claims it was", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    const { backend } = mount();
    await screen.findByRole("table", { name: "已配对设备" });
    const [send] = await screen.findAllByRole("button", { name: "发测试消息" });
    // The phone drops off between the drawing of the row and the press.
    vi.spyOn(backend, "invoke").mockImplementation(async () => {
      await Promise.resolve();
      backend.publish({ type: "error", message: "设备当前不在线，消息未发送" });
    });
    await user.click(send as HTMLElement);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText(/设备当前不在线，消息未发送/)).toBeInTheDocument();
    expect(screen.queryByText("已向 Pixel 8 发送测试消息")).toBeNull();
  });
});
