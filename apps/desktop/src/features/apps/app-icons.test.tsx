import { type AppIcons, type HistoryEntry, MAX_APP_ICON_IDS } from "@voltip/shared";
import { MOCK_APP_ICONS, sampleHistory } from "@voltip/shared/mock";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockBackend } from "../../test/mock";
import { flushPromises, renderApp } from "../../test/render";
import { AppIconStore } from "./app-icons";

// jsdom draws no image: the terminal's is the black one.
vi.mock("./icon-tone", async () => {
  const { MOCK_APP_ICONS: icons } = await import("@voltip/shared/mock");
  return { isDarkImage: (src: string) => Promise.resolve(src === icons["windowsterminal"]) };
});

const NOW = 1_758_700_000_000;
const CODE = MOCK_APP_ICONS["code"] ?? "";
const TERMINAL = MOCK_APP_ICONS["windowsterminal"] ?? "";

/** A take in `app`, `age` minutes old. */
function take(app: string, age: number): HistoryEntry {
  const [sample] = sampleHistory(NOW);
  if (sample === undefined) throw new Error("no sample");
  const { app: _sampled, ...entry } = sample;
  return {
    ...entry,
    id: `00000000-0000-4000-8000-${String(age).padStart(12, "0")}`,
    at_ms: NOW - age * 60_000,
    raw_text: `在 ${app} 里说的`,
    text: `在 ${app} 里说的。`,
    app: { id: app, name: app.toUpperCase() },
  };
}

function backendWith(history: HistoryEntry[], appIcons: AppIcons) {
  const backend = new MockBackend({ now: () => NOW, history, appIcons });
  return { backend, asked: vi.spyOn(backend, "appIcons") };
}

/** Run another take in the application in front, to its history entry. */
async function dictate(backend: MockBackend) {
  const before = backend.peek().history_total;
  await act(async () => {
    await backend.invoke("dictation_start");
  });
  await waitFor(() => {
    const { phase } = backend.peek().dictation;
    expect(phase.phase === "listening" && phase.ready).toBe(true);
  });
  await act(async () => {
    await backend.invoke("dictation_stop");
  });
  await waitFor(
    () => {
      expect(backend.peek().history_total).toBe(before + 1);
    },
    { timeout: 5000 },
  );
}

