import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";

// jsdom has no canvas: without one a component draws nothing, instead of a warning per draw.
HTMLCanvasElement.prototype.getContext = () => null;

afterEach(() => {
  cleanup();
});
