# Issued forecasts for a fixed target

The target date stays fixed while the chart's horizontal axis is the date/time
an output was issued. Its vertical value is the predicted price of that same
target. The default daily view keeps the last registered issue per Tehran day;
all intra-day updates remain available separately. A stored output is called an
update, not proof that new observations arrived or that every coefficient changed.

Each response includes UTC `serverNow`, `Asia/Tehran`, the current Tehran date,
first/last issue times, current close coverage and each issue's source coverage.
Gold issues retain their published input spot and its genuine observation time.
The browser advances the server clock by elapsed time, polls every minute and
refreshes on focus/visibility changes. New outputs append to history; older
values and the selected target are never rewritten to make a smoother curve.

The shared intraday marker uses the actual current instant, not midnight and not
an earlier observation. In the history chart only, a whitespace time anchor
extends the axis to now. It carries no price, adds no issued forecast, does not
enter readouts or indicators, and does not repeat the last forecast into a gap.
Daily plots continue to mark the current Tehran calendar day. All displayed dates
are Persian calendar dates, independently of the browser's system timezone.

The server excludes issues calculated or issued in the future. Target comparison
prices require an exact published close before today; flagged gold closes remain
unavailable. The target's actual price never becomes a historical model input.
Historical reconstruction and a genuinely issued archive remain separate.

The existing hourly ingestion and minute scheduler build the default gold's new
live horizon after a new snapshot or Tehran day. Reopening cached results does
not create another issue. Dollar outputs use their existing separate archive and
model; its published fixed coefficients are not described as daily retraining.
There is no invented history for days before recording began or missing outputs.

Verification: `node --test test/forecast-history.test.mjs` and
`node test/history-clock-browser.mjs`; set `HISTORY_BROWSER=webkit` for WebKit.
The browser test uses a disposable, explicitly synthetic archive, appends an
issued update, observes automatic refresh for the same target, advances the clock
and checks that an empty time anchor never becomes a prediction price.
