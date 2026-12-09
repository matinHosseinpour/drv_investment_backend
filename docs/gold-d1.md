# One-session gold forecast

The experimental GPP V23-D1 London–COMEX formula forecasts the next observed
16:00 New York XAU/USD close. Its historical input contract uses the original
V22 reconstruction and the fixed complete-case dates from the session
experiment. The website's five-month V22 dataset has a different horizon and
source definitions.

The calculation fits at the start of each origin month using only targets
settled before that month. It needs 750 complete baseline observations and 200
complete prior residuals. The correction uses the 20-joint-session median and
the mean of lags 5–7. The residual fit also uses the full grid warm-up. The
earliest complete grid term assumes the 50-of-60 threshold can be used during
warm-up and that the 20-row mean requires all 20 terms. Confirm the exact
common-sample dates against the reference run before using its backtest claims.
The baseline V22-D1 is used when the correction or a required venue is missing.

## Online operation

The backend runs the collector in a separate worker. The scheduler checks
every minute and the market readers reuse recent successful observations
until their next check. Source timestamps remain distinct from check times.

| Input | Online update |
| --- | --- |
| Recent spot close and half-hour comparisons | [Biquote XAUUSD](https://biquote.io/docs/), 1-minute H1 and 5-minute M30 checks. Only closed candles with a positive tick count are eligible. |
| Longer XAU/USD history | [Sepaul Research, CC BY 4.0](https://github.com/sepaulresearch/market-datasets), historical reconstruction to its documented cutoff. Older Dukascopy observations backfill in bounded batches. |
| COMEX hour around the NY close | Yahoo Finance GC=F hourly quotes and volume, checked every 15 minutes. A normalized record is accepted only at the documented 15:00 NY bar start after the hour ends. |
| London close and volume | Yahoo Finance IGLN.L, checked hourly. |
| Shanghai and inherited economic factors | The application's existing SGE, Treasury, SPDR, CFTC and other scheduled sources. FRED CPIAUCSL and ECB CNY/EUR and USD/EUR are checked separately. |

The website's market quote retains its own live cadence. It is not used as a
completed NY candle. A current D1 forecast needs the completed origin close and
prior factor row. It does not wait for a bar or price from the future target
session. Until the next session is observed, its next-weekday target date is
explicitly scheduled, not an asserted future observation. A confirmed session
can move that date within the specification's four-calendar-day maximum. The
price and original issue time are retained when the actual next close arrives.
A scheduled target expires at 16:00 New York; an outdated origin never generates
further targets.

The chart's optional `candles` are observed H1 OHLC aggregated between consecutive
recorded NY 16:00 closes, including daylight-saving transitions. Their final
close must equal the corresponding forecast anchor. These are close-to-close
NY 16:00 sessions, not UTC-midnight or conventional NY 17:00 daily candles.
The collector allows the normal NY 17:00–18:00 maintenance pause and weekend
closure; any other missing hour, incomplete final hour, invalid OHLC or anchor
mismatch withholds that candle. Shortened holidays with unavailable hours
therefore remain gaps. No volume or missing bar is invented. All published
closes remain available independently of candle coverage. Older archives without
OHLC honestly remain close-only until refreshed. The inherited UTC daily OHLC
used by the model's technical factors and all forecast calculations are unchanged.

The calibrated online series is a reconstruction. It uses the website's
World Bank monthly silver input and multiple sourced spot histories. The
original session-coverage mask is reconstructed from contiguous hourly bars
for training. Online forecasts on other observed origins do not enter that
training sample. The report's adjusted and baseline rows retain separate
model IDs. Vendor entitlement, eventual coverage and publication delays can
vary. Source gaps remain absent.

If required coverage is incomplete, the refresh keeps the last published
forecast archive and its pinned calculation input. New observed closes can
settle pending issues and appear in the price series, while the feature series
and training window stay at the pinned input date. The daily endpoint serves
the retained default history. Custom selections replay historical fits from
the same input and use the new closes only to settle existing issues.

With the automated job enabled, its normalized state and atomically published
forecast go in the backend's usual storage directory. Operators can run the
same worker once against a validated application snapshot:

```sh
node tools/refresh-gold-d1.cjs PATH_TO_ACTIVE_SNAPSHOT PATH_TO_STORAGE python3
```

## Reference replay

`tools/prepare-gold-d1.py` prepares a local JSON input. Use a Python environment
with PyArrow for the Parquet inputs. The tool accepts these files and columns.

| Argument | Source and format |
| --- | --- |
| `--features` | `GPP_V22_reconstructed_features.csv` with `date` and the 25 columns `Y2 S U V Q Q3 Q6 E H C D F T J I Z M O SP2 SP11 X BD9 A IK IM` |
| `--eligible` | Original eligible origin dates as a CSV with a `date` column |
| `--h1` | [MT5 XAUUSD H1](https://huggingface.co/datasets/vichetkao/xauusd_dataset_2026), `xauusd_H1_labeled.parquet`, UTC bar starts and prices only |
| `--m30-reference` | The same dataset's reference `xauusd_M30.parquet` |
| `--m30-sepaul` | [Sepaul XAUUSD M30](https://github.com/sepaulresearch/market-datasets), multi-timeframe ZIP or `xauusd_m30.csv`, UTC bar starts |
| `--gc` | [Trading-Commodity GC 60-minute CSV](https://trading-commodity.com/download/gc/), `datetime_et,close,volume` (Eastern bar start) |
| `--igln` | [London IGLN.L](https://finance.yahoo.com/quote/IGLN.L/history/) actual USD close and volume, normalized to `date,close,volume` |
| `--shanghai` | The reference Au99.99 daily close in CNY/g, normalized to `date,close` |
| `--ecb` | [ECB EXR](https://data.ecb.europa.eu/data/datasets/EXR) combined historical USD and CNY against EUR, CSV with `CURRENCY,TIME_PERIOD,OBS_VALUE` |

Use ISO dates. Set `--as-of` to the last completed anchor date to include.
For a current forecast, also pass `--next-session` from the trading calendar
and include the eligible final anchor date. For an historical replay, omit
the next-session argument. Older coefficients in the document are retained as
test references.

```sh
python tools/prepare-gold-d1.py --features features.csv --eligible eligible.csv \
  --h1 spot-h1.parquet --m30-reference spot-m30.parquet --m30-sepaul sepaul.zip \
  --gc gc.csv --igln igln.csv --shanghai sge.csv --ecb ecb.csv \
  --as-of 2026-06-29 --output aligned.json
node tools/import-gold-d1.cjs aligned.json ./artifacts/gold-d1-check
```

The importer reports the observation, prediction, and corrected prediction
counts. Compare its dated output with the original backtest, including cohort
counts, before importing into the application's configured storage directory.
The API reads the atomically replaced `gold-d1.json` on demand. An unresolved
prediction expires at the target close. The gold chart opens the one-session
view when a current forecast is available. The archive remains accessible
through the horizon control. Measured halo distances use corrected rows with
settled targets in this archive.


## Specification audit: 6 December 2026

The gold chart now defaults to this one-session formula even when only settled
archive predictions are available. An unavailable daily model remains explicitly
unavailable; it does not silently select the five-month equation. The five-month
horizon remains an explicit separate choice. The London–COMEX candidate keeps its
experimental status. The rejected three-market correction is not added.

The implementation uses the document's exact percentage-log-return inverse,
25-column feature order, one-calendar-day feature fence, seven-day tolerance,
750-row monthly baseline, population standardization and ridge penalty 4. The
London–COMEX term uses the joint three-market observation sequence, previous-20
median, mean of lags 5–7, full-grid residual warm-up, 200 matured residuals, penalty
1 and a centered correction with no residual-mean intercept. Removing the
correction retains the daily baseline. A custom baseline subset is fitted again
with the same complete-case training mask and target-date fences; it has a
separate custom model ID. It never uses the five-month coefficients.

The new factor catalogue exposes PHILC, the three bases, their differentials,
SGE/IGLN/GC prices, volumes, ECB FX and the three comparison spot closes. Raw
sources and rejected-family differentials are plot-only inputs, not additional
regression terms. The 25 aligned baseline inputs are also available. PHILC is
an effective formula switch. Plot switches never trigger fitting. Daily formula
and plot preferences are separate from monthly preferences. All input routes
require gold factor reading; refits require factor editing and forecast-running
grants. Forecast-only responses omit inputs, coefficients and fit audits.

The inherited slope-change input now looks up the previous observed 10Y–2Y
spread independently from the previous 2Y yield. This preserves the document's
as-of definitions when the two source calendars differ.

The June 26 numerical example is reproduced to the precision of its printed
coefficients. The retained original reconstructed feature CSV, eligibility mask
and complete reference experiment were not supplied with this change. Therefore
this audit does not claim to reproduce the reported 3,873/1,352 cohorts, MAPE,
bootstrap intervals or December weights from those numerical snapshots. Online
reconstruction and its source timing/vintage limitations remain identified as
such. The newer coefficients come from actual available inputs and matured
outcomes. No missing historical value is replaced with a forecast or zero.

## Chart display policy: 7 December 2026

Version 1.5.24 opened the five-calendar-month forecast.
The experimental one-session model remains an explicit horizon choice; it is
never stretched or recursively reused as a five-month equation. The five-month
view retains historical native outcomes and joins the registered direct daily
horizon forecasts from the current origin. Compact chart responses retain every
dated horizon point and null gap without transmitting the raw fitting archive.
Custom feature sets obtain their own refitted horizon job; a mismatched snapshot
is rejected rather than mixing two formula runs. USD/IRR retains its registered
path and Iranian 18-karat gold joins the two exact target-date input forecasts.

Native point selection uses exact source dates on mouse click or phone tap.
Panning preserves that selection; markers follow each source's native price
scale. Missing actuals never acquire a marker at future forecast dates. Raw
normalized factor values and published OHLC remain in the persistent point strip.

## Local V23 audit and pointwise loading: version 1.5.25

Version 1.5.25 opened V23-D1. The separate horizon selector names the
one-session V23 and five-month V22 equations explicitly. The supplied V23
document does not define a five-month V23 equation; monthly input lags are not
forecast horizons. Historical non-trading dates remain gaps.

Every subsequent online chart request replays all dated predictions in an
isolated worker from immutable, source-bound observations. Simultaneous readers
share only a currently running calculation, not a completed result. Each origin
uses its own feature row at or before the previous calendar day, its actual
historical monthly fit and matured residuals. The response includes calculation
time and specification revision, without giving forecast-only users fit inputs.
First issued next-session forecasts are retained in the local database by factor
selection and origin; collecting revised inputs or confirming a holiday-adjusted
target cannot overwrite them. Collector publication remains atomic and separate.

The current reconstruction has fewer training observations than the paper and
incomplete recent London comparison history. The exact original reconstructed
matrix and eligibility mask were not attached. The document's numerical example
and mathematical timing can be verified; its quoted original backtest cannot
be claimed as reproduced. Missing cross-market inputs use the documented V22-D1
fallback and are disclosed on the chart. No missing venue price is synthesized.

This change was requested for local use only. Release notes and isolated mobile
captures are preparation artifacts, not authorization to push or deploy.

## Local five-month default: version 1.5.26

The main gold chart opens the registered 25-factor V22 five-month forecast,
following the user's revised request. Its future series contains the published
direct daily-horizon predictions from the current Tehran origin through five
calendar months, joined to the historical forecast without filling missing
prices. At that version the experimental V23-D1 calculation ran only after explicitly selecting
its one-session horizon. Formula and plot preferences remain separate.

## Fixed five-month charts: version 1.5.27

All chart surfaces omit forecast settings, archive coverage and the model/horizon
selector. The shared gold/USD chart always uses the existing five-calendar-month
forecast path; changing factors also keeps this fixed endpoint and the registered
V22 refit. The one-session equations and their source histories remain available
to the existing authorized data APIs, without a main-chart horizon switch.
Observed market, source-dataset and fund-flow charts remain observation-only.
Historical/revision date tools and independent factor, indicator and visibility
controls retain their own purposes. This update remains local only.
