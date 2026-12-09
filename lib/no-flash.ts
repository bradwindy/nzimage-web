import { DEFAULT_SETTINGS, FONT_CHOICES, SETTINGS_STORAGE_KEY, TINTS } from "./settings.ts";

/**
 * Resolves mode/tint/font from localStorage synchronously before first paint, so the themed
 * letterbox/panel colors don't flash to their defaults then swap. Mirrors the sanitization in
 * lib/settings.ts. vite.config.ts inlines it as a blocking <script> in index.html's <head>, before
 * any module code runs. The tint/font allow-lists and defaults are interpolated from the
 * settings.ts constants so they can't silently drift out of sync. The mode branch stays literal
 * because "system" needs runtime prefers-color-scheme resolution.
 */
export const noFlashScript = `
(function () {
  try {
    var raw = window.localStorage.getItem(${JSON.stringify(SETTINGS_STORAGE_KEY)});
    var s = raw ? JSON.parse(raw) : {};
    var mode = s.mode === "light" || s.mode === "dark" ? s.mode : "system";
    var tint = ${JSON.stringify(TINTS)}.indexOf(s.tint) !== -1 ? s.tint : ${JSON.stringify(DEFAULT_SETTINGS.tint)};
    var font = ${JSON.stringify(FONT_CHOICES)}.indexOf(s.font) !== -1 ? s.font : ${JSON.stringify(DEFAULT_SETTINGS.font)};
    var resolvedMode = mode;
    if (mode === "system") {
      resolvedMode = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    var root = document.documentElement;
    root.dataset.mode = resolvedMode;
    root.dataset.tint = tint;
    root.dataset.font = font;
  } catch (e) {
    document.documentElement.dataset.mode = "dark";
    document.documentElement.dataset.tint = "neutral";
    document.documentElement.dataset.font = "system";
  }
})();
`;
