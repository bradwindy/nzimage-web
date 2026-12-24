import { describe, it, expect, vi, beforeEach } from "vitest";
import { parseNZImage, fetchNZImages, fetchCollections } from "./nz-image";

const validRaw = {
  id: 1,
  title: "A photo",
  large_thumbnail_url: "https://example.com/large.jpg",
  thumbnail_url: "https://example.com/thumb.jpg",
  description: "A description",
  display_collection: "Some Collection",
  landing_url: "https://example.com/landing",
  creator: ["Jane Doe"],
  date: ["1900"],
  subject: ["Landscapes"],
};

describe("parseNZImage", () => {
  it.each([undefined, null, "string", 1, true])("returns null for non-object primitive %p", (value) => {
    expect(parseNZImage(value)).toBeNull();
  });

  it.each([
    ["id", { ...validRaw, id: "1" }],
    ["title", { ...validRaw, title: 1 }],
    ["large_thumbnail_url", { ...validRaw, large_thumbnail_url: 1 }],
    ["thumbnail_url", { ...validRaw, thumbnail_url: 1 }],
  ])("returns null when %s has the wrong type", (_field, raw) => {
    expect(parseNZImage(raw)).toBeNull();
  });

  it.each([
    ["id", { ...validRaw, id: undefined }],
    ["title", { ...validRaw, title: undefined }],
    ["large_thumbnail_url", { ...validRaw, large_thumbnail_url: undefined }],
    ["thumbnail_url", { ...validRaw, thumbnail_url: undefined }],
  ])("returns null when %s is missing", (_field, raw) => {
    expect(parseNZImage(raw)).toBeNull();
  });

  it.each(["data:image/svg+xml,<svg/>", "javascript:alert(1)", "not a url"])(
    "returns null when large_thumbnail_url is not an http(s) URL: %s",
    (large_thumbnail_url) => {
      expect(parseNZImage({ ...validRaw, large_thumbnail_url })).toBeNull();
    },
  );

  it.each(["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "//evil.example/x"])(
    "drops a landing_url that is not an absolute http(s) URL: %s",
    (landing_url) => {
      expect(parseNZImage({ ...validRaw, landing_url })?.landingUrl).toBeUndefined();
    },
  );

  it("keeps plain http URLs, which some institutions still serve", () => {
    const image = parseNZImage({ ...validRaw, landing_url: "http://example.com/x", large_thumbnail_url: "http://example.com/l.jpg" });
    expect(image?.landingUrl).toBe("http://example.com/x");
    expect(image?.largeThumbnailUrl).toBe("http://example.com/l.jpg");
  });

  it("maps snake_case fields to camelCase on success", () => {
    expect(parseNZImage(validRaw)).toEqual({
      id: 1,
      title: "A photo",
      thumbnailUrl: "https://example.com/thumb.jpg",
      largeThumbnailUrl: "https://example.com/large.jpg",
      description: "A description",
      displayCollection: "Some Collection",
      landingUrl: "https://example.com/landing",
      creator: ["Jane Doe"],
      date: ["1900"],
      subject: ["Landscapes"],
    });
  });

  it("allows id: NaN since typeof NaN === 'number'", () => {
    expect(parseNZImage({ ...validRaw, id: NaN })).not.toBeNull();
  });

  it.each([
    ["description", "description"],
    ["display_collection", "displayCollection"],
    ["landing_url", "landingUrl"],
  ] as const)(
    "maps a non-string optional %s to undefined without failing the parse",
    (field, camelField) => {
      const result = parseNZImage({ ...validRaw, [field]: 42 });
      expect(result).not.toBeNull();
      expect(result?.[camelField]).toBeUndefined();
    }
  );

  it("omits all optional fields when they are absent", () => {
    const minimal = {
      id: 1,
      title: "A photo",
      large_thumbnail_url: "https://example.com/large.jpg",
      thumbnail_url: "https://example.com/thumb.jpg",
    };
    expect(parseNZImage(minimal)).toEqual({
      id: 1,
      title: "A photo",
      thumbnailUrl: "https://example.com/thumb.jpg",
      largeThumbnailUrl: "https://example.com/large.jpg",
      description: undefined,
      displayCollection: undefined,
      landingUrl: undefined,
      creator: undefined,
      date: undefined,
      subject: undefined,
    });
  });

  describe("parseOptionalStringArray quirks", () => {
    it("maps an empty array to an empty array", () => {
      const result = parseNZImage({ ...validRaw, creator: [] });
      expect(result?.creator).toEqual([]);
    });

    it("maps a mixed-type array to undefined", () => {
      const result = parseNZImage({ ...validRaw, creator: ["a", 1] });
      expect(result?.creator).toBeUndefined();
    });

    it("maps a non-array value to undefined", () => {
      const result = parseNZImage({ ...validRaw, creator: "not an array" });
      expect(result?.creator).toBeUndefined();
    });
  });

  it("shows record text as plain text, without HTML tags or entities", () => {
    const image = parseNZImage({
      ...validRaw,
      title: "Slip in the Manawatū Gorge&nbsp;",
      description: "<p>Swampwitch are Sarah Bingle and Jen Stein. &nbsp;&nbsp;</p>",
      creator: ["Kirsty&nbsp;Porter", "<p>&nbsp;</p>"],
      date: ["1930s&nbsp;"],
      subject: ["Gorges &amp; slips"],
    });
    expect(image).toMatchObject({
      title: "Slip in the Manawatū Gorge",
      description: "Swampwitch are Sarah Bingle and Jen Stein.",
      creator: ["Kirsty Porter"],
      date: ["1930s"],
      subject: ["Gorges & slips"],
    });
  });

  it("drops a description with no text once its markup is removed", () => {
    expect(parseNZImage({ ...validRaw, description: "<p>&nbsp;</p>" })?.description).toBeUndefined();
  });

  it("names a record whose title has no text Untitled", () => {
    expect(parseNZImage({ ...validRaw, title: "<p>&nbsp;</p>" })?.title).toBe("Untitled");
  });
});

describe("fetchNZImages", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  const fetchMock = () => fetch as unknown as ReturnType<typeof vi.fn>;

  it("requests /api/images with n, max and one exclude param per collection", async () => {
    fetchMock().mockResolvedValue({ ok: true, json: async () => [validRaw] });
    const controller = new AbortController();

    await fetchNZImages({ n: 5, maxDim: 2560, exclude: ["a", "Te Toi Uku, Crown Lynn"], signal: controller.signal });

    expect(fetchMock()).toHaveBeenCalledWith(
      "/api/images?n=5&max=2560&exclude=a&exclude=Te+Toi+Uku%2C+Crown+Lynn",
      { signal: controller.signal, cache: "no-store" },
    );
  });

  it("leaves out max and exclude when they are absent or empty", async () => {
    fetchMock().mockResolvedValue({ ok: true, json: async () => [validRaw] });

    await fetchNZImages({ n: 1, exclude: [] });

    expect(fetchMock()).toHaveBeenCalledWith("/api/images?n=1", { signal: undefined, cache: "no-store" });
  });

  it("returns the parsed images and drops malformed ones", async () => {
    fetchMock().mockResolvedValue({ ok: true, json: async () => [validRaw, { bad: "data" }, { ...validRaw, id: 2 }] });

    const result = await fetchNZImages({ n: 3 });

    expect(result.map((image) => image.id)).toEqual([1, 2]);
  });

  it("returns [] when the response is not ok or not an array", async () => {
    fetchMock().mockResolvedValueOnce({ ok: false, json: async () => [validRaw] });
    expect(await fetchNZImages({ n: 1 })).toEqual([]);

    fetchMock().mockResolvedValueOnce({ ok: true, json: async () => validRaw });
    expect(await fetchNZImages({ n: 1 })).toEqual([]);
  });
});

describe("fetchCollections", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("returns [] when the response is not ok", async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({ ok: false, json: async () => ["a"] });

    expect(await fetchCollections()).toEqual([]);
  });

  it("returns [] when the response body is not an array", async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ not: "an array" }) });

    expect(await fetchCollections()).toEqual([]);
  });

  it("returns [] when the array contains a non-string element", async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({ ok: true, json: async () => ["a", 1] });

    expect(await fetchCollections()).toEqual([]);
  });

  it("returns the string array when the response is ok", async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({ ok: true, json: async () => ["a", "b"] });

    expect(await fetchCollections()).toEqual(["a", "b"]);
  });

  it("passes the abort signal through to fetch", async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({ ok: true, json: async () => [] });
    const controller = new AbortController();

    await fetchCollections(controller.signal);

    expect(fetchMock).toHaveBeenCalledWith("/api/collections", { signal: controller.signal });
  });
});
