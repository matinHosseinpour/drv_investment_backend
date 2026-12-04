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
