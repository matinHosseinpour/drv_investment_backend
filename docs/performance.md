# Chart request performance

Release 1.5.7 separates the hourly archive scan from the two-second quote clock.
Startup still warms the archives; the archive scheduler checks once a minute and
retains provider cooldowns and the existing hourly retrieval policy. Quotes keep
their two-second schedule. No observation or forecast is downsampled or removed.

The gold default chart projection has a process-local LRU of at most two entries
and 16 MiB of serialized retained values. Its identity includes the snapshot,
default path and input/output inode, size, modification and change times. Atomic
file replacement invalidates it. The cache stores derived market data only;
authentication, permission checks and response filtering still run per request.
Personal jobs use their existing ownership checks and are not put in this cache.
USD defaults reuse the result only for the same immutable snapshot and Tehran day.
Cold processes and new source snapshots still perform the required calculation.

The main chart requests price history, metadata and its default forecast in
parallel. Genuine prices can paint while a forecast is pending; a status label
identifies that state. Stable empty data and live-quote references avoid rebuilding
the entire native series for unrelated React renders. Native layouts, drawings,
independent visibility, gaps, full archive precision and daily fitting are retained.

Before changes, Pole had one logical CPU, approximately 1.92 GiB RAM and about
1 GiB swap in use. Two sequential authenticated HTTPS samples on 2026-12-05:
gold default 3757/5637 ms (4,802,842 uncompressed bytes); USD default 4129/710 ms;
price history 116/110 ms. These are small diagnostic samples, not a capacity test.
Nginx already enabled JSON gzip. An ephemeral account was removed in `finally`;
only route names, durations and byte counts were recorded.

The browser regression holds the forecast response and verifies that more than
6000 genuine historical prices render in TradingView before releasing it, then
verifies that the forecast appears. It runs in Chromium and WebKit. Cache tests
cover source replacement, byte limits, snapshot changes and per-account filtering.

The fixed-origin integration test allows up to two minutes for its real worker
on a single-core release host. Its previous 30-second polling budget expired
with the worker still running on Pole. It still requires a completed result and
checks the same origin, ownership, export and no-future-reference contracts.

Reference: [Node.js event-loop guidance](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop).
