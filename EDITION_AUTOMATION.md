# Automated research-edition publishing

Status: **live** (`dead-reckoning-web`, commit that ships `web/src/edition-publication.ts`).

A dated Daily Reckoning edition used to require a local Python run and a hand-edited date
list. It now requires exactly one thing: the publisher puts the edition into the public
bundle. Everything else — permanent URL, social card, Open Graph/Twitter metadata, edition
index, RSS, sitemap, versioned preview images — is produced by the Worker.

## Pipeline

```
observatory/publish.py  ──►  public bundle (R2)  ──►  reconcile (cron, */10 min)  ──┐
                                                     on-demand (first request)     │
                                                                                   ▼
                     editions/index.json (KV)  ◄── sanitise → SHA-256 → merge ──► card PNG (KV)
                              │                                                        │
             ┌────────────────┼─────────────────┬──────────────────┐                   │
             ▼                ▼                 ▼                  ▼                   ▼
        og:* / twitter:*   sitemap.xml       rss.xml         /api/editions   /og/edition-<slug>-v<N>.png
        (server-rendered)                  (card enclosure)      (index)      (immutable, rendered in-Worker)
```

## Why it is built this way

* **The public Worker holds no bucket capability.** It reads publication artifacts over
  HTTPS and always has. Card rendering therefore happens *inside* the Worker: an SVG card
  is composed from the existing design system (`web/src/cards.ts`, a port of
  `ops/generate_social_cards.py`) and rasterised with `@resvg/resvg-wasm` plus vendored
  Inter subsets (`web/src/vendor/`, hashes in its README). Playwright cannot run here, so
  the Python generator now only produces the seven static route cards.
* **KV is the only write capability added.** It stores presentation state: slug, published
  title/summary, a content hash, the rendered card and the list of card versions. No raw
  observations, no licensed market data, no evidence payloads. Cards are 1200×630 PNGs of
  text the publisher already published.
* **The registry outlives the bundle.** If a later refresh stops listing an edition, the
  registry keeps the record, the article URL, the card and the sitemap entry.

## Versioning and corrections

`content_hash` covers the public presentation fields (title, summary, headline, revision,
revision count, synthetic flag). When it changes:

* `card_version` increments → the pinned card URL changes
  (`/og/edition-2026-12-04-v1.png` → `…-v2.png`), so every platform fetches a fresh image
  instead of serving a stale cache;
* the permanent article URL `/daily-reckoning/2026-12-04` does **not** change;
* the previous version stays stored and keeps resolving — historical previews are never
  overwritten;
* the card kicker gains `· CORRECTED`, and the record keeps `first_seen_utc`.

Cache headers: pinned versions are `immutable, max-age=31536000`; the unversioned
`/og/edition-<slug>.png` is `max-age=300` so a correction reaches crawlers quickly.

## Failure behaviour (tested)

| Scenario | Behaviour |
|---|---|
| Render fails | Edition is published anyway (record written first); failure is logged, retried next tick; article, feed and sitemap stay correct |
| Same edition reconciled twice | No write, no re-render, no new version (duplicate guard) |
| Invalid or restricted edition | Rejected entirely — bad slug, missing text, or a mint-like identifier keeps it out of every public artifact |
| Bundle stops listing an edition | Registry keeps it; permanent URL, card and sitemap entry survive |
| Unknown edition date requested | Soft 404: canonical kept, `robots: noindex`, section card as fallback |
| Unknown card version pinned | 404 (history is never re-minted from newer content) |
| Reconcile throws | Cron logs `edition_reconcile_failed`; the site is unaffected |

## Operating it

Nothing to run. To confirm health:

```bash
curl -s https://deadreckoning.elasticbanana.com/api/editions | jq '.edition_index'
curl -sI https://deadreckoning.elasticbanana.com/og/edition-<slug>-v<N>.png   # expect image/png + immutable
curl -s https://deadreckoning.elasticbanana.com/sitemap.xml | grep daily-reckoning
curl -s https://deadreckoning.elasticbanana.com/daily-reckoning/<slug> | grep -E 'og:image|robots'
```

Cron runs at `7,17,27,37,47,57 * * * *`. Each tick logs one JSON line:
`{"event":"edition_reconcile","published":[…],"unchanged":[…],"rejected":[…],"cards_rendered":N,"card_failures":[…]}`.
A repeated `published: []` with a growing `unchanged` list is the healthy steady state.

To force a publication immediately (also how the local smoke test runs):

```bash
npx wrangler dev --test-scheduled       # then: curl http://localhost:8787/cdn-cgi/local/scheduled
```

## Known limits

* The **article body** still comes from the bundle: the registry holds presentation data
  only, so a card and metadata can never outrun the licensed text they describe. If the
  bundle has no edition, there is no edition — by design.
* KV is eventually consistent across colos (seconds). Cards and metadata are pinned to a
  content hash, so a stale read can only ever serve the previous *consistent* pair.
* Edition cards exist only for editions the registry has seen; the seven static route cards
  remain committed PNGs generated by `ops/generate_social_cards.py`.

## Verification record (2026-12-04, production)

Deploy: `dead-reckoning-web` version after `88f535c`, cron `7,17,27,37,47,57 * * * *`
registered, KV binding `EDITIONS` (`e4b36d37424a4cef96c01f7a21922032`).

| Check | Result |
|---|---|
| `GET /og/edition-2026-12-01-v1.png` | `200 image/png`, 160,685 bytes, `PNG image data, 1200 x 630, 8-bit/color RGBA` |
| Repeat fetch of the same pin | byte-identical; `Cache-Control: public, max-age=31536000, immutable`, `ETag: "edition-card-2026-12-01-v1"` |
| `GET /og/edition-2026-12-01.png` (latest) | `200`, `max-age=300` |
| `GET /og/edition-2026-12-01-v9.png` (pin that never existed) | `404` |
| `/daily-reckoning/2026-12-01` metadata | canonical kept, `og:image` = pinned `-v1.png`, title not duplicated, no `noindex` |
| `/daily-reckoning/2099-01-01` (unpublished) | `robots: noindex, follow`, section card fallback, canonical kept |
| `sitemap.xml` | edition listed with `changefreq: daily` and `lastmod` |
| `rss.xml` | item carries `<enclosure type="image/png">` and `media:content` at the pinned URL |
| `api/editions` | returns `edition_index` with `card_url` and `canonical_url` |

Local workerd runs (`wrangler dev --test-scheduled`) exercised the scheduled handler twice:

```
{"event":"edition_reconcile","published":["2026-12-01@v1"],"unchanged":[],"rejected":[],"cards_rendered":1,"card_failures":[]}
{"event":"edition_reconcile","published":[],"unchanged":["2026-12-01@v1"],"rejected":[],"cards_rendered":0,"card_failures":[]}
```

That is the first-publication and duplicate-suppression path end to end, including a real
resvg rasterisation inside workerd. Production has so far been observed through the
on-demand reconcile path (identical function) because the only edition in the public bundle
is the 2026-12-01 synthetic validation edition, which was already reconciled on first
request; the cron schedule itself is registered, not yet observed ticking in a tail.

## Tests

`web/tests/edition_publication.test.ts` (12 tests) covers: single publication, duplicate
suppression, correction versioning with `v1` retention, render failure isolation plus retry,
historical preservation when an edition leaves the bundle, rejection of invalid and
restricted editions (including a mint-like identifier), sanitisation, hash stability across
key order, card-path parsing, unknown pins, layout fitting for pathological copy, and the
public index shape. `web/tests/web_worker.test.ts` adds registry-driven metadata for a
published edition and the `noindex` soft-404 for an unpublished one.
