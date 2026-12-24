// 设置 › 反馈 on the phone (docs/feedback.md): a kind, the words, a contact and up to three files
// from the photo picker, with the exact diagnostics shown before anything is sent. The shell posts
// the report; a build without an endpoint offers the repository's issue page instead.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { logSpan } from "@voltip/shared";
import { MOCK_LOG, MockBackend } from "@voltip/shared/mock";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";

import { nth, openSettingsRow, openTab, renderApp } from "../test/render";

const pick = jest.mocked(ImagePicker.launchImageLibraryAsync);
const file = jest.mocked(File);

/** The picker hands over these files; each reads as `bytes` bytes. */
function picked(...assets: { name: string; type: string; size: number }[]) {
  file.mockImplementation(
    (uri) =>
      ({
        arrayBuffer: () => {
          const asset = assets.find((a) => `file:///${a.name}` === uri);
          return Promise.resolve(new ArrayBuffer(asset?.size ?? 0));
        },
      }) as unknown as File,
  );
  pick.mockResolvedValueOnce({
    canceled: false,
    assets: assets.map((a) => ({
      uri: `file:///${a.name}`,
      fileName: a.name,
      mimeType: a.type,
      fileSize: a.size,
      width: 1,
      height: 1,
    })),
  });
}

async function openFeedback() {
  await openTab("settings");
  await openSettingsRow("settings-feedback");
  return screen.findByTestId("phone-feedback");
}

afterEach(() => {
  pick.mockReset();
  pick.mockResolvedValue({ canceled: true, assets: null });
  file.mockReset();
});

