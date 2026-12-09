import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { act, screen, waitFor } from "@testing-library/preact";
import Home from "./page";
import { fetchNZImages, type NZImage } from "@/lib/nz-image";
import { renderWithSettings } from "@/lib/test-utils";

vi.mock("@/lib/nz-image", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/nz-image")>()),
  fetchNZImages: vi.fn(),
}));

const image: NZImage = {
  id: 1,
  title: "A photo",
  thumbnailUrl: "https://example.com/thumb.jpg",
  largeThumbnailUrl: "https://example.com/large.jpg",
};

let visibility: DocumentVisibilityState;

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
}

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeAll(() => {
  // jsdom has no HTMLImageElement.decode; the slideshow preloads every image with it.
  HTMLImageElement.prototype.decode = () => Promise.resolve();
});

beforeEach(() => {
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

describe("Home slideshow while the tab is hidden", () => {
  it("stops fetching and showing images, then resumes a single loop when visible", async () => {
    const pending: Array<(value: NZImage[]) => void> = [];
    vi.mocked(fetchNZImages).mockImplementation(() => new Promise((resolve) => pending.push(resolve)));

    renderWithSettings(<Home />);
    await waitFor(() => expect(fetchNZImages).toHaveBeenCalledTimes(1));

    setVisibility("hidden");
    pending[0]([image]);
    await flush();

    expect(fetchNZImages).toHaveBeenCalledTimes(1);
    expect(screen.queryByAltText(image.title)).not.toBeInTheDocument();

    setVisibility("visible");

    expect(await screen.findByAltText(image.title)).toBeInTheDocument();
    await flush();
    expect(fetchNZImages).toHaveBeenCalledTimes(2);
  });

  it("never fetches if unmounted before the tab becomes visible", async () => {
    visibility = "hidden";
    const { unmount } = renderWithSettings(<Home />);
    await flush();

    // Preact runs effect cleanups after paint unless inside act().
    act(() => unmount());
    setVisibility("visible");
    await flush();

    expect(fetchNZImages).not.toHaveBeenCalled();
  });
});

describe("Home slideshow when /api/image fails", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const advance = (ms: number) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

  async function expectNextRetryAfter(ms: number) {
    const calls = vi.mocked(fetchNZImages).mock.calls.length;
    await advance(ms - 1);
    expect(fetchNZImages).toHaveBeenCalledTimes(calls);
    await advance(1);
    expect(fetchNZImages).toHaveBeenCalledTimes(calls + 1);
  }

  it("retries with exponential backoff capped at 60 s", async () => {
    vi.mocked(fetchNZImages).mockResolvedValue([]);

    renderWithSettings(<Home />);
    await advance(0);
    expect(fetchNZImages).toHaveBeenCalledTimes(1);

    for (const ms of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
      await expectNextRetryAfter(ms);
    }
  });

  it("resets the backoff after a successful fetch", async () => {
    vi.mocked(fetchNZImages)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([image])
      .mockResolvedValue([]);

    renderWithSettings(<Home />);
    await advance(0);
    await expectNextRetryAfter(1000);
    await advance(2000); // the third fetch succeeds, so a fourth starts at once and fails
    expect(fetchNZImages).toHaveBeenCalledTimes(4);

    await expectNextRetryAfter(1000);
  });

  it("asks for a full queue in one batch", async () => {
    vi.mocked(fetchNZImages).mockResolvedValue([]);

    renderWithSettings(<Home />);
    await advance(0);

    expect(fetchNZImages).toHaveBeenCalledWith(expect.objectContaining({ n: 5 }));
  });

  it("skips a single broken image at once", async () => {
    const other = { ...image, id: 2, title: "Other", largeThumbnailUrl: "https://example.com/other.jpg" };
    vi.mocked(fetchNZImages).mockResolvedValueOnce([image]).mockResolvedValueOnce([other]).mockResolvedValue([]);
    const decode = vi.spyOn(HTMLImageElement.prototype, "decode").mockRejectedValueOnce(new Error("broken"));

    renderWithSettings(<Home />);
    await advance(0);

    expect(fetchNZImages).toHaveBeenCalledTimes(3); // the broken batch is skipped with no wait
    decode.mockRestore();
  });

  it("backs off while whole batches keep failing to decode", async () => {
    vi.mocked(fetchNZImages).mockResolvedValue([image, image, image]);
    const decode = vi
      .spyOn(HTMLImageElement.prototype, "decode")
      .mockRejectedValue(new Error("image host down"));

    renderWithSettings(<Home />);
    await advance(0);
    expect(fetchNZImages).toHaveBeenCalledTimes(1); // three failures in one batch: back off

    for (const ms of [1000, 2000, 4000]) {
      await expectNextRetryAfter(ms);
    }
    decode.mockRestore();
  });

  const imageAt = (id: number, host = "example.com"): NZImage => ({
    ...image,
    id,
    title: `Photo ${id}`,
    largeThumbnailUrl: `https://${host}/${id}.jpg`,
  });

  function decodeBy(rule: (src: string) => "ok" | "fail" | "hang") {
    return vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(function (this: HTMLImageElement) {
      const outcome = rule(this.src);
      if (outcome === "ok") return Promise.resolve();
      if (outcome === "fail") return Promise.reject(new Error("broken"));
      return new Promise<void>(() => {});
    });
  }

  it("refills the other slots while one slow image is still decoding", async () => {
    vi.mocked(fetchNZImages).mockResolvedValueOnce([imageAt(1), imageAt(2, "slow.example.com")]).mockResolvedValue([]);
    decodeBy((src) => (src.includes("slow") ? "hang" : "ok"));

    renderWithSettings(<Home />);
    await advance(0);
    expect(fetchNZImages).toHaveBeenCalledTimes(1);

    await advance(20_000);
    // Photo 1 left the queue for the screen, and the slow one still holds its slot: 4 free.
    expect(fetchNZImages).toHaveBeenCalledTimes(2);
    expect(fetchNZImages).toHaveBeenLastCalledWith(expect.objectContaining({ n: 4 }));
  });

  it("backs off when most of a batch fails to decode, even if one image works", async () => {
    vi.mocked(fetchNZImages).mockResolvedValue([1, 2, 3, 4, 5].map((id) => imageAt(id, id === 1 ? "example.com" : "down.example.com")));
    decodeBy((src) => (src.includes("down") ? "fail" : "ok"));

    renderWithSettings(<Home />);
    await advance(0);
    expect(fetchNZImages).toHaveBeenCalledTimes(1);

    // The one good image per batch must not reset the backoff (until the queue is nearly full and
    // batches get too small to show a run of failures).
    for (const ms of [1000, 2000]) {
      await expectNextRetryAfter(ms);
    }
  });

  it("backs off for failures that settle after the batch wait", async () => {
    let failLate: (() => void) | undefined = undefined;
    vi.mocked(fetchNZImages).mockResolvedValueOnce([1, 2, 3].map((id) => imageAt(id, "slow.example.com"))).mockResolvedValue([]);
    const rejects: Array<() => void> = [];
    vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(
      () => new Promise<void>((_, reject) => rejects.push(() => reject(new Error("broken"))))
    );
    failLate = () => rejects.forEach((fail) => fail());

    renderWithSettings(<Home />);
    await advance(20_000); // the batch wait ends with all three still loading
    expect(fetchNZImages).toHaveBeenCalledTimes(2); // refills the two free slots
    failLate?.();
    // The empty refill backs off 1 s, then the late failures add a 2 s backoff before the next ask.
    await advance(3000 - 1);
    expect(fetchNZImages).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(fetchNZImages).toHaveBeenCalledTimes(3);
  });

  it("stops loading images when the slideshow unmounts", async () => {
    vi.mocked(fetchNZImages).mockResolvedValueOnce([imageAt(1, "slow.example.com")]).mockResolvedValue([]);
    const loading: HTMLImageElement[] = [];
    vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(function (this: HTMLImageElement) {
      loading.push(this);
      return new Promise<void>(() => {});
    });

    const { unmount } = renderWithSettings(<Home />);
    await advance(0);
    expect(loading[0]?.getAttribute("src")).toBe("https://slow.example.com/1.jpg");

    act(() => unmount());
    expect(loading[0]?.getAttribute("src")).toBe("");
  });

  it("never queues more images than it asked for", async () => {
    vi.mocked(fetchNZImages).mockResolvedValueOnce([1, 2, 3, 4, 5, 6, 7].map((id) => imageAt(id))).mockResolvedValue([]);
    const decode = decodeBy(() => "ok");

    renderWithSettings(<Home />);
    await advance(0);

    expect(decode).toHaveBeenCalledTimes(5);
  });
});
