import { type ErrorHandling, REPORT_TIMEOUT_MS, installErrorReports } from "./error-reports";

function handling() {
  let handler: ReturnType<ErrorHandling["getGlobalHandler"]>;
  const previous = jest.fn();
  handler = previous;
  const utils: ErrorHandling = {
    getGlobalHandler: () => handler,
    setGlobalHandler: (next) => {
      handler = next;
    },
  };
  return { utils, previous, raise: (error: unknown, fatal: boolean) => handler?.(error, fatal) };
}

const plain = (message: string) => {
  const error = new TypeError(message);
  delete error.stack;
  return error;
};

describe("installErrorReports", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("writes the error down before React Native ends the app over it", async () => {
    const { utils, previous, raise } = handling();
    let written = () => undefined as void;
    const pageError = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          written = resolve;
        }),
    );
    const uninstall = installErrorReports(utils, { pageError });
    const error = plain("x is undefined");
    raise(error, true);
    expect(pageError).toHaveBeenCalledWith("fatal: TypeError: x is undefined");
    expect(previous).not.toHaveBeenCalled();
    written();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(previous).toHaveBeenCalledTimes(1);
    expect(previous).toHaveBeenCalledWith(error, true);
    uninstall();
    raise(plain("later"), false);
    expect(pageError).toHaveBeenCalledTimes(1);
  });

  it("does not wait for a shell that gives no answer", () => {
    jest.useFakeTimers();
    const { utils, previous, raise } = handling();
    installErrorReports(utils, { pageError: () => new Promise<void>(() => undefined) });
    raise(plain("x"), false);
    jest.advanceTimersByTime(REPORT_TIMEOUT_MS);
    expect(previous).toHaveBeenCalledTimes(1);
  });

  it("is nothing where there is no global handler", () => {
    const pageError = jest.fn();
    installErrorReports(undefined, { pageError })();
    expect(pageError).not.toHaveBeenCalled();
  });
});
