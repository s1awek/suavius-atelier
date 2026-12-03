# Operations & deployment notes

Durable operational knowledge for the Suavius Atelier store. Written after the 2026-05-27
session where several of these gotchas cost real time.

## Stack

- **Hosting:** Vercel (project + team configured in the Vercel dashboard; the deploy-check
  script reads them from `VERCEL_PROJECT` / `VERCEL_SCOPE`). Push to `main`
  auto-deploys to production.
- **Database:** Neon Postgres, **two separate branches** (endpoint ids live only in the
  respective `DATABASE_URL`, not in the repo):
  - dev branch — used by local dev (loaded from `.env`)
  - production branch — used by Vercel
  - Vercel's `DATABASE_URL` is a Sensitive env var (unreadable after saving). Pull the prod
    string from the Neon console when a maintenance script genuinely needs it.
- **Storage:** Cloudflare R2 (product images). **Payments:** Stripe. **Email:** SMTP
  (provider + mailbox live in `SMTP_HOST` / `SMTP_USER`, not in the repo) via
  `src/lib/email.ts` (transactional) + Payload's nodemailer adapter (admin/internal mail).

## Deploy flow

`vercel.json` build command (production only):
`pnpm payload migrate && pnpm build`. So every prod deploy runs DB migrations, then the
Next build (which statically prerenders pages — see `generateStaticParams`).

### Local guardrails (automatic — Husky)

Git hooks enforce quality so a broken build never reaches Vercel:

- **pre-commit** runs `lint-staged` → `eslint --fix` on staged JS/TS files. A commit with
  lint errors is blocked.
- **pre-push** runs `pnpm lint && pnpm typecheck` over the whole repo. A push with any lint
  error or type error is blocked — and those are exactly what fails a production build.

Bypass only in a real emergency with `--no-verify` (and then fix forward immediately).

### Deploy checklist

Before pushing to `main`:
1. `pnpm verify` — runs `lint` + `typecheck` + a full local `pnpm build`. This is the
   pre-deploy gate: if it's green, the Vercel build will be too. (`next build` type-checks
   the whole repo including `scripts/` and `tools/`, so one stray type error fails prod.)
2. Sweep the dev console for the routes you touched: `pnpm inspect <path> --w=800`
   (screenshots + reports console/JS/network errors).

After deploying: `pnpm deploy:check` — waits for the deployment, surfaces build-log
warnings/errors, and checks the **production** live site (HTTP status + browser
console/JS/network). Treat dev-console-clean + deploy:check-clean as the done bar.

**Gotcha: stale theme CSS from the Vercel build cache** (2026-09-25, commit `807551e`). The deploy served
new markup and new utility classes, but the `@theme` colour tokens from the previous `styles.css`
(`--color-warm:#f5f0e8`, no `--color-board`), while a local `pnpm build` of the same commit produced the
new tokens. A **Redeploy with "Use existing Build Cache" unchecked** fixed it (checked by fetching the
live CSS file). After any deploy that changes `src/app/(frontend)/styles.css`, fetch the CSS linked from
the live `/` and confirm one new token value is in it; if not, redeploy without the build cache.

Deploy cadence: batch related changes; deploy at sensible checkpoints. Don't deploy on
every tiny edit (clutters Vercel), don't let changes pile up for weeks either.

## Sales switch (catalogue-only mode)

`src/lib/sales.ts` holds one constant, `SALES_PAUSED`. While it is `true` the site is a
catalogue: no prices (cards, product page, search, home hero, OG images), no cart button or
drawer, no add-to-cart, stock alerts or gold-foil interest form, no payment badges, no
`Offer` in the product JSON-LD and no `product:price` / `og:price` meta (Pinterest Rich Pins
and Google read those), the bespoke page shows a notice instead of the commission form, and
`POST /api/checkout/session` answers 503 before touching Stripe, so a cart kept in a
browser from before the pause cannot pay. Every page shows `SALES_PAUSED_NOTICE` in the top
bar. Orders already paid, the Stripe webhook, newsletter and contact form are untouched.

