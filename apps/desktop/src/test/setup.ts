import "@testing-library/jest-dom/vitest";
import { cleanup, configure, getConfig } from "@testing-library/react";

// What the core has answered is on screen before a wait ends. React draws an answer in a
// `setImmediate`, and a wait whose element is there already ends after a zero timer: on a busy
// machine that timer came first, and a test went on to read a page that still had its defaults.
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

/** jsdom 27 under Node ≥ 22 leaves `window.localStorage` undefined; tests need a real Storage. */
class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

if (typeof window.localStorage !== "object") {
  const storage = new MemoryStorage();
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
}

/** The window the app opens with (tauri.conf.json). jsdom's own 1024 px is a narrow one, where the
 *  sidebar gives way to the page; a test of that sets its width itself. */
beforeEach(() => {
  window.innerWidth = 1280;
});

// jsdom has no canvas: without one a component draws nothing, instead of a warning per draw.
HTMLCanvasElement.prototype.getContext = () => null;

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});
