// The Xiaomi acceptance build exposed a debug switch on the everyday settings page.
// Exercise the replacement through Settings → Feedback, including the outbound draft.
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { FEEDBACK_MESSAGE_MAX } from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";

import { validate } from "../../../../services/feedback/src/validate";
import type { BubbleStatus } from "../backend/bubble";
import { fakeBubble } from "../test/fakeBubble";
import { nth, openSettingsRow, openTab, renderApp } from "../test/render";

const report = [
  "api=37 mode=direct connected=true",
  "phase=capture ms=12 result=systemFocus",
  "windows=3 apps=1 focus=system active=app cache=off",
  "global=skip windowRoot=skip activeRoot=skip owner=skip",
  "result=systemFocus action=skip connected=true",
].join("\n");
const other = "api=37 mode=swipe connected=false\nresult=unavailable action=skip connected=false";
const suffix = "\n\n[悬浮球粘贴日志]\n" + report;
const pasteReady = {
  enabled: true,
  running: true,
  permissions: { microphone: true, overlay: true, notifications: true },
  directPasteEnabled: true,
  pasteDisclosureAccepted: true,
  accessibilityEnabled: true,
};

async function open() {
  await openTab("settings");
  await openSettingsRow("settings-feedback");
  await screen.findByTestId("phone-feedback");
}

async function press(id: string) {
  await fireEvent.press(await screen.findByTestId(id));
}

async function describeIssue(text = "无法粘贴") {
  await fireEvent.changeText(screen.getByTestId("feedback-message"), text);
}

async function setup(backend = new MockBackend({ role: "phone" })) {
  const bubble = fakeBubble(pasteReady);
  const view = await renderApp({ bubble, backend });
  await open();
  await press("feedback-paste-toggle");
  return { ...view, bubble };
}

async function capture(backend?: MockBackend) {
  const view = await setup(backend);
  await press("feedback-paste-record");
  await act(async () => view.bubble.publish({ pasteDebugLog: report }));
  await screen.findByTestId("feedback-paste-log");
  return view;
}

