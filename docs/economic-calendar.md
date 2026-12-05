# Gold and dollar economic calendar

The shared calendar records scheduled market catalysts. It is an information layer, not a directional forecast or an additional model feature. Importance is an editorial priority, not a measured percentage effect on gold or USD.

## Sources and coverage

| Publisher | Published schedule | Coverage |
| --- | --- | --- |
| BLS | https://www.bls.gov/schedule/news_release/bls.ics | Employment Situation (NFP, unemployment, average earnings), CPI/core CPI, PPI, JOLTS, labor costs, productivity, import/export prices |
| BEA | https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics | GDP estimates, PCE/personal income and outlays, trade |
| Federal Reserve | https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm | Final date of each published FOMC meeting; SEP flag where published |
| Federal Reserve | https://www.federalreserve.gov/json/calendar.json | FOMC minutes, press conferences, speeches/testimony, Beige Book, industrial production, credit/liquidity |
| Census | https://www.census.gov/economic-indicators/calendar-listview.html | Retail, durable/factory orders, housing, construction and trade; current-year archive is collected separately |
| Bank of England | https://www.bankofengland.co.uk/monetary-policy/upcoming-mpc-dates | Confirmed MPC decision dates |
| ECB | https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html | Final day of monetary policy meetings; day-one and non-monetary meetings are excluded |
| Forex Factory / Fair Economy | https://nfs.faireconomy.media/ff_calendar_thisweek.json | Attributed secondary weekly schedule: claims, ADP, PMI/ISM, sentiment, oil/OPEC, auctions, other central banks, China and selected currencies |

Every event retains its publisher, original title, source URL, actual retrieval time and precision. Secondary events are labeled. Official combined releases take precedence over secondary subcomponents (for example NFP, unemployment and wages at the same release). Distinct PMI releases and speeches are preserved. When another source supplies a missing time, `timingSource` identifies it separately. The source's reported schedule is not replaced with the usual weekday or an estimated hour.

The official starter archive in `seed/economic-calendar.json` contains 1,943 normalized public records with per-source retrieval timestamps and raw-response SHA256 provenance. It is loaded only into an empty calendar, without assigning a new retrieval timestamp or claiming a successful live poll. The status remains archived until this backend actually fetches the source. It contains only official publisher records; the secondary weekly feed is collected at runtime. Sources publish different historical/future ranges; there is no invented complete calendar back to 2000.

## Time handling

Dates are shown in the Persian calendar; exact instants are shown in Asia/Tehran. Internally, dates remain ISO and timed events use UTC instants with precision/source-zone metadata. Manual times explicitly use Tehran; an empty time remains date-only.

`node-ical` 0.26.1 parses official ICS, and Cheerio 1.2.0 parses the specific publisher HTML tables. These pinned versions support the existing Node >=20.19 runtime. BLS uses the legacy `US-Eastern` label: it is canonicalized to `America/New_York` before parsing, avoiding accidental interpretation in the server's own zone. US daylight-saving transitions are tested (08:30 Eastern becomes 13:30 UTC in winter, 12:30 UTC in summer). Invalid/nonexistent local times are rejected. UTF-8 BOM from the live Fed JSON is normalized before parsing. No external URL is supplied to the calendar parser for automatic fetching.

FOMC/ECB/BoE meeting dates without published times remain date-only. Future FOMC dates have a tentative label where confirmation is not available. OPEC meetings, holidays and elections in the secondary feed are conservatively date-only. A date-only marker refers to the published day, not a claimed release instant. Unknown hours are never filled with the conventional hour.

## Collection and monitoring

The Nest scheduler checks a persistent one-hour deadline every minute, including at startup. A database lease prevents simultaneous collectors across instances. Two workers fetch the fixed approved HTTPS URLs, with TLS verification, a 20-second timeout, redirect refusal and a 3 MB body limit. Transient failures get one bounded retry; HTTP 4xx responses are not immediately retried. Failed attempts, recoveries and counts enter the existing sanitized ingestion monitor; responses, private paths and stacks are not logged or returned.

Successful source import is atomic and idempotent. Failures preserve prior events. Future entries disappearing from a successfully fetched covered interval become `unlisted`, not falsely confirmed cancelled. The old archive remains available and stale/failed status stays visible. Unexpected recurrence rules are reported rather than silently projected into future events. `ECONOMIC_CALENDAR=false` disables automatic polling; manual sync requires write access. The UI refreshes every minute while visible and deduplicates shared chart requests.

The calendar's coverage panel reports last successful attempt, per-source schedule end, failures and limitations. Monitoring includes scoped calendar checks and scheduler status. An HTTP success does not prove that the publisher has issued its next year's schedule. Iranian automatic collection reads the public ICE announcements and news APIs, the CBI dated report index and the attributed IBENA RSS feed. Coverage is limited to published notices, not an exhaustive future calendar. Wars, surprise sanctions and unscheduled central-bank actions cannot be exhaustively predicted by a calendar.

