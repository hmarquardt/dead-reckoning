# Presentation & identity closeout (2026-12-04)

Branch `main`, commits `ef43008` + `3e0f665` + this one. Deployed as web worker version following `3665f6b6`.

## Working public URLs

| Route | URL | Card |
|---|---|---|
| Observatory | https://deadreckoning.elasticbanana.com/ | `/og/observatory.png` |
| Lifecycle Atlas | /atlas | `/og/atlas.png` |
| Proof of Signal | /proof-of-signal | `/og/proof-of-signal.png` |
| Receipt Book | /receipts | `/og/receipts.png` |
| The Daily Reckoning | /daily-reckoning | `/og/daily-reckoning.png` |
| Methodology | /methodology | `/og/methodology.png` |
| **About** | **/about** | `/og/about.png` |
| Edition 2026-12-03 | /daily-reckoning/2026-12-03 | `/og/edition-2026-12-03.png` |
| Edition 2026-12-04 | /daily-reckoning/2026-12-04 | `/og/edition-2026-12-04.png` |

All cards are real 1200x630 PNG (`file` confirms `PNG image data, 1200 x 630, 8-bit/color RGB`), served with
`Cache-Control: public, max-age=604800, immutable` and `X-Content-Type-Options: nosniff`; unknown slugs 404.

## Verified

- **Server-rendered metadata.** HTML for all eight routes carries route-specific `<title>`, description,
  canonical, `og:*` and `twitter:*` with absolute HTTPS image URLs, `og:image:type image/png`,
  1200x630 dimensions, alt text and `summary_large_image`. No page advertises `card.svg` any more.
- **Crawler simulation.** X, Facebook, LinkedIn and Discord user agents all receive identical metadata
  (no UA branching). This is a simulation of crawler fetching, **not** confirmation that the platforms now
  render a card: that can only be observed after the platforms re-scrape the URLs (X needs a fresh
  post/refresh, LinkedIn's post inspector, Facebook's sharing debugger, Discord a re-linked message).
- **Browser verification.** 32 combinations (8 routes x Chromium/WebKit x 1280/390) pass: 200, rendered
  `h1`, seven nav destinations with exactly one active, footer acknowledgement, favicon link present, no
  page errors and no CSP violations. Screenshots in `docs/screenshots/presentation-*`.
- **Analytics.** The collector is `cflab-analytics`, site 12 (`as_ZS2dFsruFE4QNOnrzbJJg1`, slug
  `dead-reckoning`), domain `deadreckoning.elasticbanana.com` active. Live rows now include `/about`
  pageviews and a `section_view` event with `section=about`, plus edition paths. Synthetic checks are
  distinguishable by `utm_source=cline_agent`, `utm_medium=synthetic_verification`; headless-browser
  verification traffic is untagged but identifiable by user agent and session. Genuine public traffic: none
  observed yet beyond the operator's own visits.
- **Sitemap/RSS.** Sitemap lists ten URLs including `/about` and all three dated editions; RSS items carry
  a per-edition card enclosure and `media:content`.

## Production checkpoint (16:33 UTC, read-only)

- **Coverage throughput:** 113 complete `txcov/v1` windows, 2 failed; 4 new windows in the ~30 min after the
  8-call slice took effect, so the uplift is real but still too fresh for an honest percentage. The 80-100 %
  figure remains a projection.
- **Censoring/queue:** 511 resolutions censored `censored_incomplete_coverage` vs 109 resolved under
  `txcov/v1` (107 negative, 2 positive); 0 failed windows in 6 h, 0 overdue challenges, 1 missing window in
  24 h (the 15:45 incident only). A new failure mode is visible: one window saw 386 signatures but only 2
  transactions, which is worth watching.
- **Continuity/attestation:** AI lane 6 verified, 4 expired (pre-fix); conventional lane 58 verified,
  1 expired, 1 finalized-unverified. No new failures since the scheduler fix.
- **AI:** 26 requests today, $0.0756 of $1.00; 51 lifetime, $0.1724 of $10.00.
- **Longer horizons:** 1 h / 6 h resolvable; 24 h issuance now possible; 72 h not until the archive spans
  74 h (eligible ~22:00 UTC on 2026-12-04 for the earliest window). No settlements at 24 h+ yet.
- **Five-credit weight: documentation error, not a regression.** `forecast-worker/src/rpc.ts` charges
  `getTransactionsForAddress = 10` and `getProgramAccounts = 10`; `5` is only `DEFAULT_CREDIT_WEIGHT` for
  unknown methods. The earlier "five credits" line was mine and is corrected in
  `THROUGHPUT_AND_PUBLICATION_UPDATE.md`.

## Limitations

- Platform rendering of the new cards is unverified until X/Facebook/LinkedIn/Discord re-scrape; only
  crawler-facing responses and the PNG bytes are verified here.
- Edition cards exist for 2026-12-03 and 2026-12-04 only. Card generation is a manual step
  (`python3 ops/generate_social_cards.py`) with the dates listed in the script; it is not yet wired into the
  edition publication job, and the sitemap keeps an explicit edition-date list for the same reason.
- No licensed figures, raw observations or restricted identifiers appear in any card, meta tag or README.
- CF Lab authenticated dashboard rendering remains unverified (no operator credentials); event ingestion is
  verified at the D1 row level instead.