describe("opt-in paste reports", () => {
  it("regression: paste debugging is opt-in, selectable and never written back", async () => {
    const bubble = fakeBubble(pasteReady);
    await renderApp({ bubble });
    await open();
    expect(await screen.findByTestId("feedback-paste-toggle")).toHaveTextContent(/悬浮球粘贴日志/);
    expect(screen.queryByTestId("feedback-paste-record")).toBeNull();
    await press("feedback-paste-toggle");
    expect(bubble.recordPaste).not.toHaveBeenCalled();
    expect(screen.getByTestId("feedback-paste-record")).toHaveTextContent(/开始记录/);
    await press("feedback-paste-record");
    expect(bubble.recordPaste).toHaveBeenCalledWith(true);
    expect(await screen.findByTestId("feedback-paste-waiting")).toHaveTextContent(/悬浮球/);
    await act(async () => bubble.publish({ pasteDebugLog: report }));
    const log = await screen.findByTestId("feedback-paste-log");
    expect(log).toHaveProp("selectable", true);
    expect(log).toHaveTextContent(report, { normalizer: (s) => s });
    expect(screen.getByTestId("feedback-paste-include")).not.toBeChecked();
    await press("feedback-paste-record");
    expect(bubble.recordPaste).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId("feedback-paste-log")).toBeNull();
    expect(screen.queryByTestId("feedback-paste-waiting")).toBeNull();
    expect(bubble.openAccessibilitySettings).not.toHaveBeenCalled();
    expect(bubble.configure).not.toHaveBeenCalledWith(
      expect.objectContaining({ pasteDebugLog: expect.anything() }),
    );
  });

  it("offers paste recording only with a running bubble and a paste mode", async () => {
    const bubble = fakeBubble({
      ...pasteReady,
      running: false,
      permissions: { ...pasteReady.permissions, overlay: false },
    });
    await renderApp({ bubble });
    await open();
    expect(screen.queryByTestId("feedback-paste-toggle")).toBeNull();
    await act(async () =>
      bubble.publish({
        running: true,
        permissions: pasteReady.permissions,
        directPasteEnabled: false,
      }),
    );
    expect(screen.queryByTestId("feedback-paste-toggle")).toBeNull();
    await act(async () => bubble.publish({ pasteEnabled: true }));
    await press("feedback-paste-toggle");
    await press("feedback-paste-record");
    await act(async () => bubble.publish({ pasteEnabled: false }));
    await press("feedback-paste-record");
    expect(bubble.peek().pasteDebugEnabled).toBe(false);
    expect(screen.queryByTestId("feedback-paste-toggle")).toBeNull();
  });

  it("regression: a preview alone never submits a diagnostic log", async () => {
    const { backend, bubble } = await capture();
    await describeIssue();
    await press("feedback-send");
    await screen.findByText("反馈已发送，谢谢");
    expect(backend.feedbackSent).toHaveLength(1);
    expect(backend.feedbackSent[0]?.message).toBe("无法粘贴");
    expect(bubble.recordPaste).toHaveBeenLastCalledWith(false);
  });

  it("regression: feedback sends only the exact report explicitly attached by the user", async () => {
    const { backend, bubble } = await capture();
    await press("feedback-paste-include");
    expect(screen.getByTestId("feedback-send")).toBeDisabled();
    await describeIssue("  无法粘贴  ");
    expect(screen.getByTestId("feedback-count")).toHaveTextContent(
      `${"无法粘贴".length + suffix.length} / 5000`,
    );
    await press("feedback-send");
    await screen.findByText("反馈已发送，谢谢");
    expect(backend.feedbackSent).toEqual([
      { kind: "bug", message: "无法粘贴" + suffix, contact: null, locale: "zh-CN", log: true },
    ]);
    expect(bubble.peek().pasteDebugLog).toBeUndefined();
  });

  it("lets the user withdraw a report without modifying their description", async () => {
    const { backend } = await capture();
    await describeIssue();
    await press("feedback-paste-include");
    await press("feedback-paste-include");
    expect(screen.getByTestId("feedback-message")).toHaveProp("value", "无法粘贴");
    await press("feedback-send");
    await screen.findByText("反馈已发送，谢谢");
    expect(backend.feedbackSent[0]?.message).toBe("无法粘贴");
  });

  it("regression: a new report cannot inherit consent to send an older one", async () => {
    const { backend, bubble } = await capture();
    await describeIssue();
    await press("feedback-paste-include");
    await act(async () => bubble.publish({ pasteDebugLog: other }));
    expect(await screen.findByTestId("feedback-paste-include")).not.toBeChecked();
    await press("feedback-send");
    await screen.findByText("反馈已发送，谢谢");
    expect(backend.feedbackSent[0]?.message).toBe("无法粘贴");
  });

  it("regression: selected paste logs respect the message limit without truncation", async () => {
    const { backend } = await capture();
    const fits = "字".repeat(FEEDBACK_MESSAGE_MAX - suffix.length - 2) + "🎧";
    await describeIssue(fits + "字");
    await press("feedback-paste-include");
    expect(screen.getByTestId("feedback-paste-limit")).toBeOnTheScreen();
    expect(screen.getByTestId("feedback-send")).toBeDisabled();
    expect(screen.getByTestId("feedback-message")).toHaveProp("value", fits + "字");
    await describeIssue(fits);
    expect(screen.queryByTestId("feedback-paste-limit")).toBeNull();
    await press("feedback-send");
    await screen.findByText("反馈已发送，谢谢");
    expect(backend.feedbackSent[0]?.message).toBe(fits + suffix);
    // The worker sees the same UTF-16 boundary. This runs its real validator
    // in-process, without a network request or a developer notification.
    const sent = backend.feedbackSent[0];
    expect(validate(sent)).toMatchObject({ ok: true, feedback: { message: fits + suffix } });
    expect(validate({ ...sent, message: fits + suffix + "字" })).toEqual({
      ok: false,
      field: "message",
    });
  });

  it("never attaches a malformed report or sends it through a public issue link", async () => {
    const { backend, bubble } = await capture(
      new MockBackend({ role: "phone", feedback: "not_configured" }),
    );
    expect(screen.queryByTestId("feedback-paste-include")).toBeNull();
    await press("feedback-open-issue");
    expect(backend.linksOpened).toEqual(["feedback"]);
    expect(backend.feedbackSent).toHaveLength(0);
    await act(async () => bubble.publish({ pasteDebugLog: "api=37 result=private_text" }));
    expect(screen.queryByTestId("feedback-paste-log")).toBeNull();
    expect(screen.queryByText(/private_text/)).toBeNull();
  });

  it.each(["feedback-paste-toggle", "feedback-kind-idea", "back"])(
    "ends recording and discards the selected report on %s",
    async (id) => {
      const { bubble } = await capture();
      await press("feedback-paste-include");
      if (id === "back") await fireEvent.press(nth(screen.getAllByLabelText("返回"), 0));
      else await press(id);
      await waitFor(() => expect(bubble.recordPaste).toHaveBeenLastCalledWith(false));
      expect(bubble.peek().pasteDebugLog).toBeUndefined();
      expect(screen.queryByTestId("feedback-paste-log")).toBeNull();
    },
  );

  it("keeps recording controls and old previews out of other feedback types", async () => {
    const { backend } = await capture();
    await describeIssue();
    await press("feedback-paste-include");
    await press("feedback-kind-idea");
    expect(screen.queryByTestId("feedback-paste-toggle")).toBeNull();
    await press("feedback-kind-bug");
    expect(screen.queryByTestId("feedback-paste-include")).toBeNull();
    await press("feedback-kind-other");
    await press("feedback-send");
    await screen.findByText("反馈已发送，谢谢");
    expect(backend.feedbackSent[0]?.message).toBe("无法粘贴");
  });

  it("ignores a late stop acknowledgement after debugging has been switched back on", async () => {
    const { bubble } = await capture();
    const stopped = { ...bubble.peek(), pasteDebugEnabled: false };
    delete stopped.pasteDebugLog;
    let release!: (value: BubbleStatus) => void;
    const delayed = new Promise<BubbleStatus>((resolve) => {
      release = resolve;
    });
    bubble.recordPaste.mockReturnValueOnce(delayed);
    await press("feedback-paste-record");
    expect(screen.queryByTestId("feedback-paste-log")).toBeNull();
    await press("feedback-paste-record");
    await act(async () => bubble.publish({ pasteDebugLog: other }));
    await screen.findByTestId("feedback-paste-log");
    await act(async () => {
      release(stopped);
      await delayed;
    });
    expect(screen.getByTestId("feedback-paste-log")).toHaveTextContent(other, {
      normalizer: (text) => text,
    });
  });

  it("hides the paste debug log after stopping the bubble", async () => {
    const { bubble } = await capture();
    await press("feedback-paste-include");
    await act(async () =>
      bubble.publish({ enabled: false, running: false, pasteDebugEnabled: false }),
    );
    expect(screen.queryByTestId("feedback-paste-toggle")).toBeNull();
    expect(screen.queryByTestId("feedback-paste-log")).toBeNull();
  });

  it("regression: a failed refresh after a bubble change cannot revive a stale debug log", async () => {
    const { bubble } = await capture();
    await press("feedback-paste-include");
    const old = bubble.peek();
    let release!: (value: BubbleStatus) => void;
    const late = new Promise<BubbleStatus>((resolve) => {
      release = resolve;
    });
    bubble.status.mockReturnValueOnce(late);
    await act(async () => {
      bubble.changed();
    });
    expect(screen.queryByTestId("feedback-paste-log")).toBeNull();
    bubble.status.mockRejectedValueOnce(new Error("unavailable"));
    await act(async () => {
      bubble.changed();
    });
    await act(async () => {
      release(old);
      await late;
    });
    expect(screen.queryByTestId("feedback-paste-log")).toBeNull();
    await act(async () => {
      bubble.changed();
    });
    expect(await screen.findByTestId("feedback-paste-include")).not.toBeChecked();
    bubble.status.mockRejectedValueOnce(new Error("unavailable"));
    await press("feedback-paste-record");
    expect(screen.queryByTestId("feedback-paste-log")).toBeNull();
    expect(bubble.peek().pasteDebugEnabled).toBe(false);
  });

  it("rejects a stale selected report if the service changed before submission", async () => {
    const { bubble, backend } = await capture();
    await describeIssue();
    await press("feedback-paste-include");
    bubble.status.mockResolvedValueOnce({ ...bubble.peek(), pasteDebugLog: other });
    await press("feedback-send");
    expect(await screen.findByTestId("feedback-paste-changed")).toBeOnTheScreen();
    expect(backend.feedbackSent).toHaveLength(0);
    expect(screen.getByTestId("feedback-message")).toHaveProp("value", "无法粘贴");
  });

  it("keeps a selected report on network failure and clears it after partial success", async () => {
    const { backend, bubble } = await capture();
    const send = jest
      .spyOn(backend, "feedbackSubmit")
      .mockRejectedValueOnce(new Error("server"))
      .mockRejectedValueOnce(new Error("attachments"));
    await describeIssue();
    await press("feedback-paste-include");
    await press("feedback-send");
    await screen.findByTestId("feedback-error");
    expect(screen.getByTestId("feedback-paste-include")).toBeChecked();
    await press("feedback-send");
    await waitFor(() => expect(screen.getByTestId("feedback-message")).toHaveProp("value", ""));
    expect(send.mock.calls[0]?.[0].message).toBe("无法粘贴" + suffix);
    expect(send.mock.calls[1]?.[0].message).toBe("无法粘贴" + suffix);
    expect(screen.queryByTestId("feedback-paste-log")).toBeNull();
    expect(bubble.peek().pasteDebugLog).toBeUndefined();
  });
});

