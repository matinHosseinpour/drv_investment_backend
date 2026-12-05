# Iran Gold V1 and historical origin policy

The `gold18` chart retains its existing access identity and now has separately
assignable forecast/formula reading. Existing custom grants are not expanded.
Its API calculates independently published Iranian 18-karat market prices and
forecasts in **IRR/g**. The chart retains its existing **IRT/g** display unit so
saved drawing prices and native layouts retain their scale. One explicit display
conversion divides outputs and the display MAE by 10; calculations and raw API
exports retain IRR. Market caches retain their documented IRT unit.

V1 is exactly `(18/24) * XAU_USD * USD_IRR / 31.1034768`. No fitted premium,
intercept, learned coefficient or contemporaneous target price is used.
For every calendar target, the historical reconstruction advances its own origin
to the previous day, selects strictly earlier source observations and rejects
either input older than three calendar days. Pre-2000 warm-up is retained.
Missing observations remain missing. This is a reconstruction from retrieved
dated archives, not evidence that these predictions were actually issued then;
original publication vintages are unavailable. The supplied paper's quoted
sample counts and metrics are not presented as computed system results.

Future targets join the gold and USD models' own forecasts on the **exact same
target date**, with each input origin no later than the calculation date.
Missing source forecasts produce gaps. Input interval endpoints are not
multiplied. The optional halo is this model's own retrospective mean absolute
price error, not a probability interval.

The main gold model refits at every historical daily origin with only matured
labels strictly before that origin. The legacy `monthly` request enum remains
for saved settings compatibility; its displayed name and execution are daily.
Rolling source lags retain each formula's native calendar/session convention.
The USD document's fixed pre-2023 coefficients are used only in its post-2023
evaluation/forecast period; its five-session historical origins advance for each
record. Missing earlier model inputs do not become invented forecasts.

The bootstrap also extends the model snapshot with newly collected dated
H.15/CBOE/Federal Reserve observations and genuine matching gold closes/OHLC.
It creates a new immutable snapshot, preserves existing values and retains
pre-2000 warm-up. No target-day quote is promoted to a completed bar.

# Public price archives

`collect-iran-market-history.cjs` collects bounded public provider archives with
native units, source URLs, dates and raw response hashes. TGJU is the primary
archive. Alanchand fills USD dates and supplies Istanbul USD/IRT; its earlier
history is compiled from external public archives and is not an independently
verified issue archive. Zarscope supplies only its **market close** field for
Iranian gold; its intrinsic-value field is excluded. Synthetic OHLC is excluded.

The preserved BourseEye public CSV has a verified saved SHA and explicit report
dates. Its pre-TGJU USD segment includes 1999 warm-up and 2000 onward. The live
download returned HTTP 403 during this release, so its original retrieval date
and archived-copy status remain explicit. Repeated provider closes are retained,
not independently interpolated or independently audited.

Supplemental seeds fill missing dates and never overwrite stored observations.
`extend-series-archive.cjs` explicitly extends the four research market archives
without replacing their old values. `seed/archive-coverage.json` inventories all
312 research series and the market sources against the requested 2000 start.
Instrument inception, native frequency and unavailable older periods remain
visible gaps; an annual estimate is never relabeled a daily market quote.

# USD display and AED-derived USD

The display merges the full observed archive, report timeline and newer published
market dates. A short report cannot truncate the archive. Closed supplemental
observations may fill missing USD input dates in a new immutable snapshot;
current-day quotes are display-only and never train or score the model. Quote
timestamps always come from the provider. A stale primary USD quote can fall
back to the newer published Alanchand USD quote, with explicit provenance.

`aed` uses TGJU `price_aed` in IRT/AED. `usd_aed` is the implied USD price
`AED_IRT * 3.6725`, in IRT/USD. It is labeled derived, has its own permission and
never claims independent USD trades or genuine USD OHLC. It is included in
collection, monitoring, the catalogue, native symbol search and chart comparison.
