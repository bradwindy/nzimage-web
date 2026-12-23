import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUEUE_SIZE, firstImagesScript } from "./first-images";
import { fetchNZImages, screenMaxDim } from "./nz-image";
import { SETTINGS_STORAGE_KEY } from "./settings";

const record = {
  id: 1,
  title: "A photo",
  thumbnail_url: "https://example.com/thumb.jpg",
  large_thumbnail_url: "https://example.com/large.jpg",
};
const fetchMock = vi.fn();

const runScript = () => new Function(firstImagesScript)();
const firstRequest = (exclude: string[] = []) =>
  fetchNZImages({ n: QUEUE_SIZE, exclude, maxDim: screenMaxDim() });

beforeEach(() => {
  fetchMock.mockImplementation(async () => Response.json([record]));
  vi.stubGlobal("fetch", fetchMock);
  // jsdom reports a 0x0 screen.
  vi.spyOn(window.screen, "width", "get").mockReturnValue(1440);
  vi.spyOn(window.screen, "height", "get").mockReturnValue(900);
});

afterEach(() => {
  delete window.__firstImages;
  vi.unstubAllGlobals();
});

describe("firstImagesScript", () => {
  it("sends the request the slideshow would send first, which then reuses it once", async () => {
    const exclude = ["Te Toi Uku, Crown Lynn and Clayworks Museum", "Manawatū & Heritage"];
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ hiddenCollections: exclude }));

    runScript();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await firstRequest(exclude)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await firstRequest(exclude);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([null, "not json", '{"hiddenCollections":[1]}', "null"])("ignores unusable settings: %s", async (stored) => {
    if (stored !== null) window.localStorage.setItem(SETTINGS_STORAGE_KEY, stored);
    runScript();
    await firstRequest();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("is not used for a different request", async () => {
    runScript();
    await firstRequest(["TAPUHI"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("makes no request in a hidden tab", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    runScript();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