- **State since 2026-10-21: paused.** Owner's decision: physical products on hold. The Etsy
  listings of the physical shop were deactivated the same day (repo `etsy`,
  `docs/shop-b-suspension.json`).
- **Reopen:** set `SALES_PAUSED = false`, push to `main`, then on the live site check a
  product page (price, Add to cart) and `/bespoke` (form back).
- Measured before the push (local `pnpm start` of the build): home, `/products`, a product page
  at 1280 and 390 px and `/bespoke` had no cart button, no "Add to cart", no euro price, the
  notice present, 0 page errors; the checkout endpoint returned 503.

## Content editing & on-demand revalidation

Public pages are statically prerendered / ISR-cached (each route sets `revalidate`).
Editing content in the **production** admin (`/admin`, writes to the prod Neon branch)
shows on the live site **immediately** — no redeploy. Payload `afterChange`/`afterDelete`
hooks call `revalidatePath` for exactly the affected routes:

- product → its page + `/products` + `/` + its category + any collections that include it
- collection / category / page → own page + relevant listings + `/`
- Settings global → whole-tree layout revalidation (header/footer everywhere)
- slug/category change revalidates both the old and the new path

Code: hooks in `src/collections/hooks/revalidate.ts` (factory `makeHooks(resolver)` →
afterChange + afterDelete), helper `src/lib/revalidate.ts` (lazy `next/cache` import,
every call guarded — a safe no-op in CLI/seed contexts). Time-based `revalidate` windows
stay as a fallback. **Deploys are only for code changes; content lives in the DB.**

Gotcha: editing **locally** only touches the dev Neon branch and never reaches prod (the
prod build reads the prod branch). Real content is edited in the production admin.

## Redirects

`Redirects` collection (`from` -> `to`, `permanent`). Rows are auto-created when a
product/page/collection/category slug changes (`collections/hooks/redirect.ts`) and can be
added by hand. Two layers apply them:

1. **Hard 301/308 via middleware + Vercel Edge Config** (`src/middleware.ts`). The redirect
   map is mirrored into Edge Config by the Redirects collection hooks (`lib/edge-config-redirects.ts`).
   This is the SEO-correct path and needs these env vars:
   - `EDGE_CONFIG` — read connection string (also contains the `ecfg_…` id), auto-injected
     when the Edge Config store is connected to the project.
   - `EDGE_TOKEN` — a Vercel API token, used for writes via the Vercel REST API.
   - `VERCEL_TEAM_ID` — the team id (`team_…`), required for team-owned Edge Configs.

   After connecting the store, seed it once: `pnpm exec tsx scripts/sync-redirects-edge-config.ts`
   (with the prod `DATABASE_URL` + the write env vars).
2. **In-page fallback** (`lib/redirects.ts` `applyRedirect`, called from dynamic pages on a
   404). Works without Edge Config but is a soft redirect (200 + meta-refresh) because of
   streaming. Middleware runs first, so once Edge Config is set up this rarely fires.

If the Edge Config env vars are absent, the write is a no-op and only the soft fallback
applies — nothing breaks.

## Neon pooler + `search_path` (the big one)

Symptom: intermittent `relation "X" does not exist` (settings, pages, payload_migrations…)
during **migrate**, **build SSG**, or **runtime** — even though the tables exist. Cause:
the pooled connection (`-pooler` host) reuses PgBouncer backends whose `search_path`
doesn't include `public`, so unqualified table names don't resolve. It's intermittent, so
deploys "sometimes" pass.

Fix applied: `ALTER ROLE <db_owner_role> SET search_path TO "$user", public;` on the prod
branch (persists across compute restarts, applies to new backends). If bad backends are
already warm in the pool, they clear when the Neon compute **autosuspends** (~5 min idle)
or via "Restart compute" in the Neon console — a cold start spawns fresh backends.

When using `psql` against Neon directly: append `&sslrootcert=system` (verify-full needs a
CA) and **schema-qualify** tables (`public.pages`), since a one-off psql session may also
land on an empty-`search_path` backend.

