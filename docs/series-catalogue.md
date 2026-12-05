# Collected data in personal charts

`GET /api/series` is the shared, authorized catalogue for new personal cards,
the app symbol picker and the native TradingView symbol search/Compare dialog.
`GET /api/series/:id/history` checks the same source permission again. Board
cards persist stable series IDs; losing a source grant redacts the saved card
without deleting it. A board or native layout cannot grant data access.

The catalogue includes the registered markets (including USDT), market
benchmarks, current gold/USD formula factors, original model input series and
the collected research archives. Archive variants remain separate named series:
for example industrial electricity, diesel, wages and chemicals have different
IDs and source definitions. Prices retain their explicit IRR/IRT or physical
units. Mixed units use the native Compare scale/pane choices.

`datasets.chart.read`, `datasets.drawings.write` and `datasets.export` govern the
research archive. Existing roles are not rewritten to acquire these permissions.
Operational factors continue to require their own gold/USD factor-reading
permissions; a forecast-only account cannot discover or fetch them through this
catalogue. The new archive resource can be assigned with the role editor's
ordinary switches.

## Reproducible archive package

Run `python3 tools/import-series-archive.py --source-dir ../html/data` from the
backend checkout to package the existing public research files. The explicit
input list is in the script. `seed/series-catalogue.json` records each input hash,
series identity, original unit, source URL, original JSON path, observation
coverage and content hash. `seed/series-archive.json.gz` contains the exact
numeric points, null gaps, event records and available row-level publication
metadata. Compression is deterministic. No local DB or credentials are inputs.

Catalogue requests read only small metadata. The archive payload is decompressed
lazily on its first authorized history request. No raw research directory is
required in a runtime image. The importer does not change model formulas, train
models or refresh public sources. Dates remain the original observation/reference
dates. They are not claimed to be historical publication dates. Monthly source
labels from operational model inputs are represented on the source month's
first day, explicitly identified in the history response.

Native symbol IDs use `GPPDATA:<series-id>`. Search, resolve and history callbacks
follow the [official Datafeed API](https://www.tradingview.com/charting-library-docs/latest/connecting_data/datafeed-api/required-methods/).
History callbacks preserve precision, ascending order, exclusive `to`, count-back
history and gaps. Close-only comparisons never receive invented OHLC or volume.
Event-only/unavailable datasets remain searchable and show their actual events
or no-data state. Native comparison choices autosave in the owner's existing
revision-checked layout. Selecting another primary symbol replaces the owned
card's series; it does not retain the prior price model's overlays.

`/data/:id` provides a permission-checked detail destination for any catalogue
entry without adding a card to the user's board.

## Archive display and source limits

The native chart opens a new workspace on the entire available range from 2000,
including forecasts. Existing saved zooms remain intact; “کل آرشیو” restores the
full range on mobile and desktop. Pre-2000 warm-up stays in model inputs and is
not fabricated onto the visible boundary. Gold rendering uses daily calendar
output, preserving its adjusted-origin and non-evaluation labels.

The explicit EUR/AED supplements extend their published observations to
2008-01-21. The AED-implied USD chart inherits those dates and the existing 3.6725
conversion. TGJU/current stored observations win overlaps. Supplemental records
remain close-only, in toman, with provider URLs, hashes and non-vintage status.
`tools/extend-currency-archive.cjs` imports only explicitly downloaded public
Alanchand EUR/AED files; bulk refreshes preserve those supplements.

2000 is the requested boundary, not a claim that every instrument existed then.
Iranian gold, city-specific FX, later funds, USDT and unavailable research series
retain their genuine first observations and null gaps. The IMF CPI query
IRN.CPI._T.IX.M confirmed null pre-April-2004 observations; those rows cannot
supply a 1999/2000 CPI input. Annual inflation, official FX and theoretical gold
parity are never substituted for the corresponding monthly CPI or free-market
price history. Each chart exposes actual coverage; model charts also expose the
first calculable historical target separately.

Native range restoration waits for both primary data and managed studies after
updates. The saved calendar window is reapplied after a price/forecast refresh;
responsive remounts retain the user's chosen time range. This prevents a late
forecast or a phone/desktop resize from silently moving the start of the chart.
