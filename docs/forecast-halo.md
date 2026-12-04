# Display forecast halo

Gold and USD/IRR main charts now default to an additive mean absolute price error
halo. For every eligible historical prediction whose observed target is available,
compute `abs(predicted - observed)`, then take the arithmetic mean. The visible
boundaries are exactly `prediction - MAE` and `prediction + MAE`, including future
central scenarios. This is a retrospective price-distance statistic, not a
confidence interval, quantile range, or trading-risk limit.

The server aggregates the entire eligible model history, independently of chart
start/end and zoom. Gold uses every eligible daily five-calendar-month forecast
origin, with monthly refitting and only matured training outcomes before that
origin; existing coverage and H/D causality restrictions remain. USD uses all
native five-observation-session forecasts since its evaluation start, in whole
IRR units. Each selected/custom formula has its own aggregate. Missing outcomes,
missing predictions and projected actual prices are excluded. Reference-coefficient
gold mode has no causal sample and exposes an unavailable automatic distance.
A zero mean is valid; absent history is `null`, never zero or an invented width.
USD frozen-origin backtest aggregates are capped at that origin.

A forecast-only reader receives aggregate count, MAE, price unit and first/last
target dates without factors, coefficients or raw calibration records. The popup
above the chart exposes this sample context in Persian dates. Users can choose
manual distances above and below independently, including zero and Persian digit
input, or return to the continually updated mean. Display preferences use the
existing chart-local workspace/draft mechanism: server persistence requires the
existing drawing/layout write permission, while readers can retain a local draft.
No role grants are widened. Different personal cards have independent settings.

The renderer keeps blue observed values, the red forecast and translucent red
halo. Toggling the central forecast hides both boundaries. Null central values
remain gaps; adding a boundary does not create observed anchors. JSON chart
exports include the chosen display method and aggregate context; CSV contains the
actual displayed boundary values. Changing the halo never refits models or changes
prices, model outputs, archived issued bounds, simulator fills or order suggestions.
Historical issued-order charts retain their original recorded calibration.

Tests cover arithmetic, all-history/window independence, causal sample fencing,
USD/IRR units, scoped report projection, nulls and zero, asymmetric settings,
unchanged central data, persisted reader drafts, Chromium/WebKit and mobile widths.
