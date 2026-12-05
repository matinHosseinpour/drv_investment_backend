# GPP USD/IRR V4 workspace

The dollar chart forecasts **Iranian rials per free-market US dollar**. It has
its own immutable source snapshots, model workers, jobs, issue archive, factor
endpoints and permissions. Gold's Ridge fit is never reused for dollar returns.

## Model and time contract

`engine/usd-specification.json` transcribes the user's 3 December 2026 V4
specification. `engine/usd-models.cjs` implements its V0–V4 equations, exact
coefficients, 30 **previous** matched-date medians, fixed clipping bounds,
independent missing-gap fallbacks, previous **USD session** timing, and block
AR(1) recursion. CPI requires consecutive monthly values and becomes usable on
the first day of the second following Gregorian month. This is a declared
availability proxy, not a verified historical-vintage database. CPI is selected
at the decision date even if the latest published currency close is older;
that close retains its original source date.

Registered feature prefixes retain the supplied frozen pre-2023 coefficients.
Other feature combinations fit **all** selected slopes by no-intercept OLS on
eligible 2012+ origins whose five-session targets precede 2023. No holdout
outcome is included. Insufficient or rank-deficient training is unavailable.
Removing factors never silently zeroes published coefficients for a custom fit.

The native target is the fifth subsequent **recorded** close. Main historical
predictions use that target. The six future cards and frozen five-calendar-month
backtest use the documented recursive extension. Their assumed calendar is
Saturday–Thursday with Friday carry; lunar holidays and actual unscheduled
closures are not known. These are conditional scenarios, not independently
calibrated five-month regressions. Backtest exogenous inputs, source origin and
coefficients stay fixed; post-origin prices are comparison values only.

Bands use horizon-specific log errors, and only errors with already observed
targets at or before the forecast's information cutoff. At least 30 prior errors
are required. The 10th–90th interval is descriptive, not guaranteed 80% coverage.
The dollar workspace shows every price, export and OHLC value in **IRR**, while
other existing market quote cards may still explicitly use toman.

## Sources and refresh

`seed/usd-models.json` is actual downloaded public data with source URLs,
retrieval timestamps, original-unit metadata and SHA-256 digests, normalized by
`engine/usd-data.cjs`. Iran Market USD/AED close and genuine OHLC are converted
from toman to rial exactly once. TGJU `afghan_usd` is already rial. It is the
Herat dollar quote, not the AFN currency. Missing exact-date pairs are never
filled with adjacent prices. Missing volume remains missing.

Monthly all-items CPI is IMF `IMF.CPI.IX.M` via Statistics of the World's full
history API. The original August 2026 vintage was not attached; operational
metrics are computed from the retrieved vintage and are distinct from the
quoted document metrics. Quoted MAPE is never represented as reproduced live
accuracy. The given worked V4 example is verified numerically in unit tests.

With `AUTO_REFRESH` enabled outside tests, the dollar collector runs at startup
and hourly, updates source health, publishes content-addressed snapshots and
recalculates live outputs. Failed sources retain their last valid observations,
are marked stale/unavailable, and retry. A complete failure keeps the last
published snapshot. Network requests have HTTPS, host allowlists, size/time
bounds and abortable shutdown. Input downloads and calculations are private
runtime files, excluded from Git.

## API and access

`/api/usd-models/{prices,metadata,default,factors,prediction-history}` and owned
`/api/usd-models/jobs/...` mirror chart capabilities with `usd.*` permissions.
Reading prices, reading forecasts, inspecting factors, changing factors, running
analyses, backtesting and exporting are separately authorized. Forecast-only
serialization removes coefficients, factor definitions, input values, sources,
training audits and feature selections. New USD permissions do not rewrite
existing roles or user grants. The server validates every action and job owner.

The issue archive contains actual stored live outputs only; historical target
revision runs are labelled reconstructions and never inserted as past issues.
Factor subset history is scoped to its requesting user; the default V4 archive
is shared only among authorized USD forecast readers. Chart-only overlay
changes do not create forecast jobs.

## Validation

- `npm run build && node --test test/usd-models.test.mjs`
- `node test/usd-e2e.mjs` (isolated temporary DB and in-memory random accounts)

Browser checks use WebKit/Chromium mobile contexts. Device safe insets are
simulated in headless tests; they are not physical-iPhone certification.

## Daily reconstruction before 2023

Reports now request target history from 2000-01-01 and retain the genuine 1999
USD warm-up. The published coefficients were trained before 2023; applying them
to earlier origins would introduce later training outcomes. For those origins,
the same selected no-intercept equation is instead fitted independently on each
decision date using only five-observation targets strictly before that date.
At least 50 complete examples and full column rank are required. No terms are
dropped to force a prediction; insufficient histories remain null. The 30 prior
matched-pair windows and CPI availability rule remain unchanged. The fixed
published parameters continue to apply from 2023, preserving the worked example.
These are retrospective reconstructions under the current specification and
retrieved source vintages, not forecasts issued in 2000. Model constants and
source publication assumptions are not proof of their historical availability.

Backtest and revision date inputs accept 2000 onward, while issued-forecast
history still contains only genuinely recorded issues. Report-cache method 3
invalidates old jobs that omitted pre-2023 targets. Forecast bands and summary
errors use the same origin-specific fits; a frozen-origin backtest excludes later
outcomes. Native evaluation uses actual recorded closes, not generated sessions.
