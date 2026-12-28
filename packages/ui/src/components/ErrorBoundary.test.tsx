import { render, screen } from "@testing-library/react";
import { ErrorBoundary } from "./ErrorBoundary";

function Part({ broken }: { broken: boolean }) {
  if (broken) throw new TypeError("x is undefined");
  return <p>内容</p>;
}

describe("ErrorBoundary", () => {
  it("shows something simpler in the place of a part that cannot be drawn, says what was thrown, and tries again on a new key", () => {
    // React reports the error too.
    const reported = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onError = vi.fn();
    const view = (broken: boolean, resetKey: number) => (
      <>
        <ErrorBoundary fallback={<p>出错了</p>} onError={onError} resetKey={resetKey}>
          <Part broken={broken} />
        </ErrorBoundary>
        <p>其余部分</p>
      </>
    );
    const { rerender } = render(view(false, 1));
    expect(screen.getByText("内容")).toBeInTheDocument();
    rerender(view(true, 1));
    expect(screen.queryByText("内容")).toBeNull();
    expect(screen.getByText("出错了")).toBeInTheDocument();
    expect(screen.getByText("其余部分")).toBeInTheDocument();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toMatch(/^TypeError: x is undefined\n.*Part/s);
    // The same key keeps what stands there; another one tries again.
    rerender(view(false, 1));
    expect(screen.getByText("出错了")).toBeInTheDocument();
    rerender(view(false, 2));
    expect(screen.getByText("内容")).toBeInTheDocument();
    reported.mockRestore();
  });
});
