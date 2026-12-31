import { PERSONAL_DICTIONARY, type DictionaryEntry } from "@voltip/shared";
import { MockBackend, sampleDevices } from "@voltip/shared/mock";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

const NOW = 1_758_700_000_000;

function word(n: number, term: string, heard_as: string[], enabled = true): DictionaryEntry {
  return {
    id: "00000000-0000-4000-8000-" + String(n).padStart(12, "0"),
    term,
    heard_as,
    enabled,
    source: { kind: "manual" },
    created_at_ms: NOW,
    updated_at_ms: NOW,
  };
}
const words = [
  word(1, "Voltip", ["Wattpub", "Wallpaper"]),
  word(2, "中的", ["里面的"], false),
  word(3, "Firlab", ["Forlab"]),
];
async function workspace(dictionary = words) {
  const backend = new MockBackend({
    devices: sampleDevices(1_758_700_000),
    now: () => NOW,
    dictionary,
    history: [],
  });
  const user = userEvent.setup();
  renderApp({ path: "/dictionary", backend });
  await screen.findByRole("button", { name: "删除 中的" });
  return { user, backend };
}
const button = (name: string) => screen.getByRole("button", { name });
const list = (backend: MockBackend) => backend.peek().dictionary.map((w) => w.term);
const terms = words.map((w) => w.term);