// A notification can close the bubble between the user's tap and the final read.
// The interruption must be visible even after the whole optional panel disappears.
it("regression: a lost bubble during submission stops the request and tells the user", async () => {
  const { backend, bubble } = await capture();
  await describeIssue();
  await press("feedback-paste-include");
  bubble.status.mockResolvedValueOnce({
    ...bubble.peek(),
    running: false,
    enabled: false,
    pasteDebugEnabled: false,
  });
  await press("feedback-send");
  expect(backend.feedbackSent).toHaveLength(0);
  expect(screen.queryByTestId("feedback-paste-toggle")).toBeNull();
  expect(screen.getByTestId("feedback-paste-changed")).toHaveTextContent(/尚未发送/);
});

it("regression: the form reports an interrupted send even if a new status read wins", async () => {
  const { backend, bubble } = await capture();
  await describeIssue();
  await press("feedback-paste-include");
  let release!: (value: BubbleStatus) => void;
  const delayed = new Promise<BubbleStatus>((resolve) => {
    release = resolve;
  });
  bubble.status.mockReturnValueOnce(delayed);
  await press("feedback-send");
  expect(screen.getByTestId("feedback-message")).toHaveProp("editable", false);
  expect(screen.getByTestId("feedback-contact")).toHaveProp("editable", false);
  await act(async () => {
    bubble.changed();
  });
  await act(async () => {
    release(bubble.peek());
    await delayed;
  });
  expect(backend.feedbackSent).toHaveLength(0);
  expect(screen.getByTestId("feedback-paste-changed")).toHaveTextContent(/尚未发送/);
});

