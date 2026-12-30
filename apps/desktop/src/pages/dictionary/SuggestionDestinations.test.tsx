import { PERSONAL_DICTIONARY, type HistoryEntry } from "@voltip/shared";
import { MockBackend, sampleDevices } from "@voltip/shared/mock";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderApp } from "../../test/render";

const INBOX = PERSONAL_DICTIONARY;
const NOW = 1_758_700_000_000;
function sample(id: number, heard: string, polished: string): HistoryEntry {
  return {
    id: "00000000-0000-4000-8000-" + String(id).padStart(12, "0"),
    at_ms: NOW - id * 1000,
    raw_text: heard,
    text: polished,
    refined: true,
    asr_model: "example",
    duration_ms: 1000,
    asr_ms: 300,
    outcome: { kind: "inserted", via: "paste" },
    starred: false,
    mode: "whole_take",
    kind: "dictation",
  };
}

/** The history belongs to 个人词典, including old takes that carry no profile ID. */
async function sourceAndDestination() {
  const backend = new MockBackend({
    devices: sampleDevices(1_758_700_000),
    now: () => NOW,
    dictionary: [],
    history: [
      sample(1, "发到非书群", "发到飞书群。"),
      sample(2, "又是非书", "又是飞书。"),
      sample(3, "库伯内特斯部署", "Kubernetes 部署"),
      sample(4, "用维他命测了一下", "用 Voltip 测了一下。"),
    ],
  });
  const current = () => {
    const scope = backend.peek().dictionary_profiles?.target;
    if (!scope) throw new Error("expected an active profile");
    return scope;
  };
  await backend.dictionaryManage(null, { kind: "create", name: "开发术语" });
  const id = current().id;
  await backend.dictionaryManage(current(), {
    kind: "add",
    entry: { term: "Voltip", heard_as: ["沃提普"], enabled: true },
  });
  await backend.dictionaryManage(current(), {
    kind: "add",
    entry: { term: "版本工具", heard_as: ["库伯内特斯"], enabled: true },
  });
  await backend.dictionaryManage(current(), { kind: "select", id: INBOX });
  const destination = () => ({ id, revision: current().revision });
  const user = userEvent.setup();
  renderApp({ path: "/dictionary/suggestions", backend });
  await screen.findByRole("table", { name: "学习建议" });
  return { backend, current, destination, user };
}

const target = () => screen.getByRole("button", { name: /选择目标词典，当前选中/ });
async function selectBook(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(target());
  await user.click(await screen.findByRole("menuitemradio", { name: new RegExp(name) }));
}

it("regression: a suggestion can be added to another dictionary, inspected and undone without switching the dictation profile", async () => {
  // The 2026-12-30 desktop report: 加入词典 always wrote into the history's own dictionary.
  const { user, backend, current, destination } = await sourceAndDestination();
  const accept = vi.spyOn(backend, "vocabularySuggestionAccept");
  expect(target()).toHaveAccessibleName(/个人词典/);
  await selectBook(user, "开发术语");
  const requested = destination();
  expect(await screen.findByText("主词典仍为「个人词典」")).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "加入「开发术语」" }));
  await waitFor(() =>
    expect(accept).toHaveBeenCalledWith({
      heard: "非书",
      polished: "飞书",
      historyId: sample(1, "", "").id,
      destination: requested,
    }),
  );
  await screen.findByText("已加入「开发术语」");
  expect(current().id).toBe(INBOX);
  expect(backend.peek().dictionary).toEqual([]);
  expect(await backend.dictionaryEntries(destination())).toContainEqual(
    expect.objectContaining({ term: "飞书", heard_as: ["非书"] }),
  );
  await user.click(screen.getByRole("button", { name: "查看词条" }));
  const details = await screen.findByRole("dialog", { name: "词条详情" });
  expect(details).toHaveTextContent("开发术语");
  expect(details).toHaveTextContent("非书");
  expect(current().id).toBe(INBOX);
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "撤销：非书 → 飞书" }));
  await waitFor(() => expect(target()).toHaveAccessibleName(/开发术语/));
  expect(current().id).toBe(INBOX);
  expect(await backend.dictionaryEntries(destination())).toHaveLength(2);
});

