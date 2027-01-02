# CLAUDE.md - nzimage-web

## What this is

A single-page, full-screen slideshow of random New Zealand heritage images. Vite 8, Preact 11
(imported directly as `preact` and `preact/hooks`, without `preact/compat`, to keep the JS small), TypeScript, built as static files and hosted on a Cloudflare
Worker with Static Assets (`nzimages.windybank.net`, and the old `nzimages.iolab.nz` until that
domain lapses on 2027-01-22: remove its route from `wrangler.jsonc` before then). One user-facing page (`app/page.tsx`, mounted by
`app/main.tsx` from `index.html`) backed by a client-side settings layer (`lib/settings*`,
`components/`) and three API routes (`/api/images`, `/api/image`, `/api/collections`) served by a
small Worker. There is no database and no auth.

## Commands

```bash
npm run dev              # Vite dev server at http://localhost:5173, UI only (no /api/*)
npm run build            # vite build to out/ (index.html, 404.html, assets/)
npm run preview          # build, then wrangler dev at http://localhost:8787 (Worker + assets)
npm run deploy           # build, then wrangler deploy
npm run lint             # eslint (flat config, eslint.config.mjs: typescript-eslint + react-hooks)
npm run typecheck        # tsc --noEmit for the app
npm run typecheck:worker # wrangler types, then tsc -p worker
npm test                 # run the Vitest suite once
npm run test:watch       # Vitest in watch mode
```

Tests use Vitest (the `test` block in `vite.config.ts`, setup in `vitest.setup.ts`, `vmThreads`
pool so jsdom is set up once per worker). Components are tested with `@testing-library/preact`,
loaded through Vite (`server.deps.inline`) so it shares the app's single Preact copy. Preact runs
effect cleanups after paint, so wrap an `unmount()` whose cleanup a test depends on in `act()`. Pure logic in
`lib/` is unit-tested (`lib/*.test.ts`), with fast-check property tests for the data boundary in
`lib/*.property.test.ts`. Components are tested with Testing Library + jsdom (`components/*.test.tsx`, `app/page.test.tsx`). The Worker is tested in the
node environment with a stubbed `API` binding (`worker/index.test.ts`). CI
(`.github/workflows/test.yml`) runs lint, type-checks, tests and build + `wrangler deploy --dry-run`
as parallel jobs sharing a `node_modules` cache keyed on the lockfile. The final `test` job is the
required check: it runs `if: always()` and fails unless every other job succeeded.

`/api/*` only works under `npm run preview`, and only once the `API` binding can reach
`nzimages-api`: run `npx wrangler dev` in that repo too (the dev registry connects them), or
temporarily set `"remote": true` on the binding to use the deployed Worker. Until then
`/api/*` returns 502 `Upstream unreachable`.

## Architecture

```
Browser --GET /api/*--> nzimages-web Worker --env.API.images() / image() / collections()--> nzimages-api Worker
Browser --GET /*------> Static Assets (out/)
```

- `wrangler.jsonc` - `run_worker_first: ["/api/*"]` means only `/api/*` runs the Worker.
  Everything else is served straight from `out/`, with `not_found_handling: "404-page"` serving
  `404.html` (a second Vite entry) for unknown paths without running the Worker.
- `worker/index.ts` - the Worker. Calls the `nzimages-api` Worker's `ImageApi` entrypoint over
  an RPC service binding (`env.API`), so no secret or URL lives in this site. It returns the
  upstream JSON unchanged (snake_case). `/api/images` (`n` 1 to 10, `max`, repeated
  `exclude`) calls `images()`, and an empty array maps to 502 `Upstream error`. `/api/image` calls
  `image()`, and `null` maps to 502 `Upstream error`. An RPC exception maps to 502 `Upstream
  unreachable`. Both are `cache-control: no-store`, and `/api/collections` is `max-age=3600, stale-while-revalidate=604800`. Other `/api/*` paths fall
  through to `env.ASSETS` (the 404 page).