it("regression: an old status cannot disarm a recording still waiting to start", async () => {
  const { bubble } = await setup();
  let release!: (value: BubbleStatus) => void;
  const delayed = new Promise<BubbleStatus>((resolve) => {
    release = resolve;
  });
  bubble.recordPaste.mockReturnValueOnce(delayed);
  await press("feedback-paste-record");
  await act(async () => {
    bubble.changed();
  });
  await act(async () => {
    const next = { ...bubble.peek(), pasteDebugEnabled: true };
    bubble.publish(next);
    release(next);
    await delayed;
  });
  expect(bubble.recordPaste).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("feedback-paste-waiting")).toBeOnTheScreen();
  await act(async () => bubble.publish({ pasteDebugLog: report }));
  expect(screen.getByTestId("feedback-paste-log")).toHaveTextContent(report, {
    normalizer: (s) => s,
  });
});

it("regression: leaving while start is pending schedules a stop and discards late results", async () => {
  const { bubble } = await setup();
  let release!: (value: BubbleStatus) => void;
  const delayed = new Promise<BubbleStatus>((resolve) => {
    release = resolve;
  });
  bubble.recordPaste.mockReturnValueOnce(delayed);
  await press("feedback-paste-record");
  await fireEvent.press(nth(screen.getAllByLabelText("返回"), 0));
  await waitFor(() => expect(bubble.recordPaste).toHaveBeenLastCalledWith(false));
  await act(async () => {
    release({ ...pasteReady, ...bubble.peek(), pasteDebugEnabled: true, pasteDebugLog: report });
    await delayed;
  });
  await press("settings-feedback");
  await press("feedback-paste-toggle");
  expect(screen.queryByTestId("feedback-paste-log")).toBeNull();
});

it("regression: a rejected final read never posts a plain report in place of an attached one", async () => {
  const { backend, bubble } = await capture();
  await describeIssue();
  await press("feedback-paste-include");
  const send = jest.spyOn(backend, "feedbackSubmit");
  bubble.status.mockRejectedValueOnce(new Error("read failed"));
  await press("feedback-send");
  expect(await screen.findByTestId("feedback-paste-changed")).toBeOnTheScreen();
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByTestId("feedback-message")).toHaveProp("value", "无法粘贴");
  await act(async () => {
    bubble.changed();
  });
  expect(await screen.findByTestId("feedback-paste-include")).not.toBeChecked();
});

it("regression: cancelling a pending submission never contacts the feedback service", async () => {
  const { backend, bubble } = await capture();
  await describeIssue();
  await press("feedback-paste-include");
  let release!: (value: BubbleStatus) => void;
  const held = new Promise<BubbleStatus>((resolve) => {
    release = resolve;
  });
  const before = bubble.peek();
  const send = jest.spyOn(backend, "feedbackSubmit");
  bubble.status.mockReturnValueOnce(held);
  await press("feedback-send");
  await fireEvent.press(nth(screen.getAllByLabelText("返回"), 0));
  await waitFor(() => expect(bubble.recordPaste).toHaveBeenLastCalledWith(false));
  await act(async () => {
    release(before);
    await held;
  });
  expect(send).not.toHaveBeenCalled();
});