## Running scripts against the production DB

```bash
# ALWAYS NODE_ENV=production — without it Payload boots in dev mode and tries to
# drizzle-push the schema over the pooler, which mutates prod and poisons the pool.
DATABASE_URL="<prod-url-from-the-Neon-console>" NODE_ENV=production \
  pnpm exec tsx scripts/<script>.ts
```

Back up first for any state change. A full `pg_dump` needs a client matching the server
major (Neon is PG 17; Ubuntu's pg_dump 16 refuses). For targeted backups, dump the rows
you'll touch as JSON: `psql "<url>&sslrootcert=system" -tAc "select row_to_json(t) from public.<table> t"`.

Existing helper: `scripts/update-legal-pages.ts` refreshes DB-stored legal page content
from the seed definitions (forces `NODE_ENV=production`, schema-qualified, idempotent).

## Migrations

Payload migrations live in `src/migrations/`. Workflow: `pnpm payload migrate:create`,
commit, push — the prod deploy runs `pnpm payload migrate` automatically. The baseline
`*_initial` migration is recorded in `payload_migrations`; migrate skips already-applied
ones (assuming the search_path issue above is resolved).

## Security updates

- **2026-09-18: Payload security release 3.90.0 / 3.90.1** (12 advisories patched in 3.90.0, incl. a critical
  auth-token issue GHSA-66wr-7vmr-p5jq and RCE via first-register; `gh api repos/payloadcms/payload/security-advisories`).
  The store was on 3.84.1 (last deploy 2026-07-23, commit `7f600f4`). **Update prepared locally on 2026-09-21**:
  `payload` + all `@payloadcms/*` -> 3.90.1; `next` 16.2.6 -> 16.3.5 (required: `@payloadcms/next@3.90.1` peer range is
  >= 16.3.3, and Next 16.2.6 itself has published advisories: two critical from 2026-08-25, GHSA-2xp9-vwfh-vxw4 RCE in
  the Image Optimization API with AVIF, patched in 16.3.3, plus a 2026-07-21 batch of SSRF / middleware-bypass / DoS
  issues patched in 16.2.11); `eslint-config-next` 16.3.5; `@aws-sdk/client-s3` ^3.1136 (peer of `storage-s3`).
  Migration `20260921_124512_add_reset_password_requested_at` adds `users.reset_password_requested_at` and
  `_objectkey` on `media` / `personalization_uploads`; it runs on prod through the `vercel.json` build command.
  Verified locally: lint / typecheck / `next build` green; REST + browser smoke (admin login, product save, R2 upload
  and delete, `/_next/image`, customer SVG through `/api/personalization/upload`, Stripe test checkout session);
  R2 objects carry `Cache-Control` and, for customer SVGs, `Content-Disposition: attachment` after upload.
  Tracking: `.workspace/payload-security-update-2026-09-stan.md` (local, gitignored) and Trello card 13x3REX4.
  **Status: DEPLOYED 2026-09-21** - commit `68bab92` on `main`, Vercel production build succeeded (GitHub deployment 6569220450, 13:14 UTC, ~4 min after the push). Verified on production right after: `/` 200, `/admin/login` 200, `/api/media?limit=1` 200 with `_objectKey` in the document - that field exists only in 3.90, so both the new code and the migration are live. Build log not inspected (no Vercel CLI on the workstation); a failed `payload migrate` would have failed the build.
  Lessons from this case:
  1. Install with **pnpm 10** (`npx pnpm@10 …`): pnpm 12 fails with `ERR_PNPM_IGNORED_BUILDS` (it ignores
     `pnpm.onlyBuiltDependencies`) and links `node_modules` to a different store; Vercel builds with pnpm 9/10 from
     lockfile 9.0. A half-installed `node_modules` from the wrong pnpm major must be removed before retrying.
  2. Never run `pnpm payload migrate` against the dev branch: dev gets its schema from drizzle push on `next dev`
     (`payload_migrations` holds only `initial` plus the `dev` marker), so `migrate` tries to replay every old migration
     and hangs. Dev workflow is `migrate:create`, then `next dev` (push), then commit the migration for prod.
  3. `R2 cache-control set failed … UnknownError` in the logs on every upload is `HeadObject` 404 from the first
     `afterChange` pass (collection hooks run before the storage plugin's upload hook; `UnknownError` is the SDK's
     message for a 404 on HeadObject). The plugin's follow-up document update re-runs the hook once the object exists,
     so the headers land. Same hook ordering in 3.84.1; cosmetic, not a regression.
  4. Next 16.3 deprecates `src/middleware.ts` in favour of `proxy.ts` (build warning only; codemod
     `npx @next/codemod@canary middleware-to-proxy .`). Not part of the security update. `next dev` on 16.3 also
     writes `AGENTS.md` + `CLAUDE.md` into the repo root (set `agentRules: false` in `next.config.ts` to stop it);
     they were removed before commit. A failed pnpm 12 run leaves a placeholder `pnpm-workspace.yaml`
     (`allowBuilds: … set this to true or false`) - delete it, the real setting lives in `package.json` `pnpm.onlyBuiltDependencies`.
  5. Payload security releases are announced on Discord #announcements (@everyone); the Discord mail notification carries
     no content, so read the GitHub advisories, then check `package.json` here.

- **2026-11-30: Upstash SDK security advisories** (Upstash mail "Security update: upgrade your Upstash SDKs").
  Relevant here: `@upstash/redis` 1.41.1 (GHSA-47w4-pcfr-c689 subscribe/psubscribe channel names, GHSA-4mjg-j935-75w4
  user-chosen field names in results) and `@upstash/ratelimit` 2.2.2 (GHSA-68ff-r5pp-v2p3 untrusted identifiers).
  **Exposure: none found.** `src/lib/ratelimit.ts` uses only `slidingWindow` with the client IP as identifier; the
  ratelimit issues need `resetUsedTokens()` with an attacker-controlled identifier, or `tokenBucket` with
  `dynamicLimits`/`enableProtection`; the redis issues need `subscribe`/`psubscribe` or hash/stream/search results,
  none of which the store calls. Upgraded anyway (2026-12-03): `@upstash/redis` 1.38.0 -> 1.41.1,
  `@upstash/ratelimit` 2.0.8 -> 2.2.3 (2.2.3 requires redis ^1.41.1; 2.2.4 skipped, younger than the 3-day release
  age and its only fix concerns non-Upstash Redis backends). No code changes: the new reserved-identifier check
  (`dynamic`, `denyList`, `events:<n>`, `ipDenyListStatus` throw) runs only in `tokenBucket`. Note redis 1.40.0 changed
  the default `responseEncoding` to `false` (plain JSON instead of base64); the limiter's Lua replies are numbers.
  Verified locally: `pnpm verify` green; a live limiter run against Upstash with the new SDKs (unique key prefix,
  analytics on, keys deleted afterwards) allowed 3 and blocked the 4th call for an IPv4, an IPv6 and `unknown`.
  Lesson: inside this repo `pnpm` runs as 10.x (the `packageManager` pin), which does not read the pnpm 11+ global
  `config.yaml`, so a global `minimumReleaseAge` set there is silently ignored (`pnpm add` picked ratelimit 2.2.4,
  2 days old). Pass `--config.minimum-release-age=4320` explicitly, or set it where pnpm 10 reads it. `node_modules`
  had again been installed by pnpm 12 (store v11); reinstalled with pnpm 10 from the unchanged lockfile.
  **Status: DEPLOYED 2026-12-03** - commit `a768d6f` fast-forwarded onto `main`, Vercel production build succeeded
  (GitHub deployment 8249884159, 07:52 UTC, about a minute after the push; preview from the work branch built first).
  Verified on production right after: `pnpm deploy:check --no-wait` clean (12 routes 200, no console/JS/network
  errors on 3 routes in a browser); one `POST /api/contact` with a non-JSON body returned 400 `Invalid request`, so
  the limiter ran with the new SDKs without throwing (it runs before body parsing; a throw would be a 500).
