import { plainText } from "./plain-text";

export interface NZImage {
  id: number;
  title: string;
  description?: string;
  thumbnailUrl: string;
  largeThumbnailUrl: string;
  displayCollection?: string;
  landingUrl?: string;
  creator?: string[];
  date?: string[];
  subject?: string[];
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

function parseOptionalStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (!value.every((v) => typeof v === "string")) return undefined;
  return value.map(plainText).filter((v) => v !== "");
}

function parseOptionalText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return plainText(value) || undefined;
}

export function parseNZImage(data: unknown): NZImage | null {
  if (typeof data !== "object" || data === null) return null;
  const o = data as Record<string, unknown>;
  if (
    typeof o.id !== "number" ||
    typeof o.title !== "string" ||
    !isHttpUrl(o.large_thumbnail_url) ||
    typeof o.thumbnail_url !== "string"
  ) {
    return null;
  }
  return {
    id: o.id,
    title: plainText(o.title) || "Untitled",
    thumbnailUrl: o.thumbnail_url,
    largeThumbnailUrl: o.large_thumbnail_url,
    description: parseOptionalText(o.description),
    displayCollection:
      typeof o.display_collection === "string" ? o.display_collection : undefined,
    landingUrl: isHttpUrl(o.landing_url) ? o.landing_url : undefined,
    creator: parseOptionalStringArray(o.creator),
    date: parseOptionalStringArray(o.date),
    subject: parseOptionalStringArray(o.subject),
  };
}

export interface FetchNZImageOptions {
  signal?: AbortSignal;
  exclude?: string[];
  /** Longest screen side in device pixels, so the API can ask hosts for a fitting size. */
  maxDim?: number;
}

export interface FetchNZImagesOptions extends FetchNZImageOptions {
  /** How many images to ask for, 1 to 10. */
  n: number;
}

/** The screen's longest side in device pixels, or undefined where it can't be read. */
export function screenMaxDim(): number | undefined {
  if (!window.screen) return undefined;
  const longest = Math.max(window.screen.width, window.screen.height) * (window.devicePixelRatio || 1);
  return Number.isFinite(longest) && longest > 0 ? Math.round(longest) : undefined;
}

function query(opts: FetchNZImageOptions, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams(extra);
  if (opts.maxDim !== undefined) params.set("max", String(opts.maxDim));
  for (const name of opts.exclude ?? []) params.append("exclude", name);
  const text = params.toString();
  return text ? `?${text}` : "";
}

/**
 * Up to `n` images in one request (one Worker request however many it returns). Malformed
 * records are dropped, so this can return fewer than asked, or none.
 */
export async function fetchNZImages(opts: FetchNZImagesOptions): Promise<NZImage[]> {
  const url = `/api/images${query(opts, { n: String(opts.n) })}`;
  // The inline script in index.html may have sent the first request already (lib/first-images.ts).
  const first = window.__firstImages;
  delete window.__firstImages;
  const res = await (first?.url === url
    ? first.response
    : fetch(url, { signal: opts.signal, cache: "no-store" }));
  if (!res.ok) return [];
  const data: unknown = await res.json();
  if (!Array.isArray(data)) return [];
  return data.map(parseNZImage).filter((image): image is NZImage => image !== null);
}

export async function fetchCollections(signal?: AbortSignal): Promise<string[]> {
  const res = await fetch("/api/collections", { signal });
  if (!res.ok) return [];
  const data: unknown = await res.json();
  if (!Array.isArray(data) || !data.every((v) => typeof v === "string")) return [];
  return data;
}
