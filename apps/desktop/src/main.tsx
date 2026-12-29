// First: the build this bundle is, before any of it runs (docs/dictation.md §33.4).
import "./ui-build";
import { isTauri } from "@tauri-apps/api/core";
import { type Backend, TauriBackend } from "@voltip/shared";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { installContextMenuPolicy } from "./app/context-menu";
import { installErrorReports } from "./app/error-reports";
import { startPreparedSettings } from "./app/settings-window";
import "./index.css";

async function createBackend(): Promise<Backend> {
  // `pnpm dev` in a browser: an in-memory core that auto-drives the phone side. `import.meta.env.DEV`
  // is a build-time constant, so a release build carries neither this branch nor the mock module.
  if (import.meta.env.DEV && !isTauri()) {
    const {
      MOCK_ENGINE_BUILTIN,
      MockBackend,
      mockOptionsFromQuery,
      sampleDevices,
      sampleHistory,
      sampleSuggestionTakes,
      sampleUsage,
      sampleVocabulary,
    } = await import("@voltip/shared/mock");
    const query = new URLSearchParams(window.location.search);
    // `?usage=near` (ok, near, out, count, unknown) previews the built-in service's day in that state.
    const usageState = query.get("usage");
    // `?history=suggestions` adds older polished takes, so the dictionary's learning suggestions
    // have pairs seen twice or more (its screenshots, docs/site/README.md), none of them in the
    // dictionary yet.
    const now = Date.now();
    const history =
      query.get("history") === "suggestions"
        ? { history: [...sampleHistory(now), ...sampleSuggestionTakes(now)] }
        : sampleVocabulary(now);
    return new MockBackend({
      ...history,
      autoPeer: { joinAfterMs: 20_000, confirmAfterMs: 6000, scanned: true },
      devices: sampleDevices(),
      // As in a release build: phones meet this computer on the built-in relay (docs/pairing.md
      // 「只走中继」).
      relay: { state: "connected", attempts: 0, source: "builtin" },
      // As in a release build, the built-in service previews while recording (docs/dictation.md §11.8).
      builtIn: {
        asr: { model: MOCK_ENGINE_BUILTIN.asr_model, key: true, preview: true },
        llm: { model: MOCK_ENGINE_BUILTIN.refine_model, key: true },
      },
      usage: sampleUsage(
        usageState === "near" ||
          usageState === "out" ||
          usageState === "count" ||
          usageState === "unknown"
          ? usageState
          : "ok",
      ),
      // `?refine=announced&keys=groq&keystore=fail…`: the built-in clean-up about to close, services
      // set up already, writes that fail; `?start=new`: a new install's first start.
      // `mockOptionsFromQuery` lists the parameters.
      ...mockOptionsFromQuery(query),
    });
  }
  return new TauriBackend();
}

// Windows test 2026-09-25: no browser context menu inside the client (text fields keep theirs);
// the `pnpm dev` browser preview is left alone.
installContextMenuPolicy(document, { enabled: isTauri() });

// The window opens where its address points (the home page). A new install's first start goes on to
// the setup guide (`useSetupGuide`, in the shell), which is in 设置 › 通用与外观 from then on; a missing
// permission shows on the home page.
const container = document.getElementById("root");
if (!container) throw new Error("#root missing");
const backend = await createBackend();
installErrorReports(window, backend);
/** The mounted app: a test unmounts it before its environment goes away. */
export const root = createRoot(container);
if (await startPreparedSettings(backend)) {
  root.render(
    <StrictMode>
      <App backend={backend} />
    </StrictMode>,
  );
}