it("regression: batch preview checks target conflicts first, keeps the refused pair and can undo the successful rows", async () => {
  // 2026-12-30: another dictionary can already map a heard form to a different spelling.
  const { user, backend, current, destination } = await sourceAndDestination();
  await user.click(screen.getByRole("radio", { name: "全部" }));
  await user.click(screen.getByRole("checkbox", { name: "全选" }));
  await selectBook(user, "开发术语");
  const summary = await screen.findByTestId("suggestions-preflight");
  expect(summary).toHaveTextContent("1 组新建，1 组补充，1 组冲突");
  expect(screen.getAllByTestId("suggestion-batch-item")[0]).toHaveTextContent("版本工具");
  const save = screen.getByRole("button", { name: "加入 2 组建议" });
  expect(save).toHaveTextContent("加入 2 组建议");
  await user.click(save);
  const notice = await screen.findByTestId("suggestions-batch");
  expect(notice).toHaveTextContent("开发术语");
  expect(current().id).toBe(INBOX);
  const now = await backend.dictionaryEntries(destination());
  expect(now).toContainEqual(expect.objectContaining({ term: "飞书", heard_as: ["非书"] }));
  expect(now).toContainEqual(
    expect.objectContaining({ term: "Voltip", heard_as: ["沃提普", "维他命"] }),
  );
  expect(now).toContainEqual(
    expect.objectContaining({ term: "版本工具", heard_as: ["库伯内特斯"] }),
  );
  expect(screen.getByRole("button", { name: "暂时无法加入" })).toBeDisabled();
  await user.click(within(notice).getByRole("button", { name: /撤销/ }));
  await waitFor(() => expect(notice).not.toBeInTheDocument());
  expect(await backend.dictionaryEntries(destination())).toHaveLength(2);
  expect(current().id).toBe(INBOX);
});

it("regression: a missing destination cannot turn a save into a silent add to the current dictionary", async () => {
  // Late profile changes must never redirect a write without a new choice.
  const { backend, user, destination, current } = await sourceAndDestination();
  await selectBook(user, "开发术语");
  await screen.findByRole("button", { name: "加入「开发术语」" });
  await act(() =>
    backend.dictionaryManage(current(), {
      kind: "delete",
      id: destination().id,
      replacement: INBOX,
    }),
  );
  expect(await screen.findByText("目标词典已删除，请重新选择。")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "暂时无法加入" })).toBeDisabled();
  await selectBook(user, "个人词典");
  expect(screen.getByRole("button", { name: "加入词典" })).toBeEnabled();
  expect(backend.peek().dictionary).toEqual([]);
});

it("regression: a newly created destination does not replace the listening dictionary or other enabled books", async () => {
  const { backend, user, current, destination } = await sourceAndDestination();
  const extra = destination().id;
  await act(() =>
    backend.dictionaryManage(current(), { kind: "set_enabled", ids: [INBOX, extra] }),
  );
  await user.click(target());
  await user.click(screen.getByRole("menuitem", { name: "新建词典并选作目标" }));
  const dialog = await screen.findByRole("dialog", { name: "新建词典" });
  await user.type(within(dialog).getByRole("textbox", { name: "词典名称" }), "项目备忘");
  await user.click(within(dialog).getByRole("button", { name: "创建并选用" }));
  await user.click(await screen.findByRole("button", { name: "加入「项目备忘」" }));
  expect(await screen.findByText("已加入「项目备忘」")).toBeInTheDocument();
  const library = backend.peek().dictionary_profiles;
  expect(current().id).toBe(INBOX);
  expect(library?.additional_ids).toEqual([extra]);
  expect(library?.profiles.at(-1)).toMatchObject({ name: "项目备忘", count: 1 });
  expect(backend.peek().dictionary).toEqual([]);
});

it("regression: stale acceptance does not freeze the target or expose the internal profile error", async () => {
  // A second editor can persist a new revision after preview and before 加入词典.
  const { backend, user, destination, current } = await sourceAndDestination();
  await selectBook(user, "开发术语");
  const accept = vi.spyOn(backend, "vocabularySuggestionAccept").mockResolvedValueOnce({
    kind: "refused",
    refusal: { kind: "failed", message: "profile_stale" },
  });
  await user.click(await screen.findByRole("button", { name: "加入「开发术语」" }));
  const hint = screen.getByTestId("suggestions-preflight");
  expect(hint).toHaveTextContent("词典已变化");
  expect(hint).not.toHaveTextContent("profile_stale");
  expect(current().id).toBe(INBOX);
  await act(() =>
    backend.dictionaryManage(current(), { kind: "rename", id: destination().id, name: "新目标" }),
  );
  await user.click(await screen.findByRole("button", { name: "加入「新目标」" }));
  await screen.findByText("已加入「新目标」");
  expect(accept).toHaveBeenCalledTimes(2);
  expect(current().id).toBe(INBOX);
  expect(await backend.dictionaryEntries(destination())).toHaveLength(3);
});

