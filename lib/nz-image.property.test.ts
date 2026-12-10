import { describe, it, expect, vi, beforeEach } from "vitest";
import fc from "fast-check";
import { parseNZImage, fetchNZImages } from "./nz-image";

// Upstream records come from third-party institutions, so the parser must hold for any input.
describe("parseNZImage properties", () => {
  it("never throws, and anything it accepts has an absolute http(s) image URL", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const image = parseNZImage(value);
        if (image !== null) expect(["http:", "https:"]).toContain(new URL(image.largeThumbnailUrl).protocol);
      }),
    );
  });

  it("drops a landing URL that is not absolute http(s), whatever the record", () => {
    fc.assert(
      fc.property(fc.string(), (landing) => {
        const image = parseNZImage({
          id: 1,
          title: "t",
          thumbnail_url: "https://example.com/t.jpg",
          large_thumbnail_url: "https://example.com/a.jpg",
          landing_url: landing,
        });
        expect(image).not.toBeNull();
        if (image?.landingUrl !== undefined) expect(["http:", "https:"]).toContain(new URL(image.landingUrl).protocol);
      }),
    );
  });
});

describe("fetchNZImages properties", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
  });

  it("sends every hidden collection name back unchanged, commas and all", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.string({ minLength: 1 }), { maxLength: 5 }), async (exclude) => {
        const fetchMock = vi.mocked(fetch);
        fetchMock.mockClear();
        await fetchNZImages({ n: 5, exclude });
        const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "https://example.com");
        expect(url.searchParams.getAll("exclude")).toEqual(exclude);
      }),
    );
  });
});
