import type { TakeKind } from "@voltip/shared";
import { render, screen } from "@testing-library/react";
import { I18nProvider } from "../../i18n/I18nProvider";
import { KindBadge } from "./KindBadge";

const badge = (kind: TakeKind) => {
  const { unmount } = render(
    <I18nProvider locale="zh-CN">
      <KindBadge kind={kind} testId="kind" />
    </I18nProvider>,
  );
  const found = screen.queryByTestId("kind");
  const about = found && {
    text: found.textContent,
    icon: found.querySelector("svg")?.dataset["icon"],
    colour: [
      ...new Set((found.firstElementChild?.className ?? "").match(/(?<=-fn-)[a-z]+/g)),
    ].join(),
  };
  unmount();
  return about;
};

describe("KindBadge", () => {
  it("names what a take was for, in the colour and with the icon of that function", () => {
    expect(badge("dictation")).toBeNull();
    expect(badge("translate")).toEqual({ text: "翻译", icon: "translate", colour: "translate" });
    expect(badge("ask")).toEqual({ text: "AI 助手", icon: "ask", colour: "ask" });
  });

  it("a voice edit has a name and an icon of its own, in the question's colour", () => {
    expect(badge("edit")).toEqual({ text: "编辑", icon: "edit", colour: "ask" });
  });
});
