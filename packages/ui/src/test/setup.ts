import "@testing-library/jest-dom/vitest";
import { cleanup, configure, getConfig } from "@testing-library/react";

// A wait ends with the page settled: React draws an answer and runs the effects of what it drew
// (a dialog takes the focus) in a `setImmediate`, and a wait whose element is there already ends
// after a zero timer. On a busy machine that timer came first (apps/desktop's setup too).
const waits = getConfig();
const immediate = globalThis.setImmediate;
configure({
  asyncWrapper: (run) =>
    waits.asyncWrapper(async () => {
      const result: unknown = await run();
      await new Promise((drawn) => {
        immediate(drawn);
      });
      return result;
    }),
});

// jsdom has no canvas: without one a component draws nothing, instead of a warning per draw.
HTMLCanvasElement.prototype.getContext = () => null;

afterEach(() => {
  cleanup();
});
