import { MockBackend } from "../test/mock";
import { installErrorReports, placeOf } from "./error-reports";

describe("installErrorReports", () => {
  it("sends what nobody caught to the app's log, with the page and without the search", () => {
    const backend = new MockBackend();
    window.history.replaceState(null, "", "/history?q=张三");
    const uninstall = installErrorReports(window, backend);
    const error = new TypeError("x is undefined");
    delete error.stack;
    window.dispatchEvent(new ErrorEvent("error", { message: error.message, error }));
    window.dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "ResizeObserver loop completed with undelivered notifications.",
      }),
    );
    const rejection = Object.assign(new Event("unhandledrejection"), { reason: "not_configured" });
    window.dispatchEvent(rejection);
    expect(backend.pageErrors).toEqual([
      "uncaught on /history: TypeError: x is undefined",
      expect.stringMatching(/^uncaught on \/history: Error: Script error\./),
      "unhandled on /history: a refused command: not_configured",
    ]);
    uninstall();
    window.dispatchEvent(new ErrorEvent("error", { message: "later" }));
    expect(backend.pageErrors).toHaveLength(3);
    window.history.replaceState(null, "", "/");
  });

  it("names the pane of the settings window, whose address is behind the hash", () => {
    const backend = new MockBackend();
    window.history.replaceState(null, "", "/index.html#/settings-window/connect?q=张三");
    const uninstall = installErrorReports(window, backend);
    window.dispatchEvent(new ErrorEvent("error", { message: "x" }));
    expect(backend.pageErrors).toEqual([
      expect.stringMatching(/^uncaught on \/settings-window\/connect: Error: x/),
    ]);
    uninstall();
    window.history.replaceState(null, "", "/");
  });

  it("a log that cannot be reached is no further error", async () => {
    const pageError = vi.fn().mockRejectedValue(new Error("gone"));
    const uninstall = installErrorReports(window, { pageError });
    window.dispatchEvent(new ErrorEvent("error", { message: "x" }));
    await Promise.resolve();
    expect(pageError).toHaveBeenCalledOnce();
    uninstall();
  });

  it("placeOf keeps the page of an address", () => {
    expect(placeOf("/history?q=abc")).toBe("/history");
    expect(placeOf("/dictionary#x")).toBe("/dictionary");
    expect(placeOf("the window")).toBe("the window");
  });
});
