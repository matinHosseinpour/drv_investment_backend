# Main forecast error ribbon

The main chart now displays the same translucent-red *style* as the direct
horizon cards. Its bounds are calibrated separately for its own rolling
five-calendar-month forecasts, preserving every existing point estimate.

`engine/forecast-intervals.cjs` selects one eligible historical origin per month
for the active registered formula or refitted factor subset. Each sample is
predicted with the daily-origin Ridge fit available at that historical origin; the
fit's latest training outcome must precede that origin. Calibration uses
`100 * ln(actual / prediction)` and the existing five-calendar-month target /
first observed close within seven days convention. Calendar display supplements
are not independent calibration samples.

For each displayed prediction, only samples whose **actual outcomes strictly
precede its own origin** and whose origins lie within the prior ten years enter
the 10th/90th percentiles. Projected future origins cap this cutoff at the
dataset reference date. With at least 30 eligible errors:

```
lower = point_prediction * exp(q10 / 100)
upper = point_prediction * exp(q90 / 100)
```

The H/D threshold knowledge-date restriction, selected features, cohort and
quality exclusions are retained. The historical sample pool, training cutoffs,
per-prediction calibration count and cutoff are available in full authorized
JSON reports. Forecast-only responses expose bounds/count/status and static
policy, without coefficients, factors or sample-level training audits.

This is a pointwise empirical error range, not a guaranteed 80% future coverage
or simultaneous path interval. Monthly five-month errors overlap. Existing
model-selection and revised-source limitations remain. Scenario bounds are
conditional on the main chart's displayed future-input assumptions; uncertainty
in those assumptions is not estimated. Bias can place the point estimate outside
the empirical interval. Insufficient calibration and hindsight reference mode
produce null bounds. Missing values are never replaced with a fixed percentage.

New worker outputs include the enrichment. Existing cached reports acquire it
on read using a bounded, calibration-only cache keyed by immutable snapshot,
report path, modification time and size. Old forecast files and point estimates
are not rewritten. CSV remains the existing price export; full authorized JSON
contains the new audit and bounds.

Both the administrator dashboard and the scoped forecast viewer use
`withMainForecastBand`. Lower/upper lines share the forecast's visibility, use
red interval semantics and contribute to autoscaling. The polygon attaches to
the continuous boundary series so it remains visible while zoomed into only
future dates, even when the past forecast segment has no visible bars. There is
no invented blue observed anchor. Gaps remain gaps; exact bounds appear in the
shared touch readout and PNG contains the shaded polygon.

Tests verify unchanged point forecasts, independent historical refits, later-data
invariance, selected-factor calibration, missing/reference cases, cached-report
upgrade and permission-safe serialization. Browser checks cover light/dark,
320/390px screens, future-only zoom, source/bound agreement, actual/forecast
toggles, forecast-only users, and actual exported red pixels above the central
curve (which ordinary area-to-zero shading cannot provide).

The rolling-origin evaluation principle and prediction-interval terminology
are described in [Forecasting: Principles and Practice, chapter 5](https://otexts.com/fpp3/toolbox.html).
The exact empirical calibration choices above are this application's method.
