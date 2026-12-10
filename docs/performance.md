# Chart request performance

## Scheduled forecasts in 1.6.3

`ForecastScheduler` checks once a minute and runs due work sequentially
under a SQLite lease. Each successful publication is due again after 12
hours. A failed shared publication keeps its last valid result and can retry
after five minutes. Gold D1 has a separate worker and a 12-hour gate after
a successful run. Market data collection has its own schedule.

The gold chart reads the report and horizons from one publication at
`GET /api/models/forecast-publication`. The gold default, horizons and
factor forecast routes, the USD default and factor forecast routes, and
`GET /api/iran-gold/default` also serve prepared results. A read without
a usable result returns HTTP 503 with `FORECAST_NOT_PUBLISHED`. The D1
chart reads its archive and keeps its existing unavailable response.
`publication.publishedAt`, `nextAt` and `status` describe the publication.
Results can be stale when overdue or when their input snapshot is superseded.
Read permissions and field filtering apply to all responses. An explicit
factor snapshot must match the published result.

`PUT /api/models/forecast-selection` and
`PUT /api/usd-models/forecast-selection` register the account's active
selection for the next scheduled round. Identical active selections share
a calculation. Explicit scenario, backtest and revision jobs have their
own endpoints and permissions.

## Viewport continuity in 1.6.3

Both chart engines save signed-in users' viewports in local storage on the
same origin and browser profile.

- Advanced Charts keys by account, panel context, resource and surface.
  `front/src/modules/financial-chart/native-viewport.mjs` retains up to 24
  symbol and resolution entries per key. Each entry holds the visible range,
  time anchor, fractional bar spacing and offset, and the main price scale
  settings and manual bounds. `AdvancedChart.tsx` saves after a 120 ms
  debounce and on page exit or unmount. It restores after data is ready and
  when returning to a saved symbol and resolution.
- `front/src/components/Chart.tsx` keys by account, panel context, resource,
  surface, time mode, workspace, label and slot. The saved view holds the time
  anchor, fractional logical range and manual axes for each pane. It saves
  after a 180 ms debounce and on page exit or unmount, skipping replay and
  transient restores. It restores with the first data and reapplies the
  saved view after layout settles.

The price and forecast views check for prepared data every 60 seconds and
when the page becomes visible. Advanced Charts delivers changes to the last
bar and newly appended bars through `subscribeBars`. A changed forecast
updates the study that owns it. A historical correction reloads data on the
existing widget and restores its viewport. Holding the previous frame during
that reload requires a native chart screenshot. Lightweight Charts updates
series on the existing instance and restores its anchored range and manual
axes.

## Verification

`node --test test/forecast-publications.test.mjs test/forecast-selections.test.mjs`
checks scheduling, reuse, stale and cold responses and selection isolation.
Frontend `test/native-datafeed.test.mjs` covers selective forecast study
updates, last-bar changes, appends and historical corrections.
`node test/native-viewport-browser.mjs` exercises Advanced Charts and the
limited-access Lightweight Charts view in an isolated Chromium desktop and
mobile-width WebKit preview. It checks reopening, viewport preservation
through background updates and the absence of a busy state during the
Advanced forecast repaint. The Advanced price range is compared within
one pixel.

Production acceptance requires matching both live revisions to the release,
checking HTTPS health and sign-in, and confirming a completed forecast round
on Pole and a subsequent scheduled round. Check the prepared response and
its input timestamp separately from its publication time. Check zoom and
scale on physical-device Safari and each supported chart and resolution.
The isolated browser tests cover the two recorded routes.

## Historical baseline in 1.5.7

Release 1.5.7 separates the hourly archive scan from the two-second quote clock.
Startup still warms the archives; the archive scheduler checks once a minute and
retains provider cooldowns and the existing hourly retrieval policy. Quotes keep
their two-second schedule. No observation or forecast is downsampled or removed.

The gold default chart projection has a process-local LRU of at most two entries
and 16 MiB of serialized retained values. Its identity includes the snapshot,
default path and input/output inode, size, modification and change times. Atomic
file replacement invalidates it. The cache stores derived market data only;
authentication, permission checks and response filtering still run per request.
Personal jobs use their existing ownership checks and are not put in this cache.
USD defaults reuse the result only for the same immutable snapshot and Tehran day.
Cold processes and new source snapshots still perform the required calculation.

The main chart requests price history, metadata and its default forecast in
parallel. Genuine prices can paint while a forecast is pending; a status label
identifies that state. Stable empty data and live-quote references avoid rebuilding
the entire native series for unrelated React renders. Native layouts, drawings,
independent visibility, gaps, full archive precision and daily fitting are retained.

Before changes, Pole had one logical CPU, approximately 1.92 GiB RAM and about
1 GiB swap in use. Two sequential authenticated HTTPS samples on 2026-12-05:
gold default 3757/5637 ms (4,802,842 uncompressed bytes); USD default 4129/710 ms;
price history 116/110 ms. These are small diagnostic samples, not a capacity test.
Nginx already enabled JSON gzip. An ephemeral account was removed in `finally`;
only route names, durations and byte counts were recorded.

The browser regression holds the forecast response and verifies that more than
6000 genuine historical prices render in TradingView before releasing it, then
verifies that the forecast appears. It runs in Chromium and WebKit. Cache tests
cover source replacement, byte limits, snapshot changes and per-account filtering.

The fixed-origin integration test allows up to two minutes for its real worker
on a single-core release host. Its previous 30-second polling budget expired
with the worker still running on Pole. It still requires a completed result and
checks the same origin, ownership, export and no-future-reference contracts.

Reference: [Node.js event-loop guidance](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop).
