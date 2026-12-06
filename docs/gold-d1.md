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
completed NY candle. A current D1 forecast becomes eligible when the next
observed session is confirmed and the required origin close and prior factor
row exist. Closed markets can show the archive while awaiting the next
session. An issued forecast is retained when its actual target price arrives.

The calibrated online series is a reconstruction. It uses the website's
World Bank monthly silver input and multiple sourced spot histories. The
original session-coverage mask is reconstructed from contiguous hourly bars
for training. Online forecasts on other observed origins do not enter that
training sample. The report's adjusted and baseline rows retain separate
model IDs. Vendor entitlement, eventual coverage and publication delays can
vary. Source gaps remain absent.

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
