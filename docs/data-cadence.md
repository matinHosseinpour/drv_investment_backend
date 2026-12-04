# Source-aware refresh schedule

`engine/data-cadence.cjs` is the authoritative policy. Retrieval intervals are
bounded to 2 seconds–12 hours, including unknown sources, persisted deadlines,
retry backoff and restarts. Publication frequency is independent of checks.

| Data | Retrieval schedule |
| --- | --- |
| Published TGJU gold/FX/silver quotes | One shared request every 2 seconds |
| IME copper/zinc/rebar and Ahanonline | 15 minutes |
| Daily OHLC archives | 1 hour |
| Gold model price history and provisional fallback | 15 minutes |
| H.15 two-/ten-year nominal and real yields | 6 hours; 15 minutes in the publication window |
| Other daily FRED observations, GLD | 6 hours |
| Shanghai daily close | 3 hours |
| COT | 12 hours; 15 minutes Friday 15:30–18:00 America/New_York |
| Monthly FRED, CPI first releases, Iran CPI, Pink Sheet silver, GPR | 12 hours |
| Economic calendar | 6 hours |
| USD model USD/AED/Herat daily histories | 1 hour |

These are application polling choices. They do not promise a tick feed or a
provider latency SLA. The upstream may delay, throttle or stop publishing.
Errors retain the last value and its real timestamp, mark failure/staleness,
and back off (always within 12 hours). TLS and source allowlists are retained.

Primary publication references verified 2026-12-04:

- [Federal Reserve H.15](https://www.federalreserve.gov/releases/h15/): daily
  working-day publication at 16:15 US Eastern, not weekly live Treasury quotes.
- [CFTC COT](https://www.cftc.gov/MarketReports/CommitmentsofTraders/index.htm):
  generally Friday 15:30 US Eastern for Tuesday positions; holidays can differ.
- [BLS Employment schedule](https://www.bls.gov/schedule/news_release/empsit.htm):
  monthly releases; a frequent poll does not create daily employment data.
- [World Bank Pink Sheet](https://www.worldbank.org/en/research/commodity-markets):
  monthly commodity averages, distinct from the TGJU quote stream.

The 15-minute model coordinator downloads only due sources. A private atomic
`source-cadence.json` survives restarts; downloaded normalized inputs are retained
for a retry if model publication fails. Skips are labelled `cached`, never a new
successful download. Unchanged model inputs do not launch another full fit;
daily forecast issuance still runs independently. Frozen-origin evaluation never
uses the fast quote stream. USD CPI is reused between its own scheduled checks.

Browsers share `/api/markets/quotes` across mounted charts every two seconds.
The endpoint filters each symbol with existing chart grants and contains no
history, indicators, model fits or upstream network request. Full histories and
technical warm-up data use slower requests. Identical quotes do not repaint all
charts. Current quotes replace only their own date; no missing candle or volume
is fabricated. Intraday archive sampling remains 30 seconds; it is not every-tick
storage. The monitoring page lists source cadence, actual attempts and next checks.