## Access, shared edits and recovery

- `calendar.read`: calendar page and markers. Existing custom roles are not silently expanded.
- `calendar.write`: shared add/edit/delete/restore/reset and manual sync; depends on `calendar.read`.
- Root administrator receives the new standard admin capabilities through the existing policy. Other members need an explicit role/grant. A chart permission alone does not grant calendar writes or expose hidden events.

All calendar edits are shared with calendar readers. Original publisher payloads are preserved separately from administrator overrides. Deletion is a persistent soft deletion; repeated source imports do not resurrect that canonical event or a lower-priority duplicate. Deleted items can be listed/restored by writers. Reset removes the override and restores the current publisher version. Manual entries and publisher corrections use optimistic versions; stale edits return 409. Each mutation is audited. Readers cannot list deleted records or mutate data through direct API calls.

Endpoints under `/api/calendar`: `GET /events?from=&to=`, `POST /events`, `PATCH /events/:id`, `DELETE /events/:id` (JSON version required), `POST /events/:id/restore`, `POST /events/:id/reset`, `POST /sync`. There is a 5,000-event response cap and an explicit truncation flag; the calendar page requests its visible month. Chart marker requests cover stored history, then filter locally to each chart's existing date domain.

## Chart behavior

All shared charts use the same pane primitive, including forecast horizons, price history, factor detail, revision and backtest views. Today keeps its gold marker. Event categories use purple, magenta, cyan/indigo and slate colors, separately from gold, target blue and prediction red. No event name is drawn below the plot.

Nearby markers are grouped with at least 24 pixels between the real event anchors and a small count. Grouping is measured from the first event, avoiding a chain merging an entire dense year into one marker. Zooming separates them. Tapping the line/dot selects its events in the persistent strip **above** the plot; expanding that strip shows date, actual time/unknown hour, description and source. Price readout uses only exact-date observations, so a calendar date with no quote does not create a price. The toolbar's calendar control filters importance and region (Iran, global, or both), hides/shows markers and lists events. Past events are hidden by default, including in older saved layouts. The existing chart calendar popover has a separate `showPast` checkbox; when off, both native/shared markers and the popover list include only dates on or after today in Asia/Tehran. Today remains visible regardless of an event's hour. This filter changes presentation only: the calendar page, stored archive and collection remain complete. The day cutoff refreshes through the existing visible-calendar refresh and chart clock. Region, importance, past-event visibility and enabled state belong to each chart's existing personal workspace; native autosave and shared-chart layouts retain them independently through reload and responsive remounts. Older layouts default to both regions. The calendar page provides the same region selector. High importance is the default. The separate calendar contains all collected priorities.

Markers interpolate coordinates between existing trading observations, without adding fake candles, whitespace dates, forecast points or indicator inputs. Intraday markers use exact release instants when available; date-only entries are day annotations. Markers outside the chart domain are not extrapolated. Calendar changes never start a regression fit or modify frozen backtest inputs, historical training fences, coefficients or forecast history.

Validation includes parser timezone/BOM tests, official/secondary deduplication, source import idempotence, persistent overrides and deletions, concurrent edit protection, malformed-response preservation, permission enforcement, pixel clustering and out-of-range coordinates. Browser QA exercises shared CRUD, Jalali dates, mobile dark/light layouts, chart controls and absence of additional model jobs in Chromium and WebKit.

## Iranian publisher contracts

- ICE announcements: https://api.ice.ir/api/v1/announcements/
- ICE news: https://api.ice.ir/api/v1/news/
- CBI public dated index: https://www.cbi.ir/
- Attributed secondary notices: https://www.ibena.ir/rss

Only fixed approved HTTPS URLs are fetched. Pagination URLs and attachments from
the provider are not followed. Each current rolling page is retained across polls;
disappearing from a news page does not mean an event was cancelled. A successful
feed with no qualifying stories is a valid zero count. Block pages or malformed
payloads fail visibly and retain the prior archive. New provider checks run on
startup even if the previous calendar deadline has not expired.

Persian and Arabic digits and explicitly published Jalali dates are normalized.
Auction dates are separated from cited regulation dates and deposit/delivery
deadlines. Explicit hours are converted in Asia/Tehran; missing hours remain null.
If a notice gives no usable execution date, it is labeled a publication event
(`dateBasis=publication`, `status=released`), using only its published date/time.
A date-only CBI entry does not acquire an invented publication timestamp. Opinions,
foreign stories and untrusted outbound source links are excluded. Event IDs stay
stable when a publisher corrects a date, preserving administrator overrides.

The separately versioned Iran starter archive contains 28 public source records
(26 after duplicate resolution), with actual retrieval timestamps and raw-response
SHA256 provenance. It is inserted idempotently on upgrades as well as new installs;
its presence alone is marked archived, never as a successful live poll. The
source pages expose different date ranges and cannot predict unscheduled sanctions,
interventions or other surprise announcements.
