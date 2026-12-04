# Technical indicators and data monitoring

The shared chart renderer offers 34 study families. Indicators are visual calculations and never change model fitting, coefficients, training inputs, frozen origins or forecasts. Observed price lines use theme-aware slate, candles use standard green/red, and forecasts and their halo use blue. Auxiliary studies have stable individual colors and no area fill. Ichimoku fills only the interval between its two leading spans.

## Correct input history

RSI is a price momentum oscillator, not actual cash entering or leaving a market. It requires published closes, not volume. MFI, CMF and OBV are separate volume-based indicators; none measures the net subscriptions/redemptions of gold funds.

The previous close-based RSI recurrence already used Wilder smoothing. The important input defects were restarting the seed at the displayed date window and failing to connect genuine OHLC history to studies. CMO smoothing and MACD/Stochastic initialization were also corrected against an independent oracle.

Price views obtain `/api/technical/:asset?snapshotId=...`, independently of forecast jobs. The response retains pre-window observations from 2000 onward, available candle fields, real volume where published, source/retrieval dates, provisional status and input capabilities. Factors retain their original unnormalized history for indicator calculations; only overlay results are transformed onto a normalized display axis. A study never reads observations after its own input bar. Hidden pre-window data is warm-up, not future data.

A live view may replace/add **today's** observed point with a real provider quote. The point is labeled provisional. Historical backtests and revision views do not opt into this mutation. Earlier closes with conflicting provider revisions are not silently mixed into an immutable model snapshot. Closed-bar RSI in Monitoring excludes today's provisional quote. The indicator dialog separately allows including/excluding the current bar.

Published bars are observations, not calendar days. Weekends/holidays and missing records are not interpolated. Explicit `carried_forward` UI points are excluded. Equal prices on separately published bars are valid zero changes, not automatically discarded. Provider daily-session boundaries can differ from another broker's feed, so identical formulas do not guarantee identical values across different feeds.

## Calculation conventions

Let `C`, `H`, `L`, `V` be close, high, low and genuine traded volume. Missing inputs remain unavailable. Population standard deviation uses divisor `n`. All EMA/RMA recurrences start with the mean of their first complete valid window and restart after a missing input.

| Study | Formula / default |
| --- | --- |
| SMA / EMA / WMA | 20 bars; EMA alpha `2/(n+1)`; WMA weights `1..n`, newest has weight `n` |
| DEMA / TEMA | `2*EMA(C)-EMA(EMA(C))`; `3*E1-3*E2+E3`, default 20 |
| HMA | `WMA_floor(sqrt(n))(2*WMA_floor(n/2)(C)-WMA_n(C))`, default 20; floor convention follows the author's integer formula |
| Bollinger Bands | `SMA20 ± 2*population_stddev20` |
| Envelope | `SMA20*(1 ± 2/100)`; multiplier is percent |
| Close channel / Donchian | Highest/lowest 20 closes versus highest `H` / lowest `L` over 20 genuine candles; these are different studies |
| Rolling regression | OLS fitted value at the last point in a 20-bar window |
| RSI | Wilder 14: `g=max(C-Cprev,0)`, `l=max(Cprev-C,0)`, `RMA_t=(13*RMA_prev+x)/14`; `100*RMA(g)/(RMA(g)+RMA(l))`; first result needs 15 closes |
| MACD / PPO | EMA12 versus EMA26; EMA9 signal. MACD fast seed is aligned to the slow seed as in TA-Lib MACD; outputs are masked until signal initialization. PPO is percent difference divided by slow EMA |
| Stochastic RSI | Wilder RSI14; relative position in its 14-bar RSI range, scaled to 0–100; SMA3 K, SMA3 D; thresholds 20/80 |
| ROC / Momentum | `100*(C/C_12bars_ago-1)` / `C-C_10bars_ago` |
| TRIX | Percent change of a triple EMA15 |
| CMO | Wilder-smoothed gains/losses: `100*(RMA(g)-RMA(l))/(RMA(g)+RMA(l))`, default 14, matching TA-Lib |
| TSI | `100*EMA13(EMA25(change))/EMA13(EMA25(abs(change)))`; EMA7 signal |
| Standard deviation / annualized volatility / Z-score | Population close SD20; population SD20 of log returns times `sqrt(252)*100`; `(C-SMA20)/SD20` |
| ATR | Wilder RMA14 of `max(H-L,abs(H-Cprev),abs(L-Cprev))`; requires actual candle history |
| ADX / DI | Wilder directional movements and true range, DI14, RMA14 DX, matching TA-Lib's initialization |
| CCI | Typical price `(H+L+C)/3`; `(TP-SMA20(TP))/(0.015*mean_absolute_deviation20(TP))` |
| Stochastic / Williams %R | High/low14 range; Stochastic uses SMA3 K and SMA3 D; Williams is `-100*(highestH-C)/(highestH-lowestL)` |
| OBV | First valid volume seeds the cumulative series; add/subtract current volume according to close direction, unchanged for an equal close |
| MFI | 14-bar positive/negative flows of `TP*V`, classified by TP direction; `100*positive/(positive+negative)` |
| CMF | 20-bar sum of `((2*C-H-L)/(H-L))*V`, divided by 20-bar volume sum |
| VWMA | `sum20(C*V)/sum20(V)` |
| Session VWAP | Cumulative `TP*V / V`, reset each source session; intraday OHLCV required. A missing session input invalidates the remainder of that session |

