# nzimage-web

A full-screen slideshow of random New Zealand heritage images, built with Vite and
Preact, and hosted on a Cloudflare Worker with Static Assets at
[nzimages.windybank.net](https://nzimages.windybank.net).

## Architecture

The site is a static Vite build. `npm run build` writes it to `out/` (`index.html`, `404.html` and
hashed files under `assets/`), and Cloudflare
serves those files as static assets without running any code. Only `/api/*` runs the
Worker (`worker/index.ts`), which calls the `nzimages-api` Worker over an RPC service
binding. The browser never talks to the image API directly, and the site holds no secret.

```
Browser --GET /api/*--> nzimages-web Worker --env.API.images() / image() / collections()--> nzimages-api Worker
Browser --GET /*------> Static Assets (out/)
```

- `GET /api/images?n=5&max=2560&exclude=a&exclude=b` calls
  `env.API.images({ n: 5, maxDim: 2560, exclude: ["a", "b"] })` and returns a JSON array of up to
  `n` (1 to 10) images with `cache-control: no-store`. `max` is the screen's longest side in
  device pixels, which the API uses to pick an image size. One `exclude` param per hidden
  collection, since names can contain commas. An empty array becomes 502 `Upstream error`, and a
  thrown call 502 `Upstream unreachable`. This is what the slideshow uses.
- `GET /api/image` takes the same `exclude` and `max` params and returns one image. It returns 502
  `Upstream error` when `image()` returns `null`, and 502 `Upstream unreachable` when the call throws.
- `GET /api/collections` returns `env.API.collections()` with `cache-control: max-age=3600, stale-while-revalidate=604800`,
  or 502 `Upstream unreachable`.

`app/main.tsx` mounts the app. `app/page.tsx` keeps a queue of up to 5 downloaded images: once
2 slots are free it asks `/api/images` for every free slot in one call and downloads those images in
parallel. It shows a new one at the interval set in settings (30 seconds by default), and decodes
each only just before that to save memory. `index.html` carries the loading screen, its CSS and a small script
that sends the first `/api/images` request, so neither waits for the app's JS. Polling pauses while
the tab is hidden. Fonts are self-hosted (`@fontsource-variable`), and a browser only downloads
the one the chosen font setting uses.

`wrangler.jsonc` holds the Worker config: the `out/` assets with a 404 page,
`run_worker_first: ["/api/*"]`, the `API` service binding, and the `nzimages.windybank.net`
custom domain (plus the old `nzimages.iolab.nz` until that domain lapses, see Deploying).

## Request budget

The Cloudflare account is on the Workers Free plan: 100,000 Worker requests a day, shared
by every Worker on the account, and 10 ms CPU per request. Static asset requests are free
and never run the Worker, so only `/api/*` calls count. A visible tab makes about one
`/api/images` call per two images shown (images that fail to load cost extra calls), so a tab left
open all day at the 30 second default makes about 1,440. A hidden tab makes none. While `nzimages-api` is failing, a tab backs
off its retries from 1 second, doubling up to 60 seconds, so a down API costs about 60
requests an hour per tab.

## Local development

```bash
npm install
npm run dev
```

`npm run dev` serves the UI at [http://localhost:5173](http://localhost:5173), but it has no
`/api/*` routes, so images won't load. To run the full site:

```bash
npm run preview
```

This builds `out/` and serves it with `wrangler dev` at
[http://localhost:8787](http://localhost:8787). `/api/*` returns 502 `Upstream unreachable`
until the `API` binding can reach `nzimages-api`, either:

- run `npx wrangler dev` in the `nzimages-api` repo at the same time. Wrangler's dev
  registry connects the service binding, and `wrangler dev` lists it as `[connected]`.
- or add `"remote": true` to the `API` service binding in `wrangler.jsonc` to call the
  deployed Worker (needs `npx wrangler login`). Don't commit that change.

## Deploying

Workers Builds deploys every push to `main` (build `npm run build`, deploy `npx wrangler deploy`).
By hand:

```bash
npx wrangler login
npm run deploy
```

This builds `out/` and runs `wrangler deploy`. The `nzimages-api` Worker must already be
deployed on the same account, since the service binding points at it. A custom domain
can't be attached while another DNS record exists for that hostname, which is why the old Vercel
CNAME for `nzimages.iolab.nz` was deleted when the site moved to Workers. Until `iolab.nz` lapses
on 2027-01-22 the site also answers on `nzimages.iolab.nz` (the second route in `wrangler.jsonc`).
Remove that route before then.

[`docs/maintenance-notes.md`](docs/maintenance-notes.md) covers checking deploys, past
performance decisions and known gaps.

## Scripts

- `npm run dev` - Vite dev server, UI only
- `npm run build` - static export to `out/`
- `npm run preview` - build, then serve the Worker and assets locally with `wrangler dev`
- `npm run deploy` - build, then `wrangler deploy`
- `npm run lint` - ESLint
- `npm run typecheck` - type-check the app (`tsc --noEmit`)
- `npm run typecheck:worker` - generate Worker runtime types with `wrangler types`, then
  type-check `worker/`
- `npm test` - run the Vitest suite once (use `npm run test:watch` for watch mode)
