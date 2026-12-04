# Personal chart board

The Charts destination now starts with an empty arrangement for every account.
There are no automatic gold/dollar dashboards, asset tabs or quote-card grids.
The user explicitly adds sections and charts using the plus button. Each section
has one or two desktop columns; mobile always stacks them. Switching to one
column retains both existing chart instances rather than deleting one. Users can
swap two cards, move sections, replace a card's market or remove owned sections.
The configuration is saved server-side and follows the account across devices.

## Data and access

`GET /api/chart-board` and `PUT /api/chart-board` are authenticated, same-origin
operations on the current identity only. They never accept an owner ID, a price,
a forecast, a grant, HTML or script. Available instruments are the existing
resource catalogue filtered by chart.read. Gold and USD/IRR cards reuse the model
workbench. Forecast read, factor read/edit, model execution, drawing persistence
and exports remain separate server-enforced permissions. A price-only viewer can
arrange their own charts; this is personal presentation, not a financial-data or
administrative write permission. Copper and rebar use the existing observed
Iranian market histories, with their published unit and actual data gaps. They do
not inherit gold forecasts. Missing source data stays explicitly unavailable.

A board stores sections `{id, columns, charts}`. Cards contain only `{id, resource,
preferences}`. Preferences hold selected feature/plot identifiers, never source
observations or model coefficients. Formula preference writes require the
resource's factors.write; plot preference writes require factors.read. Model
jobs still validate the selected feature set against the actual source dataset.
Removing access redacts a stored card to an ID plus an unavailable marker. It
does not delete the arrangement, disclose the former market or start data fetches.
An owner can remove or replace that unavailable card. Restored access restores
the owned descriptor. Feature preferences are redacted without factor reading.

## Persistence and concurrency

The `chart_boards` row is owned by the authenticated user. `chart_board_actions`
keeps the most recent 500 idempotency receipts. PUT accepts `{requestId,
expectedRevision, operation}`. Changes use an immediate SQLite transaction and
optimistic revision check. A repeated identical receipt returns the current
permitted board; another body with the same receipt conflicts. An old body cannot
repeat after receipt pruning because its expected revision is stale. No data or
permissions are implicitly copied between users. Foreign keys remove personal
configuration when the account is removed.

Operations are addSection, addChart, replaceChart, removeChart, setColumns,
moveSection, swapCharts, removeSection and preferences. There are at most 16
sections and two cards per section. The UI serializes local changes, re-fetches
on revision conflict and retains an uncertain request for an identical retry.
Background reads cannot roll the revision backwards. Authentication/access and
permitted descriptors are refreshed as well. A new card mounts only after its
operation is accepted by the server.

Each chart has a stable board-card namespace for native layouts/drawings and
synchronization. Two gold cards can have different drawings and indicators;
resizing, changing columns or reloading does not merge them. The workbench's
internal multi-view control is disabled on board cards because sections own the
page layout. Below-the-fold cards mount when they approach the viewport. Model
factor overlays do not refit; Apply still performs a genuine server fit for a
custom combination. Model filters, calibrated bands, Jalali dates, shared touch
readout, protected exports and icon-only television controls are retained.

## Navigation

The root and `/charts/:resource` chart destinations use the personal board. An
asset URL can preselect that market in the explicit add dialog; it does not
silently add a saved chart. Existing non-chart destinations (simulator, chat,
backtest, users, sources, account, calendar and changelog) keep their current
services and permissions. Returning to Charts opens the personal arrangement.
New roots do not bootstrap legacy gold prices or model jobs for an empty board.

## Verification

`test/chart-boards.test.mjs` verifies user isolation, empty defaults, persistence,
resource grants, preference grants, unavailable-card redaction, ID stability,
limits, revisions and idempotent retries. `test/personal-board-browser.mjs` runs
isolated mobile/desktop Chromium and WebKit workflows. Its metal price fixture
is explicitly synthetic integration data in a disposable database; it never
enters real collections or software-release screenshots. Release captures use
published repository archives or an honest source-unavailable display.
