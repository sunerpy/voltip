// Reduced motion (docs/mobile-rn.md §5): the system's switch, read at the start and followed after.
import { act, renderHook } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";

import { useReducedMotion } from "./motion";

afterEach(() => {
  jest.restoreAllMocks();
});

describe("reduced motion", () => {
  it("reads the system's switch, follows it, and stops listening with its last reader", async () => {
    let change: ((on: boolean) => void) | undefined;
    const remove = jest.fn();
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    const listen = jest
      .spyOn(AccessibilityInfo, "addEventListener")
      .mockImplementation((_: string, handler: (on: boolean) => void) => {
        change = handler;
        return { remove };
      });
    const first = await renderHook(() => useReducedMotion());
    const second = await renderHook(() => useReducedMotion());
    await act(async () => {
      await Promise.resolve();
    });
    expect(first.result.current).toBe(true);
    expect(second.result.current).toBe(true);
    expect(listen).toHaveBeenCalledTimes(1);
    await act(async () => {
      change?.(false);
      await Promise.resolve();
    });
    expect(first.result.current).toBe(false);
    await first.unmount();
    expect(remove).not.toHaveBeenCalled();
    await second.unmount();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("moves as usual when the system does not say", async () => {
    jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockRejectedValue(new Error("没有回答"));
    const { result } = await renderHook(() => useReducedMotion());
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toBe(false);
  });
});
