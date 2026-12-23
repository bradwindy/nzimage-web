import { SETTINGS_STORAGE_KEY } from "./settings.ts";

/** How many images the slideshow keeps ready, and so how many the first request asks for. */
export const QUEUE_SIZE = 5;

export interface FirstImages {
  url: string;
  response: Promise<Response>;
}

declare global {
  interface Window {
    __firstImages?: FirstImages;
  }
}

/**
 * Sends the slideshow's first /api/images request while the app's JS is still loading.
 * vite.config.ts inlines it as a <script> in index.html's <head>. `fetchNZImages` uses the response
 * only if it was about to request the same URL, so a mismatch costs one request and is never wrong.
 * Keep the URL in step with `fetchNZImages` and `screenMaxDim` in lib/nz-image.ts
 * (lib/first-images.test.ts checks). A hidden tab makes no request, as in app/page.tsx.
 */
export const firstImagesScript = `
(function () {
  try {
    if (document.visibilityState === "hidden") return;
    var hidden = [];
    try {
      var s = JSON.parse(window.localStorage.getItem(${JSON.stringify(SETTINGS_STORAGE_KEY)})) || {};
      if (Array.isArray(s.hiddenCollections) && s.hiddenCollections.every(function (c) { return typeof c === "string"; }))
        hidden = s.hiddenCollections;
    } catch (e) {}
    var params = new URLSearchParams({ n: "${QUEUE_SIZE}" });
    var max = Math.round(Math.max(screen.width, screen.height) * (window.devicePixelRatio || 1));
    if (max > 0) params.set("max", String(max));
    hidden.forEach(function (name) { params.append("exclude", name); });
    var url = "/api/images?" + params;
    var response = fetch(url, { cache: "no-store" });
    response.catch(function () {});
    window.__firstImages = { url: url, response: response };
  } catch (e) {}
})();
`;
