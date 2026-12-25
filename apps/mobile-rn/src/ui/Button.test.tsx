// The app's buttons: Paper's with a full touch target, and the wide one whose label wraps and which
// refuses presses while it is busy.
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { PaperProvider } from "react-native-paper";

import { appTheme } from "../theme/themes";
import { ActionButton, Button, IconButton } from "./Button";

const LABEL = "使用已配置的一个名称相当长的自定义服务商";

describe("the buttons", () => {
  it("take at least 44 dp to touch, and the wide one's label wraps instead of being cut", async () => {
    await render(
      <PaperProvider theme={appTheme("light")}>
        <Button testID="paper">保存</Button>
        <ActionButton testID="wide" onPress={jest.fn()}>
          {LABEL}
        </ActionButton>
      </PaperProvider>,
    );
    // Paper draws 40 dp.
    expect(screen.getByTestId("paper")).toHaveProp("hitSlop", { top: 4, bottom: 4 });
    const style = StyleSheet.flatten(screen.getByTestId("wide").props.style) as {
      minHeight?: number;
      maxHeight?: number;
    };
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
    expect(style.maxHeight).toBeUndefined();
    expect(screen.getByText(LABEL).props.numberOfLines).toBeUndefined();
  });

  it("an icon alone takes 44 dp too", async () => {
    await render(
      <PaperProvider theme={appTheme("light")}>
        <IconButton testID="icon" icon="pencil-outline" accessibilityLabel="编辑" />
      </PaperProvider>,
    );
    const box = StyleSheet.flatten(screen.getByTestId("icon-container").props.style) as {
      width?: number;
      height?: number;
    };
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  });

  it("the wide one is pressed once it is neither busy nor disabled", async () => {
    const onPress = jest.fn();
    const view = (props: { busy?: boolean; disabled?: boolean }) => (
      <PaperProvider theme={appTheme("light")}>
        <ActionButton mode="contained" icon="check" onPress={onPress} {...props}>
          保存
        </ActionButton>
      </PaperProvider>
    );
    const { rerender } = await render(view({ busy: true }));
    const button = () => screen.getByRole("button", { name: "保存" });
    expect(button()).toBeBusy();
    await fireEvent.press(button());
    await rerender(view({ disabled: true }));
    expect(button()).toBeDisabled();
    await fireEvent.press(button());
    expect(onPress).not.toHaveBeenCalled();
    await rerender(view({}));
    await fireEvent.press(button());
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
