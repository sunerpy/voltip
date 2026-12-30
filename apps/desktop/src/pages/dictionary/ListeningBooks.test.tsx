import { PERSONAL_DICTIONARY } from "@voltip/shared";
import { MockBackend, sampleDevices } from "@voltip/shared/mock";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/render";

async function setup(scene = false) {
  const user = userEvent.setup(),
    backend = new MockBackend({ devices: sampleDevices(1758700000), dictionary: [] });
  const latest = () => backend.peek().dictionary_profiles?.target ?? null;
  await backend.dictionaryManage(null, {
    kind: "add",
    entry: { term: "星禾", heard_as: ["星河"], enabled: true },
  });
  await backend.dictionaryManage(latest(), { kind: "create", name: "项目" });
  const project = latest()?.id;
  if (!project) throw Error("missing project dictionary");
  await backend.dictionaryManage(latest(), {
    kind: "add",
    entry: { term: "星合", heard_as: ["星河", "星和"], enabled: true },
  });
  await backend.dictionaryManage(latest(), { kind: "select", id: PERSONAL_DICTIONARY });
  if (scene)
    await backend.invoke("scenes_add", {
      scene: {
        name: "文档场景",
        enabled: true,
        match: { apps: ["docs"], title_contains: [] },
        overrides: { dictionary_ids: [project, PERSONAL_DICTIONARY] },
      },
    });
  renderApp({ path: "/dictionary", backend });
  await screen.findByRole("radio", { name: "项目" });
  const edit = async () => {
    await user.click(screen.getByRole("button", { name: "选择听写词典" }));
    return within(screen.getByRole("dialog", { name: "选择听写词典" }));
  };
  return { user, backend, project, edit };
}

it("regression: users can check multiple dictionaries and preview their order without a scene", async () => {
  const { user, backend, project, edit } = await setup();
  const dialog = await edit();
  expect(dialog.getByRole("checkbox", { name: "个人词典" })).toBeChecked();
  await user.click(dialog.getByRole("checkbox", { name: "项目" }));
  await user.click(dialog.getByRole("button", { name: "保存" }));
  await waitFor(() =>
    expect(backend.peek().dictionary_profiles?.additional_ids).toEqual([project]),
  );
  await user.type(screen.getByRole("textbox", { name: "识别文本" }), "星河和星和");
  await waitFor(() => expect(screen.getByTestId("corrected")).toHaveTextContent("星禾和星合"));
  expect(screen.getByTestId("corrected").querySelector("ins")).not.toBeNull();
  const again = await edit();
  await user.click(again.getByRole("button", { name: "提高「项目」的优先级" }));
  await user.click(again.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(screen.getByTestId("corrected")).toHaveTextContent("星合和星合"));
  expect(backend.peek().dictionary_profiles?.target.id).toBe(project);
  expect(backend.peek().dictionary_profiles?.additional_ids).toEqual([PERSONAL_DICTIONARY]);
});

it("regression: the old Advanced control was text only. Matching help runs a real entry and returns focus", async () => {
  const { user } = await setup();
  const help = screen.getByRole("button", { name: "匹配说明" });
  await user.click(help);
  const panel = within(screen.getByRole("dialog", { name: "匹配说明" }));
  expect(panel.getByText(/500/)).toBeVisible();
  await user.click(panel.getByRole("button", { name: "用例句试运行" }));
  expect(screen.getByRole("textbox", { name: "识别文本" })).toHaveFocus();
  await waitFor(() => expect(screen.getByTestId("corrected")).toHaveTextContent("星禾"));
  await user.click(help);
  await user.keyboard("{Escape}");
  expect(help).toHaveFocus();
});

it("regression: canceling a set edit never changes a dictionary or writes an empty selection", async () => {
  const { user, backend, edit } = await setup();
  const revision = backend.peek().dictionary_profiles?.target.revision;
  const d = await edit();
  await user.click(d.getByRole("checkbox", { name: "个人词典" }));
  expect(d.getByRole("button", { name: "保存" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(backend.peek().dictionary_profiles?.target.revision).toBe(revision);
});

it("regression: a test can compare an app's dictionary group without changing the live selection", async () => {
  const { user, backend } = await setup(true);
  const before = backend.peek().dictionary_profiles;
  await user.type(screen.getByRole("textbox", { name: "识别文本" }), "星河");
  await waitFor(() => expect(screen.getByTestId("corrected")).toHaveTextContent("星禾"));
  const scope = screen.getByRole("combobox", { name: "试运行场景" });
  await user.selectOptions(scope, "文档场景");
  await waitFor(() => expect(screen.getByTestId("corrected")).toHaveTextContent("星合"));
  expect(document.querySelector(".vocab-hit-list")).toHaveTextContent("星合");
  expect(backend.peek().dictionary_profiles).toEqual(before);
  await user.selectOptions(scope, "默认听写词典");
  await waitFor(() => expect(screen.getByTestId("corrected")).toHaveTextContent("星禾"));
});
it("regression: the app shortcut keeps an unsaved order safe, and moving a book to the top retains keyboard focus", async () => {
  const { user, edit } = await setup();
  const d = await edit();
  const link = d.getByRole("button", { name: "按应用设置" });
  expect(link).toBeEnabled();
  await user.click(d.getByRole("checkbox", { name: "项目" }));
  expect(link).toBeDisabled();
  await user.click(d.getByRole("button", { name: "提高「项目」的优先级" }));
  expect(d.getByRole("button", { name: "降低「项目」的优先级" })).toHaveFocus();
  await user.click(d.getByRole("checkbox", { name: "项目" }));
  expect(link).toBeEnabled();
});