describe("设置 › 反馈", () => {
  it("shows what goes along, sends the kind, the words and the contact, and goes back", async () => {
    const { backend } = await renderApp();
    const page = await openFeedback();
    const attached = within(page).getByTestId("feedback-attached");
    expect(await within(attached).findByText("版本")).toBeOnTheScreen();
    expect(within(attached).getByText("界面语言")).toBeOnTheScreen();
    expect(within(page).getByTestId("feedback-send")).toBeDisabled();
    await fireEvent.press(within(page).getByTestId("feedback-kind-idea"));
    await fireEvent.changeText(within(page).getByTestId("feedback-message"), "希望支持粤语");
    expect(within(page).getByTestId("feedback-count")).toHaveTextContent(/^6 \//);
    await fireEvent.changeText(
      within(page).getByTestId("feedback-contact"),
      "  user@example.test ",
    );
    await fireEvent.press(within(page).getByTestId("feedback-send"));
    expect(await screen.findByText("反馈已发送，谢谢")).toBeOnTheScreen();
    expect(backend.feedbackSent).toEqual([
      expect.objectContaining({
        kind: "idea",
        message: "希望支持粤语",
        contact: "user@example.test",
        locale: "zh-CN",
      }),
    ]);
    expect(backend.feedbackSent[0]).not.toHaveProperty("attachments");
    await waitFor(() => {
      expect(screen.queryByTestId("phone-feedback")).toBeNull();
    });
    expect(screen.getByTestId("phone-about")).toBeOnTheScreen();
  });

  it("attaches files from the picker in order, refuses one it cannot take, and removes one", async () => {
    const { backend } = await renderApp();
    const page = await openFeedback();
    const list = within(page).getByTestId("feedback-attachments");
    // A picker closed without a choice changes nothing.
    await fireEvent.press(within(list).getByTestId("feedback-attach"));
    await waitFor(() => {
      expect(pick).toHaveBeenCalledTimes(1);
    });
    expect(within(list).queryAllByTestId("feedback-attachment")).toHaveLength(0);
    picked(
      { name: "screen.png", type: "image/png", size: 2048 },
      { name: "clip.mp4", type: "video/mp4", size: 4096 },
      { name: "notes.pdf", type: "application/pdf", size: 10 },
      { name: "after.png", type: "image/png", size: 10 },
    );
    await fireEvent.press(within(list).getByTestId("feedback-attach"));
    await waitFor(() => {
      expect(within(list).getAllByTestId("feedback-attachment")).toHaveLength(2);
    });
    expect(pick).toHaveBeenLastCalledWith(expect.objectContaining({ selectionLimit: 3 }));
    expect(within(page).getByTestId("feedback-refusal")).toHaveTextContent(
      "「notes.pdf」不能附上：只支持 PNG、JPEG、GIF、WebP 图片和 MP4、WebM、MOV 视频。",
    );
    expect(backend.feedbackStaged.map((a) => a.name)).toEqual(["screen.png", "clip.mp4"]);
    await fireEvent.press(within(list).getByLabelText("移除 screen.png"));
    await waitFor(() => {
      expect(backend.feedbackStaged.map((a) => a.name)).toEqual(["clip.mp4"]);
    });
    expect(within(page).queryByTestId("feedback-refusal")).toBeNull();
    // The shell refuses an empty file; the reason names it.
    picked({ name: "empty.png", type: "image/png", size: 0 });
    await fireEvent.press(within(list).getByTestId("feedback-attach"));
    expect(await within(page).findByTestId("feedback-refusal")).toHaveTextContent(/「empty.png」/);
    await fireEvent.changeText(within(page).getByTestId("feedback-message"), "录屏里能看到问题");
    await fireEvent.press(within(page).getByTestId("feedback-send"));
    expect(await screen.findByText("反馈已发送，谢谢")).toBeOnTheScreen();
    expect(backend.feedbackSent[0]?.attachments).toEqual(["attachment-2"]);
  });

  it("keeps the report when the service fails", async () => {
    await renderApp({ mock: { feedback: "server" } });
    const page = await openFeedback();
    await fireEvent.changeText(within(page).getByTestId("feedback-message"), "闪退了");
    await fireEvent.press(within(page).getByTestId("feedback-send"));
    expect(await within(page).findByTestId("feedback-error")).toHaveTextContent(
      "反馈服务出错了，请稍后重试。",
    );
    expect(within(page).getByTestId("feedback-message")).toHaveProp("value", "闪退了");
  });

  it("clears the report when it went out and only a file did not follow", async () => {
    const { backend: partial } = await renderApp({ mock: { feedback: "attachments" } });
    const page = await openFeedback();
    picked({ name: "screen.png", type: "image/png", size: 64 });
    await fireEvent.press(within(page).getByTestId("feedback-attach"));
    await waitFor(() => {
      expect(within(page).getAllByTestId("feedback-attachment")).toHaveLength(1);
    });
    await fireEvent.changeText(within(page).getByTestId("feedback-message"), "附件传不上");
    await fireEvent.press(within(page).getByTestId("feedback-send"));
    expect(await within(page).findByTestId("feedback-error")).toHaveTextContent(
      "反馈已发送，但附件没有传完整。",
    );
    // The report went out: sending again would send it twice.
    expect(partial.feedbackSent).toHaveLength(1);
    expect(within(page).getByTestId("feedback-message")).toHaveProp("value", "");
    expect(within(page).queryAllByTestId("feedback-attachment")).toHaveLength(0);
  });

  it("offers the issue page in a build without an endpoint, and says when the page cannot open", async () => {
    const backend = new MockBackend({ role: "phone", feedback: "not_configured" });
    await renderApp({ backend });
    const page = await openFeedback();
    expect(
      await within(page).findByText("此版本未配置反馈地址，可以在 GitHub 上提交 Issue。"),
    ).toBeOnTheScreen();
    expect(within(page).queryByTestId("feedback-attachments")).toBeNull();
    expect(within(page).queryByTestId("feedback-send")).toBeNull();
    await fireEvent.press(within(page).getByTestId("feedback-open-issue"));
    expect(backend.linksOpened).toEqual(["feedback"]);
    jest.spyOn(backend, "projectLinkOpen").mockRejectedValueOnce(new Error("没有浏览器"));
    await fireEvent.press(within(page).getByTestId("feedback-open-issue"));
    expect(await screen.findByText(/没有浏览器/)).toBeOnTheScreen();
  });

  it("says the service is unreachable when the diagnostics cannot be read", async () => {
    const backend = new MockBackend({ role: "phone" });
    jest.spyOn(backend, "feedbackDiagnostics").mockRejectedValue(new Error("offline"));
    await renderApp({ backend });
    const page = await openFeedback();
    expect(await within(page).findByTestId("feedback-error")).toHaveTextContent(
      "反馈服务出错了，请稍后重试。",
    );
    expect(within(page).getByText("正在读取要附带的信息…")).toBeOnTheScreen();
    await fireEvent.changeText(within(page).getByTestId("feedback-message"), "看不到诊断信息");
    expect(within(page).getByTestId("feedback-send")).toBeDisabled();
  });

  it("names a picked file that came without a name, a type or a size, and takes an empty pick as none", async () => {
    await renderApp();
    const page = await openFeedback();
    const list = within(page).getByTestId("feedback-attachments");
    pick.mockResolvedValueOnce({
      canceled: false,
      assets: [],
    } as unknown as ImagePicker.ImagePickerResult);
    await fireEvent.press(within(list).getByTestId("feedback-attach"));
    await waitFor(() => {
      expect(pick).toHaveBeenCalledTimes(1);
    });
    expect(within(page).queryByTestId("feedback-refusal")).toBeNull();
    pick.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: "file:///x", width: 1, height: 1 }],
    });
    await fireEvent.press(within(list).getByTestId("feedback-attach"));
    expect(await within(page).findByTestId("feedback-refusal")).toHaveTextContent(
      /「attachment-1」/,
    );
  });

  it("takes a file off the list even when the shell could not drop it", async () => {
    const { backend } = await renderApp();
    const page = await openFeedback();
    picked({ name: "screen.png", type: "image/png", size: 64 });
    await fireEvent.press(within(page).getByTestId("feedback-attach"));
    await waitFor(() => {
      expect(within(page).getAllByTestId("feedback-attachment")).toHaveLength(1);
    });
    const remove = jest
      .spyOn(backend, "feedbackAttachmentRemove")
      .mockRejectedValueOnce(new Error("gone"));
    await fireEvent.press(within(page).getByLabelText("移除 screen.png"));
    await waitFor(() => {
      expect(remove).toHaveBeenCalled();
    });
    expect(within(page).queryAllByTestId("feedback-attachment")).toHaveLength(0);
  });

  it("ignores the diagnostics when the page was left before they came", async () => {
    const backend = new MockBackend({ role: "phone" });
    let answer:
      | ((info: Awaited<ReturnType<MockBackend["feedbackDiagnostics"]>>) => void)
      | undefined;
    let fail: ((e: unknown) => void) | undefined;
    const real = backend.feedbackDiagnostics.bind(backend);
    jest
      .spyOn(backend, "feedbackDiagnostics")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      );
    await renderApp({ backend });
    await openFeedback();
    await fireEvent.press(nth(screen.getAllByLabelText("返回"), 0));
    expect(await screen.findByTestId("phone-about")).toBeOnTheScreen();
    await act(async () => {
      answer?.(await real("zh-CN"));
    });
    await fireEvent.press(screen.getByTestId("settings-feedback"));
    await screen.findByTestId("phone-feedback");
    await fireEvent.press(nth(screen.getAllByLabelText("返回"), 0));
    expect(await screen.findByTestId("phone-about")).toBeOnTheScreen();
    await act(async () => {
      fail?.(new Error("late"));
      await Promise.resolve();
    });
    expect(screen.queryByTestId("phone-feedback")).toBeNull();
  });

  it("closes no other page when it was left while the report was on its way", async () => {
    const backend = new MockBackend({ role: "phone" });
    let arrive: (() => void) | undefined;
    jest.spyOn(backend, "feedbackSubmit").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          arrive = () => {
            resolve({ id: "f-1", log: true });
          };
        }),
    );
    await renderApp({ backend });
    const page = await openFeedback();
    await fireEvent.changeText(within(page).getByTestId("feedback-message"), "按键没有反应");
    await waitFor(() => {
      expect(within(page).getByTestId("feedback-send")).toBeEnabled();
    });
    await fireEvent.press(within(page).getByTestId("feedback-send"));
    await fireEvent.press(nth(screen.getAllByLabelText("返回"), 0));
    expect(await screen.findByTestId("phone-about")).toBeOnTheScreen();
    await act(async () => {
      arrive?.();
      await Promise.resolve();
    });
    expect(await screen.findByText("反馈已发送，谢谢")).toBeOnTheScreen();
    expect(screen.getByTestId("phone-about")).toBeOnTheScreen();
  });

  it("says why the issue page did not open when the shell gives a plain reason", async () => {
    const backend = new MockBackend({ role: "phone", feedback: "not_configured" });
    await renderApp({ backend });
    const page = await openFeedback();
    jest.spyOn(backend, "projectLinkOpen").mockRejectedValueOnce("没有浏览器");
    await fireEvent.press(await within(page).findByTestId("feedback-open-issue"));
    expect(await screen.findByText(/没有浏览器/)).toBeOnTheScreen();
  });

  /** docs/feedback.md 「运行日志」. */
  it("the app log goes along by itself, can be read and shared first, and can be left out", async () => {
    const { backend } = await renderApp();
    let page = await openFeedback();
    const row = await within(page).findByTestId("feedback-log");
    expect(within(row).getByText(`${logSpan(MOCK_LOG)} · 86 KB`)).toBeOnTheScreen();
    expect(within(row).getByTestId("feedback-log-include")).toBeChecked();
    await fireEvent.press(within(row).getByTestId("feedback-log-view"));
    const dialog = await screen.findByTestId("feedback-log-dialog");
    for (const line of MOCK_LOG.text.trimEnd().split("\n"))
      expect(within(dialog).getByText(line)).toBeOnTheScreen();
    await fireEvent.press(within(dialog).getByText("分享"));
    expect(backend.logsOpened).toBe(1);
    jest.spyOn(backend, "logsOpen").mockRejectedValueOnce(new Error("no log is kept"));
    await fireEvent.press(within(dialog).getByText("分享"));
    expect(await screen.findByText("无法打开运行日志")).toBeOnTheScreen();
    await fireEvent.press(within(dialog).getByLabelText("关闭"));
    await fireEvent.changeText(within(page).getByTestId("feedback-message"), "没有反应");
    await fireEvent.press(within(page).getByTestId("feedback-send"));
    expect(await screen.findByText("反馈已发送，谢谢")).toBeOnTheScreen();
    expect(backend.feedbackSent[0]).toMatchObject({ message: "没有反应", log: true });

    await fireEvent.press(await screen.findByTestId("settings-feedback"));
    page = await screen.findByTestId("phone-feedback");
    await fireEvent.press(await within(page).findByTestId("feedback-log-include"));
    expect(within(page).getByTestId("feedback-log-include")).not.toBeChecked();
    await fireEvent.changeText(within(page).getByTestId("feedback-message"), "不附日志");
    await fireEvent.press(within(page).getByTestId("feedback-send"));
    await waitFor(() => {
      expect(backend.feedbackSent[1]).toMatchObject({ message: "不附日志", log: false });
    });
  });

  it("says when the log did not arrive, and when there is none", async () => {
    const { backend } = await renderApp({ mock: { feedback: "log_lost" } });
    const page = await openFeedback();
    await within(page).findByTestId("feedback-log-include");
    await fireEvent.changeText(within(page).getByTestId("feedback-message"), "没有反应");
    await fireEvent.press(within(page).getByTestId("feedback-send"));
    expect(await screen.findByText("反馈已发送，但运行日志没有传完整。")).toBeOnTheScreen();
    jest.spyOn(backend, "feedbackLog").mockRejectedValueOnce(new Error("disk"));
    await fireEvent.press(await screen.findByTestId("settings-feedback"));
    expect(await screen.findByText("尚无运行日志。")).toBeOnTheScreen();
    expect(screen.queryByTestId("feedback-log-include")).toBeNull();
  });
});
