// Icons for the applications of the sample history (docs/dictation.md §18.12), for the browser
// preview: plain drawings, none of them a product's mark. One is black and one is white, both
// without a ground, the two a page's own colour can swallow; WeChat has none, so its letter shows.

import type { AppIcons } from "../schema";

const drawn = (shapes: string): string =>
  `data:image/svg+xml;base64,${btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>`,
  )}`;

/** The icon of each sample application, by its id. */
export const MOCK_APP_ICONS: AppIcons = {
  code: drawn(
    '<rect x="4" y="4" width="56" height="56" rx="14" fill="#2f6fed"/><path d="M25 22 15 32l10 10M39 22l10 10-10 10" stroke="#fff"/>',
  ),
  feishu: drawn('<path d="M8 12h48v32H32L20 55V44H8z" fill="#fff" stroke="#fff"/>'),
  windowsterminal: drawn('<path d="M10 16 28 32 10 48M34 50h20" stroke="#000" stroke-width="8"/>'),
  outlook: drawn(
    '<rect x="5" y="13" width="54" height="38" rx="8" fill="#ffb21a"/><path d="m9 19 23 17 23-17" stroke="#8a4b00"/>',
  ),
};