describe("the icons of the applications (docs/dictation.md §18.12)", () => {
  it("the home page draws an application's icon, and the letter of one without", async () => {
    const { backend, asked } = backendWith([take("code", 1), take("slack", 2), take("code", 3)], {
      code: CODE,
    });
    let answer = (_icons: AppIcons) => {};
    asked.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    renderApp({ backend });
    const rows = await screen.findAllByTestId("home-row-app");
    // The letter stands there until the answer comes.
    await act(flushPromises);
    expect(within(rows[0] as HTMLElement).getByTestId("home-app")).toHaveTextContent("C");
    answer({ code: CODE });
    const icon = await within(rows[0] as HTMLElement).findByTestId("app-icon");
    // Decoration: the name is beside it.
    expect(icon).toHaveAttribute("src", CODE);
    expect(icon).toHaveAttribute("alt", "");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(within(rows[0] as HTMLElement).queryByTestId("home-app")).toBeNull();
    expect(within(rows[1] as HTMLElement).getByTestId("home-app")).toHaveTextContent("S");
    expect(within(rows[1] as HTMLElement).queryByTestId("app-icon")).toBeNull();
    expect(within(rows[2] as HTMLElement).getByTestId("app-icon")).toHaveAttribute("src", CODE);
    // One question for the three rows, each application once.
    expect(asked.mock.calls).toEqual([[["code", "slack"]]]);
    // The letter's room is the icon's.
    for (const cls of ["size-[1.65rem]", "rounded-[0.5rem]", "shrink-0"]) {
      expect(icon).toHaveClass(cls);
      expect(within(rows[1] as HTMLElement).getByTestId("home-app")).toHaveClass(cls);
    }
  });

  it("an icon the webview cannot draw gives way to the letter, until there is another", async () => {
    const { backend } = backendWith([take("code", 1)], { code: "data:image/png;base64,AAAA" });
    renderApp({ backend });
    const row = await screen.findByTestId("home-row-app");
    fireEvent.error(await within(row).findByTestId("app-icon"));
    expect(within(row).queryByTestId("app-icon")).toBeNull();
    expect(within(row).getByTestId("home-app")).toHaveTextContent("C");
  });

  it("a black icon is marked for the ground a dark theme gives it, and no other is", async () => {
    const { backend } = backendWith([take("windowsterminal", 1), take("code", 2)], {
      windowsterminal: TERMINAL,
      code: CODE,
    });
    renderApp({ backend });
    const [black, coloured] = await screen.findAllByTestId("app-icon");
    expect(black).toHaveAttribute("src", TERMINAL);
    expect(black).toHaveClass("app-icon", "app-icon-dark");
    expect(coloured).toHaveClass("app-icon");
    expect(coloured).not.toHaveClass("app-icon-dark");
  });

  it("the history list and the detail have a small icon before the name, and take what the home page knows", async () => {
    const user = userEvent.setup();
    const { backend, asked } = backendWith([take("code", 1), take("slack", 2)], { code: CODE });
    renderApp({ backend });
    await screen.findByTestId("app-icon");
    await user.click(screen.getByRole("button", { name: /^历史记录/ }));
    const log = await screen.findByRole("list", { name: "听写记录" });
    // Drawn at once: no letter first.
    const [icon] = within(log).getAllByTestId("app-icon");
    expect(icon).toHaveAttribute("src", CODE);
    expect(icon).toHaveClass("size-4");
    expect(within(log).getByTestId("home-app")).toHaveTextContent("S");
    expect(within(log).getByTestId("home-app")).toHaveClass("size-4");
    const detail = screen.getByTestId("history-detail-app").parentElement as HTMLElement;
    expect(detail).toHaveTextContent("CODE · code");
    expect(within(detail).getByTestId("app-icon")).toHaveClass("size-4");
    await act(flushPromises);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("asks again for the ones without an icon once the history changed, and for a new application", async () => {
    const { backend, asked } = backendWith([take("slack", 1), take("code", 2)], { code: CODE });
    renderApp({ backend });
    await screen.findByTestId("app-icon");
    expect(asked).toHaveBeenCalledTimes(1);
    // The take has the system asked for the icons of both.
    backend.setAppIcons({ code: CODE, slack: TERMINAL, word: TERMINAL });
    backend.setForegroundApp({ id: "word", name: "WORD" });
    await dictate(backend);
    await waitFor(() => {
      expect(screen.getAllByTestId("app-icon")).toHaveLength(3);
    });
    expect(asked).toHaveBeenCalledTimes(2);
    expect(new Set(asked.mock.calls[1]?.[0])).toEqual(new Set(["slack", "word"]));
  });

  it("a question that fails leaves the letters, and is asked again after the next change", async () => {
    const { backend, asked } = backendWith([take("code", 1)], { code: CODE });
    asked.mockRejectedValueOnce(new Error("the history cannot be read"));
    renderApp({ backend });
    const row = await screen.findByTestId("home-row-app");
    await act(flushPromises);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(within(row).getByTestId("home-app")).toBeInTheDocument();
    await act(async () => {
      await backend.invoke("history_star", { id: take("code", 1).id, starred: true });
    });
    expect(await within(row).findByTestId("app-icon")).toBeInTheDocument();
  });

  it("the settings in a window of their own and the pill never ask", async () => {
    for (const path of [
      "/settings-window/general",
      "/overlay?state=live",
      "/overlay?state=copied",
    ]) {
      const { backend, asked } = backendWith([take("code", 1)], { code: CODE });
      const { unmount } = renderApp({ backend, path, settingsWindowHost: null });
      await act(flushPromises);
      await dictate(backend);
      await act(flushPromises);
      expect(asked).not.toHaveBeenCalled();
      unmount();
    }
  });
});

describe("AppIconStore", () => {
  /** A backend whose answers the test gives, one by one. */
  function questions() {
    const open: { ids: readonly string[]; answer: (icons: AppIcons) => void }[] = [];
    const store = new AppIconStore({
      appIcons: (ids) =>
        new Promise((answer) => {
          open.push({ ids, answer });
        }),
    });
    return { store, open };
  }

  it("asks for what one moment put on the screen at once, a hundred at a time", async () => {
    const { store, open } = questions();
    const ids = Array.from({ length: MAX_APP_ICON_IDS + 1 }, (_, i) => `app${i}`);
    for (const id of [...ids, ...ids]) store.watch(id, () => undefined);
    await flushPromises();
    expect(open.map((q) => q.ids.length)).toEqual([MAX_APP_ICON_IDS, 1]);
    // Asked once until the history changes, icon or not.
    store.watch("app0", () => undefined);
    await flushPromises();
    expect(open).toHaveLength(2);
  });

  it("tells the ones that draw an application, as long as they do", async () => {
    const { store, open } = questions();
    const [first, second, other] = [vi.fn(), vi.fn(), vi.fn()];
    store.watch("code", first);
    const leave = store.watch("code", second);
    store.watch("slack", other);
    leave();
    await flushPromises();
    open[0]?.answer({ code: CODE });
    await flushPromises();
    expect(store.icon("code")).toEqual({ src: CODE, dark: false });
    expect([first, second, other].map((f) => f.mock.calls.length)).toEqual([1, 0, 0]);
    // An application that left the screen is not asked about again.
    store.watch("gone", () => undefined)();
    await flushPromises();
    open[1]?.answer({});
    store.historyChanged(false);
    await flushPromises();
    expect(open.at(-1)?.ids).toEqual(["slack"]);
  });

  it("regression: an icon that comes later than one answer waits is shown without a change of the history", async () => {
    const { store, open } = questions();
    const changed = vi.fn();
    store.watch("code", () => undefined);
    store.watch("slack", changed);
    store.watch("word", () => undefined);
    const leave = store.watch("gone", () => undefined);
    await flushPromises();
    // The one that is there is drawn at once, and only the ones on their way are asked for again.
    open[0]?.answer({ code: CODE, slack: null, gone: null });
    leave();
    await flushPromises();
    expect(store.icon("code")).toEqual({ src: CODE, dark: false });
    expect(store.icon("slack")).toBeUndefined();
    expect(open.map((q) => q.ids)).toEqual([["code", "slack", "word", "gone"], ["slack"]]);
    open[1]?.answer({ slack: null });
    await flushPromises();
    open[2]?.answer({ slack: TERMINAL });
    await flushPromises();
    expect(store.icon("slack")).toEqual({ src: TERMINAL, dark: true });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(open).toHaveLength(3);
    // The one that left the screen before its answer is asked about when it is back.
    store.watch("gone", () => undefined);
    await flushPromises();
    expect(open[3]?.ids).toEqual(["gone"]);
  });

  it("an application the system never answers for is not asked about for ever", async () => {
    const { store, open } = questions();
    store.watch("code", () => undefined);
    await flushPromises();
    for (let at = 0; at < open.length; at += 1) {
      open[at]?.answer({ code: null });
      await flushPromises();
    }
    expect(open).toHaveLength(21);
    // The next change of the history is a new chance.
    store.historyChanged(false);
    await flushPromises();
    expect(open).toHaveLength(22);
    open[21]?.answer({ code: null });
    await flushPromises();
    expect(open).toHaveLength(23);
  });

  it("forgets the icons with a cleared history, also the ones on their way", async () => {
    const { store, open } = questions();
    const changed = vi.fn();
    store.watch("code", changed);
    await flushPromises();
    open[0]?.answer({ code: CODE });
    await flushPromises();
    store.watch("slack", () => undefined);
    await flushPromises();
    store.historyChanged(true);
    expect(store.icon("code")).toBeUndefined();
    expect(changed).toHaveBeenCalledTimes(2);
    open[1]?.answer({ slack: TERMINAL });
    await flushPromises();
    expect(store.icon("slack")).toBeUndefined();
  });

  it("takes an application named like a part of every object for what it is", async () => {
    const { store, open } = questions();
    store.watch("constructor", () => undefined);
    await flushPromises();
    open[0]?.answer({});
    await flushPromises();
    expect(store.icon("constructor")).toBeUndefined();
  });
});
