// RPC surface of the `nzimages-api` Worker's `ImageApi` entrypoint. `wrangler types` can only
// type the binding as a plain `Service`, since that Worker's code lives in another repo.
export interface ImageApi {
  image(opts: {
    collection?: string;
    exclude?: string[];
    maxDim?: number;
  }): Promise<Record<string, unknown> | null>;
  /** Up to `n` (1 to 10) distinct records, [] for none. */
  images(opts: { n: number; exclude?: string[]; maxDim?: number }): Promise<Record<string, unknown>[]>;
  collections(): Promise<string[]>;
}

export type WorkerEnv = Omit<Env, "API"> & { API: ImageApi };

const NO_STORE = "no-store";

function json(body: unknown, status: number, cacheControl?: string): Response {
  return Response.json(body, {
    status,
    headers: cacheControl ? { "cache-control": cacheControl } : undefined,
  });
}

const MAX_BATCH = 10;

/** `exclude` and `max` from the query. The API Worker validates and rounds `maxDim` itself. */
function imageOptions(url: URL): { exclude?: string[]; maxDim?: number } {
  // One `exclude` param per collection: names can contain commas ("Te Toi Uku, Crown Lynn and
  // Clayworks Museum"), so a comma-joined list can't carry them.
  const exclude = url.searchParams.getAll("exclude").filter(Boolean);
  const max = Number(url.searchParams.get("max"));
  return {
    ...(exclude.length > 0 ? { exclude } : {}),
    ...(Number.isFinite(max) && max > 0 ? { maxDim: max } : {}),
  };
}

async function handleImages(api: ImageApi, url: URL): Promise<Response> {
  const requested = Math.floor(Number(url.searchParams.get("n") ?? "1"));
  const n = Number.isFinite(requested) ? Math.min(MAX_BATCH, Math.max(1, requested)) : 1;
  try {
    const images = await api.images({ n, ...imageOptions(url) });
    if (!Array.isArray(images) || images.length === 0) return json({ error: "Upstream error" }, 502, NO_STORE);
    return json(images, 200, NO_STORE);
  } catch (error) {
    console.error("nzimages-api images() failed", error);
    return json({ error: "Upstream unreachable" }, 502, NO_STORE);
  }
}

async function handleImage(api: ImageApi, url: URL): Promise<Response> {
  try {
    const image = await api.image(imageOptions(url));
    if (image == null) return json({ error: "Upstream error" }, 502, NO_STORE);
    return json(image, 200, NO_STORE);
  } catch (error) {
    console.error("nzimages-api image() failed", error);
    return json({ error: "Upstream unreachable" }, 502, NO_STORE);
  }
}

async function handleCollections(api: ImageApi): Promise<Response> {
  try {
    return json(await api.collections(), 200, "max-age=3600, stale-while-revalidate=604800");
  } catch (error) {
    console.error("nzimages-api collections() failed", error);
    return json({ error: "Upstream unreachable" }, 502);
  }
}

const routes: Record<string, (api: ImageApi, url: URL) => Promise<Response>> = {
  "/api/image": handleImage,
  "/api/images": handleImages,
  "/api/collections": handleCollections,
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = routes[url.pathname];
    if (!route) return env.ASSETS.fetch(request);
    if (request.method !== "GET") {
      return new Response(null, { status: 405, headers: { allow: "GET" } });
    }
    return route(env.API, url);
  },
} satisfies ExportedHandler<WorkerEnv>;