Weekly/monthly studies aggregate genuine observed candles and volumes, never fabricated OHLC. Weeks are Gregorian Monday–Sunday; months are Gregorian calendar months. UI dates remain Persian. Current incomplete aggregates are marked provisional. Volatility uses 52/12 observations per year for weekly/monthly aggregation; source mode's convention is 252, which is an explicit assumption rather than a universal market calendar.

RSI edge convention: both average gain and loss zero => 50; no losses and positive gains => 100; no gains and positive losses => 0. This agrees with the installed TA-Lib core 0.8.3 oracle; some other library versions use a different flat-market convention. Zero-range Stochastic/Williams/CCI and zero-flow MFI use 0. Volume denominators of zero in VWMA/CMF/VWAP yield unavailable values.

## Ichimoku

Defaults: Tenkan 9, Kijun 26, Span B 52, displacement 26 **observed bars**.

- Tenkan: `(highest(H,9)+lowest(L,9))/2`.
- Kijun: `(highest(H,26)+lowest(L,26))/2`.
- Senkou A: mean of Tenkan/Kijun, plotted 26 bars forward.
- Senkou B: `(highest(H,52)+lowest(L,52))/2`, plotted 26 bars forward.
- Chikou: current close plotted 26 bars backward. It is a retrospective annotation, not information available at the earlier displayed date.

The cloud is the interval between A/B; incomplete inputs leave gaps. The spans contain existing historical data displaced on the chart; they are **not a future price forecast**. Beyond the last published bar, daily displacement uses nominal future weekdays (without an exchange holiday calendar); weekly displacement uses nominal Fridays and monthly displacement uses calendar month ends. These date positions are display estimates, not fabricated observations or precise future exchange schedules. Open/high/low must pass candle validation before candlestick rendering; a live quote without a published opening price does not become an invented candle.

## Public price and volume sources

TGJU summary-table history supplies separate open/low/high/close fields for ounce gold/silver, Iranian free USD/EUR, USDT/IRR, 18K gold, mithqal, silver999 and world base-metal benchmarks. Explicit divisors preserve USD versus rial/toman units. Requests ask for at most 10,000 rows; provider totals and truncation are disclosed. Availability differs by asset; there is no invented history before a series started.

TGJU's selected responses do not publish actual traded volume. A spot/free-market instrument has no single exchange-wide consolidated volume in these feeds. Futures, ETF or crypto-exchange volumes must not silently replace spot or Iranian free-market volumes. Such volume-dependent studies remain unavailable with `MISSING_VOLUME`.

Iran Mercantile Exchange responses supply real traded kilograms and a volume-weighted daily price for the exact existing product filters. They enable OBV/VWMA where sufficient data exists, but do not supply a daily high/low/open candle; MFI, CMF, Ichimoku etc. remain unavailable there. AhanOnline rebar history is a published close series, not OHLCV. Collection or parsing failures preserve the last good data and appear in Monitoring; they do not justify substituting another product.

## Continuous collection and Monitoring

While the backend is running:

- TGJU quotes: every 2 seconds; industrial quotes/trades: every 15 minutes.
- Daily archive refresh: hourly, plus initial warming; per-source cooldown and shared inflight requests prevent client request storms.
- Model coordinator: every 15 minutes, with per-source intervals up to 12 hours; failed cycles retain the last good snapshot and retry after five minutes. Monthly/weekly source publications remain at their actual publication frequency.
- Chart technical inputs: every 30 seconds while visible; shared browser requests are deduplicated. A new published close/current quote recalculates attached indicators without fitting a forecast model.
- Monitoring UI: every 15 seconds. Retrieval time and observation time remain separate. An enabled scheduler or recent HTTP success does not prove a new market observation.

