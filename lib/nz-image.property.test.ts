import { describe, it, expect, vi, beforeEach } from "vitest";
import * as fc from "fast-check";
import { parseNZImage, fetchNZImages } from "./nz-image";

// Upstream records come from third-party institutions, so the parser must hold for any input.
describe("parseNZImage properties", () => {
  it("never throws, and anything it accepts has an absolute http(s) image URL", async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const image = parseNZImage(value);
        if (image !== null) expect(["http:", "https:"]).toContain(new URL(image.largeThumbnailUrl).protocol);
      }),
    );
  });

  it("drops a landing URL that is not absolute http(s), whatever the record", async () => {
    await fc.assert(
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

  it("leaves no HTML tag or nbsp entity in the text it shows", async () => {
    const markup = fc.constantFrom(
      "<p>", "</p>", "<br/>", "<em>", "<span class='a'>", "</div>", "&nbsp;", "nbsp;", "&amp;", "&lt;p&gt;",
      "&#8211;", "&rsquo;", "&", "<", ">", " ", "x", "<script>", "</style>", "<img src=x>", "<iframe>",
      "&lt;script&gt;",
    );
    const plain = fc.string();
    const text = fc.array(fc.oneof(markup, plain), { maxLength: 12 }).map((parts) => parts.join(""));
    await fc.assert(
      fc.property(text, text, text, (title, description, creator) => {
        const image = parseNZImage({
          id: 1,
          title,
          description,
          creator: [creator],
          thumbnail_url: "https://example.com/t.jpg",
          large_thumbnail_url: "https://example.com/a.jpg",
        });
        for (const shown of [image?.title, image?.description, ...(image?.creator ?? [])]) {
          if (shown === undefined) continue;
          expect(shown).not.toMatch(/<\/?(p|br|em|span|div|script|style|img|iframe)(\s[^<>]*)?\/?>/i);
          expect(shown).not.toMatch(/nbsp;/i);
          expect(shown).toBe(shown.trim());
        }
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