describe("Dictionary entries", () => {
  it("regression: deleting the last visible term asks beside its trigger, keeps editing unlocked and restores the same entry in its original place", async () => {
    // The screenshot shows the confirmation under the list and a spurious unsaved-edit notice.
    const { user, backend } = await workspace();
    const trigger = button("删除 中的");
    await user.click(trigger);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("个人词典");
    expect(dialog).toHaveTextContent("里面的");
    expect(within(dialog).getByRole("button", { name: "取消" })).toHaveFocus();
    expect(screen.queryByText(/先保存或取消正在编辑/)).toBeNull();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(list(backend)).toEqual(["Voltip", "Firlab"]));
    await user.click(await screen.findByRole("button", { name: /^撤销/ }));
    await waitFor(() => expect(backend.peek().dictionary).toEqual(words));
  });
  it("regression: dragging and key moves share the order, and the keyboard cannot move hidden entries", async () => {
    // The approved table replaces the two permanently visible arrows with one grip.
    const { user, backend } = await workspace();
    const grip = button("调整顺序 Voltip");
    grip.focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(list(backend)).toEqual(["中的", "Voltip", "Firlab"]));
    expect(grip).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    await waitFor(() => expect(list(backend)).toEqual(terms));
    await user.type(screen.getByLabelText("搜索词条"), "Wall");
    expect(grip).toBeDisabled();
    await user.click(button("试运行 Wallpaper"));
    expect(screen.getByLabelText<HTMLTextAreaElement>("识别文本").value).toContain("Wallpaper");
  });
  it("regression: edit one mishearing as a tag without replacing its neighbouring forms or exposing the unsaved draft", async () => {
    // The preview allows one form to be edited, with Esc guarding unsaved changes.
    const { user, backend } = await workspace();
    await user.click(button("编辑 Voltip"));
    await user.click(button("修改写法 Wallpaper"));
    const input = screen.getByLabelText<HTMLInputElement>("可能被听成");
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("Wallpaper".length);
    await user.keyboard("沃提普{Enter}");
    expect(button("移除写法 沃提普")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(backend.peek().dictionary).toEqual(words);
    await user.click(button("继续编辑"));
    await user.click(button("保存"));
    await waitFor(() =>
      expect(backend.peek().dictionary[0]?.heard_as).toEqual(["Wattpub", "沃提普"]),
    );
  });
  it("regression: adding a word to another book leaves dictation on the source", async () => {
    // A save destination in the draft must never run dictionaryManage(select).
    const { user, backend } = await workspace();
    await act(async () => {
      await backend.dictionaryManage(null, { kind: "create", name: "开发术语" });
    });
    const target = backend.peek().dictionary_profiles?.target;
    if (!target) throw Error("expected the new dictionary");
    await act(async () => {
      await backend.dictionaryManage(target, { kind: "select", id: PERSONAL_DICTIONARY });
    });
    const manage = vi.spyOn(backend, "dictionaryManage");
    await user.click(button("添加词条"));
    const editor = within(screen.getByRole("dialog"));
    await user.click(editor.getByRole("button", { name: /个人词典/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: /开发术语/ }));
    await user.type(editor.getByLabelText("正确写法"), "GitHub");
    await user.click(editor.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(manage).toHaveBeenCalledWith(expect.objectContaining({ id: PERSONAL_DICTIONARY }), {
        kind: "add_to",
        id: target.id,
        entry: { term: "GitHub", heard_as: [], enabled: true },
      }),
    );
    expect(backend.peek().dictionary_profiles?.target.id).toBe(PERSONAL_DICTIONARY);
    expect(backend.peek().dictionary).toEqual(words);
  });

  it("regression: removing the only entry preserves a keyboard route back to its restored row", async () => {
    // Reproduced by deleting the last term: the table unmounts, so the shortcut must remain with the page.
    const { user, backend } = await workspace([word(2, "中的", ["里面的"], false)]);
    await user.click(button("删除 中的"));
    const alert = within(screen.getByRole("alertdialog"));
    await user.tab();
    expect(alert.getByRole("button", { name: "删除" })).toHaveFocus();
    await user.tab();
    expect(alert.getByRole("button", { name: "取消" })).toHaveFocus();
    await user.click(alert.getByRole("button", { name: "删除" }));
    await screen.findByRole("button", { name: /^撤销/ });
    expect(button("添加词条")).toHaveFocus();
    const trial = screen.getByLabelText("识别文本");
    await user.click(trial);
    await user.keyboard("{Control>}z{/Control}");
    expect(list(backend)).toEqual([]);
    button("添加词条").focus();
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(list(backend)).toEqual(["中的"]));
    await waitFor(() => expect(button("中的")).toHaveFocus());
    expect(backend.peek().dictionary[0]?.enabled).toBe(false);
  });
  it("regression: a move can be cancelled before pointer-up or saved once past the next row", async () => {
    // In a 50 px table a captured pointer must pass half of the next row, including a taller row.
    const { backend, user } = await workspace();
    const table = screen.getByRole("table", { name: "词条表" });
    const host = table.closest(".vocab-scroll");
    if (!host) throw Error("no scroll area");
    vi.spyOn(host, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 700, 450));
    const rows = within(table).getAllByRole("row").slice(1);
    for (const [i, row] of rows.entries()) {
      Object.defineProperties(row, {
        offsetTop: { value: [50, 100, 190][i] },
        offsetHeight: { value: [50, 90, 50][i] },
      });
    }
    const grip = button("调整顺序 Voltip");
    const at = (clientY: number) => ({
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: 27,
      clientY,
    });
    fireEvent.pointerDown(grip, at(75));
    fireEvent.pointerMove(grip, at(77));
    expect(table.dataset.sorting).toBeUndefined();
    fireEvent.pointerMove(grip, at(115));
    expect(table.dataset.sorting).toBe("true");
    expect(rows[1]?.style.transform).toBe("");
    fireEvent.pointerMove(grip, at(136));
    expect(rows[1]?.style.transform).toBe("translateY(-50px)");
    await user.keyboard("{Escape}");
    fireEvent.pointerUp(grip, at(136));
    expect(table.dataset.sorting).toBeUndefined();
    expect(rows[1]?.style.transform).toBe("");
    expect(list(backend)).toEqual(terms);
    // Moving the last row up near the edge starts auto-scroll. All cancellation
    // paths must stop the frame and return the untouched rows to their places.
    const last = button("调整顺序 Firlab");
    last.setPointerCapture = vi.fn();
    last.hasPointerCapture = vi.fn(() => true);
    const release = vi.fn();
    last.releasePointerCapture = release;
    host.scrollTop = 40;
    fireEvent.pointerDown(last, at(215));
    fireEvent.pointerMove(last, at(22));
    expect(host.scrollTop).toBe(32);
    expect(rows[1]?.style.transform).toBe("translateY(50px)");
    fireEvent.pointerMove(last, at(17));
    fireEvent.pointerCancel(last, at(17));
    expect(release).toHaveBeenCalledWith(1);
    expect(table.dataset.sorting).toBeUndefined();
    expect(rows[1]?.style.transform).toBe("");
    fireEvent.pointerDown(last, at(215));
    fireEvent.pointerMove(last, at(442));
    fireEvent.lostPointerCapture(last, { ...at(442), pointerId: 2 });
    expect(table.dataset.sorting).toBe("true");
    fireEvent.lostPointerCapture(last, at(442));
    expect(table.dataset.sorting).toBeUndefined();
    expect(list(backend)).toEqual(terms);
    // A release 76px into a 90px slot should settle by only the remaining 14px.
    // Reading the row after clearing its drag transform made it replay the entire move.
    const first = grip.closest("tr");
    if (!first) throw Error("missing row");
    const settle = vi.fn();
    first.animate = settle;
    vi.spyOn(first, "getBoundingClientRect").mockImplementation(() => {
      const dy = Number(first.style.transform.match(/-?\d+/)?.[0] ?? 0);
      return new DOMRect(0, (first.sectionRowIndex === 0 ? 50 : 140) + dy, 700, 50);
    });
    fireEvent.pointerDown(grip, at(75));
    fireEvent.pointerMove(grip, at(151));
    fireEvent.pointerUp(grip, at(151));
    fireEvent.click(grip, { detail: 1 });
    await waitFor(() => expect(list(backend)).toEqual(["中的", "Voltip", "Firlab"]));
    await waitFor(() =>
      expect(settle).toHaveBeenCalledWith(
        [{ transform: "translateY(-14px)" }, { transform: "translateY(0px)" }],
        expect.anything(),
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(grip).toHaveFocus();
    await user.click(button("编辑 中的"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
  it("regression: a new catalogue revision cannot be overwritten by the open editor", async () => {
    // An edit keeps the initial target revision, even when another client changes this book.
    const { user, backend } = await workspace();
    await act(async () => {
      await backend.dictionaryManage(null, { kind: "create_inactive", name: "项目" });
    });
    const target = backend.peek().dictionary_profiles?.target;
    if (!target) throw Error("missing target");
    await user.click(button("编辑 Voltip"));
    const editor = within(screen.getByRole("dialog"));
    await user.type(editor.getByLabelText("正确写法"), " Pro");
    await act(async () => {
      await backend.dictionaryManage(target, { kind: "rename", id: target.id, name: "新名称" });
    });
    expect(editor.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(editor.getByRole("alert")).toHaveTextContent("词典已变化");
    expect(list(backend)).toEqual(terms);
    await user.click(editor.getByRole("button", { name: "取消" }));
    await user.click(editor.getByRole("button", { name: "放弃修改" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("cancels the drag when another client replaces its dictionary snapshot", async () => {
    const { user, backend } = await workspace();
    const grip = button("调整顺序 Voltip");
    const table = screen.getByRole("table", { name: "词条表" });
    fireEvent.pointerDown(grip, { button: 1, pointerId: 1, clientY: 44 });
    fireEvent.pointerMove(grip, { pointerId: 1, clientY: 80 });
    expect(table.dataset.sorting).toBeUndefined();
    fireEvent.pointerDown(grip, { button: 0, pointerId: 1, clientY: 44 });
    fireEvent.pointerMove(grip, { pointerId: 1, clientY: 80 });
    expect(table.dataset.sorting).toBe("true");
    await act(() =>
      backend.invoke("dictionary_add", { entry: { term: "Next", heard_as: [], enabled: true } }),
    );
    expect(table.dataset.sorting).toBeUndefined();
    fireEvent.pointerUp(grip, { pointerId: 1, clientY: 140 });
    expect(list(backend)).toEqual([...terms, "Next"]);
    await user.click(grip);
    expect(button("下移 Voltip")).toHaveFocus();
  });
  it("regression: a paste respects separators, de-duplicates and removes only the requested form", async () => {
    // The reviewed editor accepts a comma-separated list or one form per line.
    const { user, backend } = await workspace();
    await user.click(button("编辑 Voltip"));
    const editor = within(screen.getByRole("dialog"));
    await user.click(editor.getByLabelText("可能被听成"));
    await user.paste("沃提普，沃题普\n沃提普");
    expect(editor.getAllByRole("button", { name: /^移除写法/ })).toHaveLength(4);
    await user.click(editor.getByRole("button", { name: "移除写法 Wallpaper" }));
    await user.keyboard("{Backspace}");
    expect(editor.getByLabelText("可能被听成")).toHaveValue("沃题普");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() =>
      expect(backend.peek().dictionary[0]?.heard_as).toEqual(["Wattpub", "沃提普", "沃题普"]),
    );
  });

  it("offers both adjacent and jump moves from the grip without requiring a drag", async () => {
    const { user, backend } = await workspace();
    const grip = button("调整顺序 中的");
    await user.click(grip);
    expect(button("上移 中的")).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(button("移到最下面")).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(button("上移 中的")).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(list(backend)).toEqual(["中的", "Voltip", "Firlab"]));
    await user.click(grip);
    expect(button("上移 中的")).toBeDisabled();
    await user.click(button("移到最下面"));
    await waitFor(() => expect(list(backend)).toEqual(["Voltip", "Firlab", "中的"]));
    await user.click(grip);
    expect(button("下移 中的")).toBeDisabled();
    await user.click(button("移到最上面"));
    await waitFor(() => expect(list(backend)).toEqual(["中的", "Voltip", "Firlab"]));
    await user.click(grip);
    await user.click(button("下移 中的"));
    await waitFor(() => expect(list(backend)).toEqual(terms));
    expect(grip).toHaveFocus();
  });
  it("regression: arriving at the bottom by keyboard must not immediately dismiss confirmation", async () => {
    // On the prototype the final queued scroll event closed the popup before Cancel received focus.
    const { user, backend } = await workspace();
    const trigger = button("删除 中的");
    const host = trigger.closest(".vocab-scroll");
    if (!host) throw Error("no scroll area");
    const bounds = vi
      .spyOn(trigger, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(1040, 690, 28, 28));
    await user.click(trigger);
    fireEvent.scroll(host);
    const prompt = screen.getByRole("alertdialog");
    expect(prompt).toHaveAttribute("data-side", "top");
    fireEvent.keyDown(button("取消"), { key: "Escape", isComposing: true });
    expect(prompt).toBeInTheDocument();
    await user.click(button("取消"));
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    bounds.mockReturnValue(new DOMRect(1040, 620, 28, 28));
    fireEvent.scroll(host);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(list(backend)).toEqual(terms);
  });
  it("keeps other records and reports a failed delete or a refused undo", async () => {
    const { user, backend } = await workspace();
    const manage = vi.spyOn(backend, "dictionaryManage");
    manage.mockRejectedValueOnce(new Error("profile_stale"));
    await user.click(button("删除 中的"));
    await user.click(button("删除"));
    expect(await screen.findByText(/词典已变化/)).toBeInTheDocument();
    expect(button("删除 中的")).toHaveFocus();
    expect(list(backend)).toEqual(terms);
    await user.click(button("删除 中的"));
    await user.click(button("删除"));
    const undo = await screen.findByRole("button", { name: /^撤销/ });
    manage.mockRejectedValueOnce(new Error("recovery conflict"));
    await user.click(undo);
    expect(await screen.findByText(/recovery conflict/)).toBeInTheDocument();
    expect(list(backend)).toEqual(["Voltip", "Firlab"]);
  });
  it("guards composition, keyboard focus and empty forms, and lets the editor save a disabled word", async () => {
    const { user, backend } = await workspace();
    await user.click(button("Voltip"));
    const editor = within(screen.getByRole("dialog"));
    const term = editor.getByLabelText("正确写法");
    const save = editor.getByRole("button", { name: "保存" });
    const close = editor.getByRole("button", { name: "关闭" });
    expect(term).toHaveFocus();
    save.focus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(save).toHaveFocus();
    await user.click(term);
    fireEvent.compositionStart(term);
    fireEvent.keyDown(term, { key: "Enter", isComposing: true });
    fireEvent.keyDown(term, { key: "Escape", isComposing: true });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.compositionEnd(term);
    await user.click(close);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(button("添加词条"));
    const add = within(screen.getByRole("dialog"));
    await user.type(add.getByLabelText("正确写法"), "Tauri");
    await user.click(add.getByLabelText("可能被听成"));
    await user.paste("too long ".repeat(10));
    expect(add.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(add.getByRole("alert")).toHaveTextContent("64");
    await user.clear(add.getByLabelText("可能被听成"));
    await user.click(add.getByRole("switch", { name: "启用词条" }));
    await user.keyboard("{Escape}");
    expect(add.getByRole("button", { name: "继续编辑" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await user.click(add.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(backend.peek().dictionary.at(-1)).toMatchObject({
        term: "Tauri",
        heard_as: [],
        enabled: false,
      }),
    );
    expect(screen.getByText("仅作术语")).toBeInTheDocument();
  });
  it("does not erase a form in progress when another tag is removed or the edit conflicts with a saved word", async () => {
    const { user, backend } = await workspace();
    await user.click(button("编辑 Voltip"));
    await user.click(button("修改写法 Wallpaper"));
    const input = screen.getByLabelText("可能被听成");
    await user.clear(input);
    await user.type(input, "Forlab");
    await user.click(button("移除写法 Wattpub"));
    await user.click(button("保存"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Firlab");
    expect(input).toHaveValue("Forlab");
    expect(list(backend)).toEqual(terms);
    await user.clear(input);
    await user.type(input, "沃提普");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(backend.peek().dictionary[0]?.heard_as).toEqual(["沃提普"]));
  });
  it("never carries a pending deletion into the next book", async () => {
    const { user, backend } = await workspace();
    await user.click(button("删除 中的"));
    await user.click(button("删除"));
    await screen.findByRole("button", { name: /^撤销/ });
    const manage = vi.spyOn(backend, "dictionaryManage");
    const scope = backend.peek().dictionary_profiles?.target ?? null;
    await act(async () => backend.dictionaryManage(scope, { kind: "create", name: "另一组" }));
    expect(screen.queryByRole("button", { name: /^撤销/ })).toBeNull();
    await user.keyboard("{Control>}z{/Control}");
    expect(list(backend)).toEqual([]);
    expect(manage).toHaveBeenCalledTimes(1);
  });
  it("regression: a confirmation owns its keys while the previous delete is still undoable", async () => {
    // Ctrl Z inside a second row's confirmation must leave that row and the previous undo alone.
    const { user, backend } = await workspace();
    await user.click(button("删除 中的"));
    await user.click(button("删除"));
    await screen.findByRole("button", { name: /^撤销/ });
    await user.click(button("删除 Voltip"));
    await user.keyboard("{Control>}z{/Control}");
    expect(list(backend)).toEqual(["Voltip", "Firlab"]);
    expect(button("取消")).toHaveFocus();
    await user.keyboard("{Control>}n{/Control}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.keyboard("{Escape}{Meta>}z{/Meta}");
    await waitFor(() => expect(list(backend)).toEqual(terms));
  });
  it("regression: a confirmation cannot take over a newer revision even if the same rows are visible", async () => {
    // Creating an inactive dictionary leaves the entries on screen but changes the catalogue.
    const { user, backend } = await workspace();
    await user.click(button("删除 中的"));
    await act(() => backend.dictionaryManage(null, { kind: "create_inactive", name: "采访" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(backend.peek().dictionary).toEqual(words);
  });
  it("regression: a legacy dictionary update from another editor cannot be overwritten", async () => {
    // The personal dictionary initially has no profile revision. The edited term must still be current.
    const { user, backend } = await workspace();
    await user.click(button("编辑 Voltip"));
    const editor = within(screen.getByRole("dialog"));
    await user.type(editor.getByLabelText("正确写法"), " Pro");
    const first = words[0];
    if (!first) throw Error("missing first entry");
    await act(() =>
      backend.invoke("dictionary_update", {
        id: first.id,
        entry: { term: "VoTip", heard_as: first.heard_as, enabled: true },
      }),
    );
    expect(editor.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(editor.getByRole("alert")).toHaveTextContent("词典已变化");
    expect(list(backend)).toEqual(["VoTip", "中的", "Firlab"]);
  });
  it("keeps a real conflict on undo intact and never addresses another book before its event arrives", async () => {
    const { user, backend } = await workspace();
    await user.click(button("删除 中的"));
    await user.click(button("删除"));
    const retry = await screen.findByRole("button", { name: /^撤销/ });
    await act(() =>
      backend.invoke("dictionary_add", {
        entry: { term: "中的", heard_as: ["中国的"], enabled: true },
      }),
    );
    const later = backend.peek().dictionary;
    await user.click(retry);
    expect(await screen.findByRole("alert")).toHaveTextContent("中的");
    expect(backend.peek().dictionary).toEqual(later);
    await user.click(button("删除 Firlab"));
    await user.click(button("删除"));
    const undo = await screen.findByRole("button", { name: /^撤销/ });
    const manage = vi.spyOn(backend, "dictionaryManage");
    const state = backend.peek();
    const id = "00000000-0000-4000-8000-000000000303";
    state.dictionary_profiles = {
      target: { id, revision: id },
      profiles: [{ id, name: "工作", count: 0 }],
    };
    vi.spyOn(backend, "getState").mockResolvedValueOnce(state);
    await user.click(undo);
    expect(await screen.findByText(/词典已变化/)).toBeInTheDocument();
    expect(manage).not.toHaveBeenCalled();
    expect(list(backend)).toEqual(["Voltip", "中的"]);
  });
  it("keeps the draft on failed destination read and write, and retries only the selected destination", async () => {
    const { user, backend } = await workspace();
    await act(() => backend.dictionaryManage(null, { kind: "create_inactive", name: "工具" }));
    const profile = backend.peek().dictionary_profiles?.profiles.find((p) => p.name === "工具");
    if (!profile) throw Error("missing book");
    const read = vi
      .spyOn(backend, "dictionaryEntries")
      .mockRejectedValueOnce(Error("profile_read"));
    await user.click(button("添加词条"));
    const dialog = within(screen.getByRole("dialog"));
    await user.type(dialog.getByLabelText("正确写法"), "GitHub");
    await user.click(dialog.getByRole("button", { name: /个人词典/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: /工具/ }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("无法读取词典");
    expect(button("保存")).toBeDisabled();
    await user.click(button("重试"));
    await waitFor(() => expect(button("保存")).toBeEnabled());
    expect(read).toHaveBeenCalledTimes(2);
    const manage = vi
      .spyOn(backend, "dictionaryManage")
      .mockRejectedValueOnce(Error("profile_stale"));
    await user.click(button("保存"));
    expect(await dialog.findByRole("alert")).toHaveTextContent("词典已变化");
    expect(dialog.getByLabelText("正确写法")).toHaveValue("GitHub");
    expect(backend.peek().dictionary).toEqual(words);
    await user.click(button("保存"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(manage).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: PERSONAL_DICTIONARY }),
      expect.objectContaining({ kind: "add_to", id: profile.id }),
    );
    expect(backend.peek().dictionary).toEqual(words);
  });
  it("sizes whole rows to the current viewport and keeps source labels when toggled", async () => {
    const observers = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private cb: () => void) {}
        observe(el: Element) {
          observers.set(el, this.cb);
        }
        unobserve(el: Element) {
          observers.delete(el);
        }
        disconnect() {}
      },
    );
    try {
      const { user, backend } = await workspace([
        { ...word(1, "Voltip", ["Wallpaper"]), source: { kind: "mcp", client: "Studio" } },
        { ...word(2, "中的", ["里面的"]), source: { kind: "history", history_id: "h01" } },
      ]);
      const table = screen.getByRole("table", { name: "词条表" });
      const host = table.closest(".vocab-scroll");
      const head = table.querySelector("thead");
      if (!host || !head) throw Error("missing viewport");
      Object.defineProperty(host, "clientHeight", { value: 447 });
      Object.defineProperty(head, "offsetHeight", { value: 39 });
      observers.get(head)?.();
      expect(table.parentElement?.style.getPropertyValue("--dict-fit")).toBe("51px");
      const source = within(table).getByText("外部工具 · Studio");
      await user.click(source);
      expect(source.closest("tr")).toHaveAttribute("data-selected", "true");
      await user.click(screen.getByRole("switch", { name: "启用 中的" }));
      await waitFor(() => expect(backend.peek().dictionary[1]?.enabled).toBe(false));
      expect(within(table).getByText("来自历史")).toBeInTheDocument();
      await user.click(button("调整顺序 中的"));
      await user.click(button("调整顺序 中的"));
      expect(screen.queryByRole("dialog")).toBeNull();
      const grip = button("调整顺序 Voltip");
      grip.focus();
      await user.keyboard("{ArrowUp}");
      expect(list(backend)).toEqual(["Voltip", "中的"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