`More -> Monitoring` is authenticated and requires `monitor.read`. Each asset still requires its own chart-read permission. Factor checks/coverage require `gold.factors.read`. Memory/CPU/disk details require the separate `system.monitor` permission (depends on `monitor.read`). New permissions are not silently assigned to existing custom roles; the platform administrator can grant them. The current root admin resolves the new standard admin capabilities as before; support mailbox access remains explicit and separate.

Persisted SQLite checks include each source's last attempt/success, sanitized error code, observation coverage, counts and failures. Recovery/state changes and failures enter a bounded 2,000-event history; the page shows up to 200 scoped recent events. Private provider bodies, stack traces, secrets, database paths and environment variables are not returned. Snapshot read failures are explicit operational events. Counts do not become zero-valued prices.

The server panel measures this application process and its runtime environment. It does not claim independent health checks of Pole, Nginx, Docker, SSH, systemd or every host service. Source reachability in a local test does not prove reachability from production. Daily history older than seven calendar days is flagged stale; model daily/monthly coverage uses 21/75-day warning heuristics, not provider-specific release SLA guarantees.

## Independent verification and reproduction

The frontend fixture `test/fixtures/ta-lib-reference.json` contains synthetic OHLCV and independent outputs for 22 families: SMA, EMA, WMA, DEMA, TEMA, RSI, CMO, SD, linear regression, ROC, Momentum, TRIX, ATR, CCI, Williams, MFI, OBV, ADX/DI, MACD, Bollinger and Stochastic, PPO. All values and warm-up nulls are compared with absolute tolerance `1e-8`. The remaining families have analytic/formula tests; additional tests cover history-window invariance, no later-input leakage, displacement, absent volume/OHLC and live-versus-frozen views.

Oracle: Python wrapper TA-Lib `0.8.3` (PyPI wheel release `0.8.3.post1`), C core `0.8.3 (Nov 21 2026 06:11:51)`, NumPy 2.5.5, Python 3.14.2. Wheels were downloaded over verified HTTPS and checked against official PyPI SHA256 metadata before installing into a temporary ignored virtual environment. TA-Lib is a test oracle, not a new production runtime dependency.

Verified macOS arm64 wheel SHA256 values:

- `ta_lib-0.8.3.post1-cp314-cp314-macosx_14_0_arm64.whl`: `a5cabb151cccf3da3279e0783a16b8a0f1eab517c6e7c4e0adad3f0375c1f99f`.
- `numpy-2.5.5-cp314-cp314-macosx_11_0_arm64.whl`: `7ca51125c76817de53473dae31ddc17213776472761bea9cca68a1a0037a4827`.

Use the backend's `tools/generate-indicator-reference.py --out /path/to/front/test/fixtures/ta-lib-reference.json` with those verified packages to regenerate the fixture. The portable core is checked in identically at frontend `src/lib/technical-core.cjs` and backend `engine/technical-core.cjs`; a paired-checkout test detects drift. Both repos remain independently runnable. Browser tests exercise real authentication and mobile Chromium/WebKit chart controls with isolated synthetic fixtures; separate public-provider audits use actual fetched market history.

## Primary references

- [TradingView RSI / Wilder smoothing](https://www.tradingview.com/support/solutions/43000502338-relative-strength-index-rsi/).
- [TradingView Ichimoku](https://www.tradingview.com/support/solutions/43000589152-ichimoku-cloud/).
- [TA-Lib upstream source and function catalogue](https://github.com/TA-Lib/ta-lib), [functions](https://ta-lib.org/functions/).
- [Alan Hull's original HMA formula](https://alanhull.com/the-hull-moving-average/).
- [TradingView TSI](https://www.tradingview.com/support/solutions/43000592290-true-strength-index/), [Stochastic RSI](https://www.tradingview.com/support/solutions/43000502333-stochastic-rsi-stoch-rsi/), [CMF](https://www.tradingview.com/support/solutions/43000501974-chaikin-money-flow-cmf/), [VWAP](https://www.tradingview.com/support/solutions/43000502018-volume-weighted-average-price-vwap/).
- [TGJU ounce-gold profile](https://www.tgju.org/profile/ons), [Iran Mercantile Exchange](https://www.ime.co.ir/).