it("regression: choices only submit a validated destination snapshot, with retry and no stale redirect", async () => {
  const { backend, user, current } = await sourceAndDestination();
  vi.spyOn(backend, "dictionaryEntries").mockRejectedValueOnce(new Error("profile_read"));
  await selectBook(user, "开发术语");
  expect(await screen.findByRole("button", { name: "暂时无法加入" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "重新读取" }));
  expect(await screen.findByRole("button", { name: "加入「开发术语」" })).toBeEnabled();
  await selectBook(user, "个人词典");
  expect(target()).toHaveAccessibleName(/个人词典/);
  expect(current().id).toBe(INBOX);
});

it("regression: the review follows keyboard row selection and shows the correct conflict when switching books", async () => {
  const { backend, user, current, destination } = await sourceAndDestination();
  await user.click(screen.getByRole("radio", { name: "全部" }));
  await selectBook(user, "开发术语");
  const table = screen.getByRole("table", { name: "学习建议" });
  const rows = within(table).getAllByRole("row");
  const row = rows[1];
  if (!row) throw Error("Expected a suggestion");
  await user.click(row);
  row.focus();
  await user.keyboard("{ArrowDown}");
  expect(rows[2]).toHaveFocus();
  expect(rows[2]).toHaveTextContent("库伯内特斯");
  const hint = screen.getByTestId("suggestions-preflight");
  expect(hint).toHaveTextContent("版本工具");
  const link = within(hint).getByRole("button", { name: "查看词条" });
  await user.click(link);
  expect(await screen.findByRole("dialog", { name: "词条详情" })).toHaveTextContent("版本工具");
  await user.keyboard("{Escape}");
  expect(link).toHaveFocus();
  await act(() =>
    backend.dictionaryManage(current(), { kind: "rename", id: destination().id, name: "技术组" }),
  );
  await waitFor(() => expect(target()).toHaveAccessibleName(/技术组/));
  expect(current().id).toBe(INBOX);
});

it("regression: a refused pair can be retried after repairing an entry without reopening the page", async () => {
  // The core refused a stale, now disabled entry after a batch preview. Re-enabling
  // that same entry in its editor should clear the old refusal at the next revision.
  const { backend, user, current } = await sourceAndDestination();
  const word = { term: "飞书", heard_as: [], enabled: true };
  await act(() => backend.dictionaryManage(current(), { kind: "add", entry: word }));
  const id = backend.peek().dictionary[0]?.id;
  if (!id) throw Error("Missing entry");
  const refusal = {
    kind: "entry" as const,
    entry_id: id,
    term: word.term,
    clash: "disabled" as const,
  };
  vi.spyOn(backend, "vocabularySuggestionAccept").mockResolvedValueOnce({
    kind: "refused",
    refusal,
  });
  await user.click(screen.getByRole("button", { name: "加入词典" }));
  expect(await screen.findByText("词条「飞书」已停用，启用后才能加入。")).toBeInTheDocument();
  await act(() =>
    backend.dictionaryManage(current(), { kind: "update", id, entry: { ...word, enabled: false } }),
  );
  expect(screen.getByRole("button", { name: "暂时无法加入" })).toBeDisabled();
  await act(() => backend.dictionaryManage(current(), { kind: "update", id, entry: word }));
  expect(screen.getByTestId("suggestions-preflight")).not.toHaveTextContent("已停用");
  await user.click(screen.getByRole("button", { name: "加入词典" }));
  await waitFor(() => expect(backend.peek().dictionary[0]?.heard_as).toEqual(["非书"]));
});

it("regression: a late destination read cannot change a later choice or its preview", async () => {
  const { backend, user, destination, current } = await sourceAndDestination();
  const original = await backend.dictionaryEntries(destination());
  let finish!: (value: typeof original) => void;
  const late = new Promise<typeof original>((resolve) => {
    finish = resolve;
  });
  vi.spyOn(backend, "dictionaryEntries").mockReturnValueOnce(late);
  try {
    await user.click(screen.getByRole("radio", { name: "全部" }));
    await user.click(screen.getByRole("checkbox", { name: "全选" }));
    await selectBook(user, "开发术语");
    expect(screen.getByRole("button", { name: "暂时无法加入" })).toBeDisabled();
    await selectBook(user, "个人词典");
    expect(screen.getByTestId("suggestions-preflight")).toHaveTextContent("3 组新建");
    await act(async () => {
      finish(original);
      await late;
    });
    expect(target()).toHaveAccessibleName(/个人词典/);
    expect(screen.getByTestId("suggestions-preflight")).toHaveTextContent("3 组新建");
    expect(current().id).toBe(INBOX);
  } finally {
    finish(original);
  }
});