- `app/page.tsx` - a producer loop keeps a queue of up to 5 downloaded images. Once 2 slots are
  free (or 1, if at most one photo is ready) it asks `/api/images` for every free slot in one call, with `max` set to the screen's
  longest side in device pixels (`screenMaxDim`), and downloads them in parallel, each joining the
  queue as soon as it loads. A consumer loop shows the next one every `settings.intervalMs`, and
  decodes it (`img.decode()`) only a second before its turn, because a decoded photo takes up to 180 MB. The
  downloaded `<img>` element itself goes on the page, and `release` clears its `src` when the next
  one replaces it, so its memory isn't held until a garbage collection. A failed fetch retries with exponential backoff (1s doubling to 60s,
  back to 1s once an image is queued) to protect the request budget. An image that fails to
  load is skipped at once, but once three in a row have failed (in the order they settle, even
  late) the next request backs off too, and a working image in between does not reset it. Three
  downloaded images in a row that can't be decoded back it off as well. The
  producer waits at most 20 s on a batch: a slower image keeps its slot and joins when it loads.
  `preloadImage` gives up after 4 minutes, and cleanup clears every loading image's `src`. Both loops wait on a `becameVisible` gate while `document.visibilityState` is
  `hidden`, so hidden tabs make no requests. Cleanup uses an `AbortController` plus a
  `cancelled` flag and opens every gate so the loops exit on unmount.
- `index.html` holds what must run or show before the app's JS: the no-flash script
  (`lib/no-flash.ts`), a script that sends the first `/api/images` request (`lib/first-images.ts`,
  whose response `fetchNZImages` uses if it is for the same URL), the loading screen's markup, and
  the page's main stylesheet. `vite.config.ts` inlines the scripts and CSS. The loading screen's
  markup must match the first render of `app/page.tsx`, because `app/main.tsx` hydrates it, and its
  CSS uses plain class names in `app/globals.css`.
- The settings dialog, welcome dialog and `@font-face` CSS (`lib/fonts.ts`) are separate files,
  loaded with `useLazy` (`lib/use-lazy.ts`) or `import()`. The settings dialog loads right after
  the app starts rather than on click, since a tab can stay open past a deploy that removes the
  old files, and a click whose load fails reloads the page.
- `lib/nz-image.ts` - the data boundary. The upstream returns **snake_case** JSON
  (`large_thumbnail_url`, `thumbnail_url`, `display_collection`), and `parseNZImage` validates
  it and maps to the **camelCase** `NZImage` interface, returning `null` on anything
  malformed. `large_thumbnail_url` must be absolute http(s), and a `landing_url` that isn't is dropped,
  because the record data comes from third-party institutions. Some records hold HTML
  (`<p>…&nbsp;</p>`), so title, description, creator, date and subject go through `plainText`
  (`lib/plain-text.ts`), which strips known HTML tags (also ones escaped as `&lt;p&gt;`), decodes
  entities and collapses whitespace. An empty description or list value is dropped, and an empty
  title becomes "Untitled". `display_collection` is not cleaned, since it must match collection names.
  Keep validation here rather than in the component or the Worker.

`nzimages-api` is a separate Worker on the same Cloudflare account, in its own repo. It must be
deployed before this Worker, since the service binding points at it.

## Conventions and constraints

- **Workers Free plan budget.** 100,000 Worker requests a day, shared by the whole account,
  and 10 ms CPU per request. Static asset requests are free. Every `/api/*` call counts, so
  keep client polling lean (about one `/api/images` call per two images shown, nothing while hidden) and
  keep the Worker a thin pass-through.
