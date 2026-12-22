import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";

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
  window.innerWidth = 1152;
});

// jsdom has no canvas: without one a component draws nothing, instead of a warning per draw.
HTMLCanvasElement.prototype.getContext = () => null;

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});
