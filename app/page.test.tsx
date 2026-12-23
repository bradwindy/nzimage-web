import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { act, screen, waitFor } from "@testing-library/preact";
import Home from "./page";
import { fetchNZImages, type NZImage } from "@/lib/nz-image";
import { useSettings } from "@/lib/settings-context";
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

type Outcome = "ok" | "fail" | "hang";

// jsdom never downloads images, so setting `src` settles each one here by this rule instead.
let loads: (src: string) => Outcome;
let started: HTMLImageElement[]; // every image whose download began, in order

beforeAll(() => {
  HTMLImageElement.prototype.decode = () => Promise.resolve(); // missing in jsdom
  Object.defineProperty(HTMLImageElement.prototype, "src", {
    configurable: true,
    get(this: HTMLImageElement) {
      return this.getAttribute("src") ?? "";
    },
    set(this: HTMLImageElement, src: string) {
      this.setAttribute("src", src);
      if (!src) return;
      started.push(this);
      const outcome = loads(src);
      if (outcome === "hang") return;
      queueMicrotask(() => this.dispatchEvent(new Event(outcome === "ok" ? "load" : "error")));
    },
  });
});

beforeEach(() => {
  loads = () => "ok";
  started = [];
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
    expect(started).toHaveLength(1);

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
    loads = (src) => (src === image.largeThumbnailUrl ? "fail" : "ok");

    renderWithSettings(<Home />);
    await advance(0);

    expect(fetchNZImages).toHaveBeenCalledTimes(3); // the broken batch is skipped with no wait
  });

  it("backs off while whole batches keep failing to load", async () => {
    vi.mocked(fetchNZImages).mockResolvedValue([image, image, image]);
    loads = () => "fail";

    renderWithSettings(<Home />);
    await advance(0);
    expect(fetchNZImages).toHaveBeenCalledTimes(1); // three failures in one batch: back off

    for (const ms of [1000, 2000, 4000]) {
      await expectNextRetryAfter(ms);
    }
  });

  const imageAt = (id: number, host = "example.com"): NZImage => ({
    ...image,
    id,
    title: `Photo ${id}`,
    largeThumbnailUrl: `https://${host}/${id}.jpg`,
  });

  it("refills the other slots while one slow image is still loading", async () => {
    vi.mocked(fetchNZImages).mockResolvedValueOnce([imageAt(1), imageAt(2, "slow.example.com")]).mockResolvedValue([]);
    loads = (src) => (src.includes("slow") ? "hang" : "ok");

    renderWithSettings(<Home />);
    await advance(0);
    expect(fetchNZImages).toHaveBeenCalledTimes(1);

    await advance(20_000);
    // Photo 1 left the queue for the screen, and the slow one still holds its slot: 4 free.
    expect(fetchNZImages).toHaveBeenCalledTimes(2);
    expect(fetchNZImages).toHaveBeenLastCalledWith(expect.objectContaining({ n: 4 }));
  });

  it("keeps going when most of a batch is slow", async () => {
    vi.mocked(fetchNZImages)
      .mockResolvedValueOnce([1, 2, 3, 4, 5].map((id) => imageAt(id, id === 1 ? "example.com" : "slow.example.com")))
      .mockResolvedValueOnce([imageAt(6)])
      .mockResolvedValue([]);
    loads = (src) => (src.includes("slow") ? "hang" : "ok");

    renderWithSettings(<Home />);
    await advance(20_000);
    expect(fetchNZImages).toHaveBeenLastCalledWith(expect.objectContaining({ n: 1 }));

    await advance(10_000);
    expect(screen.getByAltText("Photo 6")).toBeInTheDocument();
  });

  it("backs off when most of a batch fails to load, even if one image works", async () => {
    vi.mocked(fetchNZImages).mockResolvedValue([1, 2, 3, 4, 5].map((id) => imageAt(id, id === 1 ? "example.com" : "down.example.com")));
    loads = (src) => (src.includes("down") ? "fail" : "ok");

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
    vi.mocked(fetchNZImages).mockResolvedValueOnce([1, 2, 3].map((id) => imageAt(id, "slow.example.com"))).mockResolvedValue([]);
    loads = () => "hang";

    renderWithSettings(<Home />);
    await advance(20_000); // the batch wait ends with all three still loading
    expect(fetchNZImages).toHaveBeenCalledTimes(2); // refills the two free slots
    started.forEach((element) => element.dispatchEvent(new Event("error")));
    // The empty refill backs off 1 s, then the late failures add a 2 s backoff before the next ask.
    await advance(3000 - 1);
    expect(fetchNZImages).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(fetchNZImages).toHaveBeenCalledTimes(3);
  });

  it("stops loading images when the slideshow unmounts", async () => {
    vi.mocked(fetchNZImages).mockResolvedValueOnce([imageAt(1, "slow.example.com")]).mockResolvedValue([]);
    loads = () => "hang";

    const { unmount } = renderWithSettings(<Home />);
    await advance(0);
    expect(started[0].getAttribute("src")).toBe("https://slow.example.com/1.jpg");

    act(() => unmount());
    expect(started[0].getAttribute("src")).toBe("");
  });

  it("never queues more images than it asked for", async () => {
    vi.mocked(fetchNZImages).mockResolvedValueOnce([1, 2, 3, 4, 5, 6, 7].map((id) => imageAt(id))).mockResolvedValue([]);

    renderWithSettings(<Home />);
    await advance(0);

    expect(started).toHaveLength(5);
  });
});