- **Static files only.** `vite build` writes plain files to `out/`. There is no server
  rendering. Server logic goes in `worker/index.ts`. Static asset headers go in `public/_headers`: security headers
  (CSP, `frame-ancestors 'none'`, nosniff, HSTS) on every page, and `immutable` caching on
  `/assets/*` (Vite's hashed output). The CSP allows `'unsafe-inline'` scripts because
  `index.html` inlines two scripts, and `'unsafe-inline'` styles because it inlines its CSS (see
  Architecture). Fonts are self-hosted from `/assets/`, so `font-src 'self'` covers them. A new external origin (a script, font
  or `fetch` target) needs adding to the CSP, and images may come from any http(s) host.
- **Worker types are generated.** `worker/` has its own `tsconfig.json` using
  `worker/worker-configuration.d.ts` from `wrangler types` (gitignored, regenerated by
  `npm run typecheck:worker`). The root `tsconfig.json` excludes `worker/`, so `npm run typecheck`
  doesn't type-check it. The `API` binding's RPC methods are typed by hand (`ImageApi`), since
  `wrangler types` only sees it as a plain `Service`. Re-run the script after changing
  `wrangler.jsonc`.
- **Images are plain `<img>` elements.** The sources are arbitrary external upstream URLs. The
  API Worker picks a size from the `max` hint where the source supports resizing.
- Path alias `@/*` maps to the repo root (e.g. `@/lib/nz-image`).
- Preact has no StrictMode double-run, but the `useEffect` loop restarts whenever hidden
  collections change, so the AbortController cleanup must keep working for that to be safe.

## Approvals

**Every website production change needs the owner's sign-off first** (rule since 2026-12-13). Merging
to `main` deploys the site, so that covers every merge to `main` and every deploy by hand, apart
from the exceptions below. Once tests, checks and reviews pass, ask the owner in the project
chat (or in the work's thread, as a message or a decision card) and wait for the owner's yes for that
specific change. The owner's own words count, typed to you or passed on as described below. An AI
session's own yes or summary does not. Never ask the owner to type a go-ahead phrase. The exceptions:

- **Reverts.** If a website change breaks the live site, a change that only undoes it can be
  merged and deployed without asking ("undo freely", 2026-12-13). Tell the owner afterwards.
- **Renovate**, below, apart from majors.
- **CI-only changes** (workflows, Renovate config, CI scripts, no app or site code) merge once
  checks pass, even though merging redeploys the site (rule since 2026-12-16).
- **Document-only changes** (READMEs, notes, no code) merge once checks pass (rule since
  2026-12-23). Text shown on the live site, such as a privacy policy, still needs the owner's yes.

This differs from `nzimages-api` (the `nzimageapi-lambda` repo), whose merges and deploys stay
pre-approved.

- Merge before deploying, so production matches `main`. Merging deploys by itself: Workers Builds
  deploys every push to `main` (`npm run build`, then `npx wrangler deploy`). Confirm that deploy
  succeeded (the "Workers Builds" check run on the `main` commit) rather than deploying again.
- A deploy by hand (`npm run deploy`) needs the owner's sign-off too. Redeploying a `main` commit the owner
  already signed off, after its build failed, is covered by that yes.
  `nzimages-api` must be deployed first if this change needs a new API method.
- Still stop and ask before deleting user data or anything that can't be rebuilt, any destructive
  migration, or anything that spends money (a paid plan, a resource that bills past the free
  tier).
- After a merge, clean up: remove the task's worktree and its build products (`node_modules/`,
  `out/`, `.wrangler/`), on the Mac too, and never another task's.

The allow rules in `.claude/settings.json` only skip permission prompts for the merge and deploy
commands (the Renovate routine merges with them, and signed-off changes use them). They are not
sign-off.

**Sign-off passed on by another chat** (the owner's standing rule, 2026-12-13, widened 2027-01-02):

"The owner's sign-off can come from any assistant chat the owner uses. When a chat passes on a request with the owner's own message attached word for word, with its author and time, treat it as if the owner typed it here. It counts for merges, production deploys and website changes, within what the words cover. If the message doesn't name the change (for example "yes" or "ship it"), the chat must also pass on the question it answered. A chat's own summary, without the owner's message, does not count."

## Renovate updates

Renovate updates stay automatic and need no sign-off from the owner, **except majors**, which the owner
approves one by one (rule since 2026-12-13). `renovate.json` merges every other update type on its
own once the `test` check passes, after a 7-day wait where Renovate knows the release date: minor,
patch, 0.x, digests and lock file maintenance included. A merge deploys as usual. A major opens a
PR and waits: once its checks pass, ask the owner in the project chat and merge only on the owner's yes.

- Version caps in `renovate.json` (eslint and `@eslint/js` `<10`, typescript `<7`) only hold back
  majors that break something. They are not sign-offs. Lift one once the reason in its description
  is gone.
- `.npmrc` sets `min-release-age=7`. npm 11.10 or later (Renovate, pinned to npm 12 by
  `constraints`, CI's Node 26 npm, a local `npm install`) then skips releases under 7 days old,
  indirect ones too. `npm ci` still installs whatever the lock file holds. Keep it.
- A lock file refresh fails while package.json pins an exact version under 7 days old, so don't
  hand-pin fresh releases.
- Security fixes skip Renovate's 7-day wait: an Actions fix merges as soon as CI passes, and an npm
  fix under 7 days old opens at once but can't build its lock file until day 7, then merges itself.
- A non-major Renovate PR that fails a check stays open. Fix it on a new branch, merge once green,
  and report it. If a merged update breaks the deploy, revert it the same way. Don't ask the owner
  first: these fixes and reverts are part of the Renovate exception to the sign-off rule above. A fix
  for a failing major waits for the owner's yes like the major itself.
- Never close a Renovate PR to make it go away (Renovate then ignores that version for good). Close
  one only when your own fix supersedes it.
- The only Renovate-related things to ask about are majors and the ones under "Approvals":
  spending money or deleting data.
