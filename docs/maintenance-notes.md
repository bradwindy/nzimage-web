# Maintenance notes

Things learned while running and updating the site that [`README.md`](../README.md) and
[`CLAUDE.md`](../CLAUDE.md) don't cover.

## Checking a deploy

Workers Builds reports on each `main` commit as the check run `Workers Builds: nzimages-web`:
`gh api repos/bradwindy/nzimage-web/commits/<sha>/check-runs`. When several PRs merge within a
minute or so, the earlier commits may get no Workers Builds check run because a later build
replaced them. Check the latest commit's run instead. Every merge to `main` redeploys the site,
docs-only ones included.

## Performance decisions

Measured in December 2026, in Chromium with large sample photos and against the live API.

- **No thumbnail preview before the full photo.** Live thumbnails took about 340 to 1,360 ms,
  often longer than the full photo, and are only about 150 px.
- **The first 5 photos download in parallel, not one after another.** A simulation with live
  timings showed parallel is quicker at 10 Mbps and up, and in the slowest 10% of cases.
- **Photos are decoded just before they show** (see `app/page.tsx`), because a decoded photo can
  take up to 180 MB. Average memory over the first 45 seconds fell from about 556 MB to 347 MB,
  but a long run can still peak about as high as before.
- **Most of the wait for the first photo is outside the site:** the API call (`/api/images?n=10`
  took about 270 to 560 ms) and the museums' own image servers.

## Photo text cleaning

Some DigitalNZ records hold HTML in their titles and descriptions (`<p>`, `&nbsp;`, and a broken
`nbsp;` with no `&`). The site cleans them in `lib/nz-image.ts` rather than in the API, so the API
spends no CPU on it (`lib/plain-text.ts`). Only known HTML tags are removed, so text such as
`a < b` or `<jane@example.org>` stays. Entities are decoded one at a time, so record text can
never become markup, and markup that was escaped upstream (`&lt;p&gt;`) is removed too.

## Dependency updates

The rules are in [`CLAUDE.md`](../CLAUDE.md) ("Renovate updates"). Practical notes:

- On the Renovate Dependency Dashboard, "Pending Status Checks" usually means an update is still
  in its 7-day wait, not that it failed.
- fast-check 5 has no default export (use `import * as fc from "fast-check"`), and `fc.assert`
  always returns a Promise. Await every call, or a failing property only shows up as an
  unhandled rejection instead of a failed test.

## Known gaps

- The site has only been tested in Chromium. Safari and Firefox are untested.
- The Content-Security-Policy in `public/_headers` allows scripts only from the site itself, so
  Cloudflare's Web Analytics script can't load and collects no visitor stats. Allowing it would
  need its origin added to `script-src` and `connect-src`.
