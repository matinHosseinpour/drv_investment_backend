# Full observed history and causal forecast coverage

The display loads every stored original price date. Collection follows bounded TGJU pagination (10,000 rows per page, at most 50,000 total), validates the reported count on every page, and rejects incomplete continuations. Existing observations win over supplements. Neither calendar gaps nor unavailable forecasts are filled.

Public archives retrieved on 2026-12-06:

- TGJU `ons`: 12,209 observations, 1979-12-26 through 2026-12-05. Genuine provider OHLC is used only when internally valid; close-only observations stay close-only.
- Daqiqeh/BourseView: 3,593 earlier USD dates from 1981-09-29 through 1998-06-21, preceding the existing archive. The downloaded JSON contains 8,997 rows, fewer than the article's 13,109 claim. These are daily averages of reported quotes, **not closing-auction prices**. The documented original IRR values are divided by ten only for the IRT market cache; the USD model converts back exactly once. Existing USD values are preserved.
- IMF IFS `M.IR.PCPI_IX`, via DBnomics: 788 finite original monthly CPI observations, 1957-01 through 2025-05. The extension requires at least 24 overlapping months and verifies one constant scale against every overlap (254 matched months in this retrieval). This changes the index base only and preserves monthly inflation. Current CPI observations win; missing months remain absent. Current retrieved vintages do not prove historical release vintages.
- Official Shanghai Gold Exchange daily reports: 3,127 Au99.99 close prices, 2003-03-20 through 2017-01-26. All 28 same-date overlaps exactly match the existing Dailyhq close series. Trading dates come from report titles, never later list publication dates. Four reports omit the contract and one official page contains no price table; these five dates remain absent. Premium calculation requires at least ten exact same-day gold, FX and SGE observations in a completed month; current monthly values are preserved.

Reproduce the explicit import with `node tools/collect-sge-history.mjs --dir artifacts/sge --out artifacts/sge/collected.json`, then `node tools/import-historical-inputs.cjs --sge artifacts/sge/collected.json --usd <downloaded-json> --cpi <downloaded-json>`. Source URLs, retrieval timestamps and raw SHA-256 hashes are included in the compressed seed archives. The imports are never implicit network activity at startup.

Sources: https://api.tgju.org/v1/market/indicator/summary-table-data/ons ; https://d-learn.ir/p/usd-price/ ; https://d-learn.ir/usd-price-archive-json ; https://api.db.nomics.world/v22/series/IMF/IFS/M.IR.PCPI_IX?observations=1 ; https://en.sge.com.cn/data_DailyReport .

## Forecast boundaries

The V22 equation, feature set, minimum training size and input age rules are unchanged. This archive moves its first complete feature vector to 2012-08-01 and its first causal displayed target to 2014-11-01 (previously 2019). Earlier predictions remain unavailable: GLD did not exist before 2004, broad goods/services USD starts in 2006, and the IM technical factor requires 78 complete genuine OHLC months. A different historical benchmark or baseline is not silently substituted.

USD uses the same selected no-intercept equation and strictly earlier realized targets. Before 2023, an identically zero training column has an unidentified coefficient (`null`). It can contribute only while its effective forecast input remains **exactly zero**, per the original missing-regional-signal policy. A first unseen nonzero signal returns unavailable until it becomes identifiable. Nonzero rank deficiencies still fail. Minimum 50 targets and the fixed published post-2023 parameters are unchanged. This retrieval produces its first historical target on 1981-12-08; no warm-up forecasts are invented.

Iranian gold V1 remains exact 18/24 parity. Each historical target requires both real input observations strictly earlier than the target and at most three calendar days old. Future targets require both source-model forecasts on that exact date. Source gaps remain unavailable. These are historical reconstructions with current archives, not claims of forecasts issued at the time.

Historical USD fitting uses expanding square-root QR prefixes with Givens rotations; empirical bands retain exactly the same earlier realized sample cutoffs. Cached horizon weights are algebraically equivalent to the original recursion. An 11,264-record comparison of prices and original calibrated bounds has maximum relative floating-point difference 5.33e-15, with identical nulls and calibration counts. The complete default worker stays inside its existing memory/time limits.