describe("Home slideshow while it runs", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    let id = 0;
    vi.mocked(fetchNZImages).mockImplementation(async ({ n }) =>
      Array.from({ length: n }, () => {
        id++;
        return { ...image, id, title: `Photo ${id}`, largeThumbnailUrl: `https://example.com/${id}.jpg` };
      })
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const advance = (ms: number) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  const srcs = (elements: HTMLImageElement[]) => elements.map((element) => element.getAttribute("src"));

  it("decodes only the photo about to be shown, not the ones waiting", async () => {
    const decoded: HTMLImageElement[] = [];
    vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(async function (this: HTMLImageElement) {
      decoded.push(this);
    });

    renderWithSettings(<Home />);
    await advance(0);
    expect(started).toHaveLength(5);
    expect(srcs(decoded)).toEqual(["https://example.com/1.jpg"]);

    await advance(28_999);
    expect(decoded).toHaveLength(1);
    await advance(1); // a second before its turn
    expect(srcs(decoded.slice(1))).toEqual(["https://example.com/2.jpg"]);
  });

  it("shows the downloaded element itself, and drops the previous photo's data", async () => {
    renderWithSettings(<Home />);
    await advance(0);
    expect(screen.getByAltText("Photo 1")).toBe(started[0]);

    await advance(30_000);
    expect(screen.getByAltText("Photo 2")).toBe(started[1]);
    expect(screen.queryByAltText("Photo 1")).not.toBeInTheDocument();
    expect(srcs(started.slice(0, 2))).toEqual(["", "https://example.com/2.jpg"]);
  });

  it("asks for two photos after every second one shown", async () => {
    renderWithSettings(<Home />);
    await advance(0);
    const asked = () => vi.mocked(fetchNZImages).mock.calls.map(([opts]) => opts.n);
    expect(asked()).toEqual([5]);

    await advance(30_000);
    expect(asked()).toEqual([5, 2]);
    await advance(30_000);
    expect(asked()).toEqual([5, 2]);
    await advance(30_000);
    expect(asked()).toEqual([5, 2, 2]);
  });

  it("applies a shorter interval to the photo already showing", async () => {
    let update!: ReturnType<typeof useSettings>["update"];
    function Probe() {
      update = useSettings().update;
      return null;
    }
    renderWithSettings(<><Home /><Probe /></>);
    await advance(10_000);
    act(() => update({ intervalMs: 15_000 }));

    await advance(4_999);
    expect(screen.getByAltText("Photo 1")).toBeInTheDocument();
    await advance(1);
    expect(screen.getByAltText("Photo 2")).toBeInTheDocument();
  });

  it("leaves hidden collections out of the very first request", async () => {
    renderWithSettings(<Home />, { hiddenCollections: ["TAPUHI"] });
    await advance(0);

    expect(fetchNZImages).toHaveBeenCalledTimes(1);
    expect(fetchNZImages).toHaveBeenCalledWith(expect.objectContaining({ exclude: ["TAPUHI"] }));
  });

  it("backs off when photos download but can't be decoded", async () => {
    vi.spyOn(HTMLImageElement.prototype, "decode").mockRejectedValue(new Error("corrupt"));

    renderWithSettings(<Home />);
    await advance(10_000);

    // Waits of 1, 2, 4 then 8 seconds. Without a backoff this would be hundreds of requests.
    expect(vi.mocked(fetchNZImages).mock.calls.length).toBeLessThanOrEqual(6);
  });
});
