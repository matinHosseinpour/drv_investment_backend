# Chart-driven paper orders

The simulator is a server-owned, long/cash ledger. Gold ounce/gram/mithqal trades
settle in USD cents. Buying USD settles in whole Iranian rials. These wallets,
reservations, FIFO lots, fees and profit never cross or sum currencies. The market
cache's explicitly documented IRT dollar quote is converted to IRR exactly once.

## Interaction

Create a wallet with chosen virtual capital and assumed per-side commission and
spread. The desk reuses the actual chart workbench in a single main chart per asset,
including error ribbons, indicator panes, drawings, factor controls and protected
exports. Only users granted each feature can use it. Changing plotted factors
does not launch fitting; applying a changed formula refits through the existing
server jobs. Order ideas use the separately identified, globally issued forecast.

On any price/forecast chart, select Buy or Sell then tap/click a price. This picks
a price level, never a historical execution date. A sheet allows Market, Limit,
Stop or Stop Limit, quantity/unit, expiry, an earlier parent order and up to four
partial TP/SL exit pairs. Chart prices are the reference quote per fine troy ounce
or IRR per USD. Costs/fineness are applied separately. A market order requires a
server-minted preview and explicit confirmation. Dragging a pending level opens a
draft; it does not change the live order until confirmation. Numeric editing and
cancellation remain available in the order list on mobile and desktop.

Limit fills at a qualifying observed reference price or better. Stop latches
when crossed and fills at the actual observed quote, including gaps. Stop Limit
latches then waits for its limit. There is no fabricated intrabar path, historical
candle-touch fill, volume, queue, liquidity estimate or partial market fill. A
source outage, imprecise timestamp, stale/future quote, missing resources or
revoked access cannot create a trade. The five-second matcher does not imply a
five-second source feed. It uses the existing independently refreshed collector.

GTC expires after 30 days, Day at Tehran midnight, GTD within 90 days. Forecast-
linked entries expire by the target date as well. Protective exits get at least 30 days
from activation, extended to a linked forecast target when later (bounded to one year). Dependent orders activate after the parent's actual execution
and wait for a new published observation at/after activation. Their resources are
reserved only if available; otherwise they visibly block. Exit siblings reserve
inventory once (maximum per OCO group), and executing/cancelling one cancels the
other. Cancelling an order also cancels its descendants. No short selling or
borrowing is implied. At most 100 live orders per wallet; the list returns up to
300 recent orders with all live orders first. Ledger history remains paginated.

## Server and security

`gold.simulator.automate` and `usd.simulator.automate` are new opt-in permissions
with simulator.trade/read and chart.read dependencies. Existing analyst/custom/
trader roles are not upgraded. The matching worker refreshes enabled-account and
permission state for each account every pass, including after logout/browser
closure. Losing automation cancels pending trees and releases reservations.
Ordinary traders may still cancel their orders and place market orders without
brackets. Ideas separately require simulator.read and forecast.read.

The SQLite worker uses a short cross-process lease and immediate transactions.
Every fill reuses the existing exact integer/decimal FIFO engine, freezes order
cost assumptions, checks the current quote and account state and records a unique
fill event. Manual trades/withdrawals cannot consume other orders' reservations.
Mutation IDs are idempotent and edits/cancels use optimistic revisions. A timed-out
request is retried with the identical body/ID; an already accepted order remains
identifiable after the globally published forecast changes. Forecasts are selected
and frozen by the server, not trusted from a client price or forecast payload.
Read responses redact forecasts for users without forecast access.

Authenticated, same-origin API (`?asset=gold|usd`):

- `GET /api/simulator`: ledger summary, free/reserved cash and pending orders.
- `POST /api/simulator/pending-orders`: side, type, productId, unit, decimal-string
  quantity (or all for an independent sell), limitPrice/stopPrice, timeInForce,
  optional expiresOn/afterOrderId/targetDate/forecastIssueId/name, clientId, and
  exits `{quantityPct, takeProfit?, stopLoss?}`. Percent is integer basis points.
  Market requires the previously confirmed quoteId from `/simulator/quotes`.
- `PATCH /api/simulator/pending-orders/:id`: revision, clientId and changed
  limitPrice/stopPrice/quantity. Protective quantities follow their entry.
- `DELETE /api/simulator/pending-orders/:id`: revision and clientId.
- `POST /api/simulator/order-ideas`: riskBps (25..500), allocationBps (100..10000),
  optional productId/unit. This read-only computation never submits an order.

## Suggested orders

Only fresh executable quotes, closed past observations and already published
forecasts with at least 30 calibration errors are used. Candidate entry levels
are current spot and one/two recent absolute daily-move steps below it. A bounded
search sizes each position by free-cash allocation and a requested stop-risk
budget, including exact assumed entry/exit costs. It ranks up to nine candidates
by descending central-scenario net profit. A limit may never fill; this ranking
is neither probability-weighted expected profit nor the maximum achievable
future profit. Historical q10/q90 scenarios are shown separately. Requested stop
risk is not a guaranteed maximum loss. Bearish sell ideas identify the advantage
versus holding, separately from actual FIFO profit. Selection only opens a draft.

## Verification

`npm run build && npm test` in both repositories. Backend coverage includes
conditional/market fills, quote binding, OCO and partial exits, dependent chains,
whole-IRR settlement, FIFO, cost rounding, reservations, stale feeds, CAS,
idempotency after forecast replacement, revocation and causal recommendation
inputs. `node test/paper-orders-browser.mjs` runs an isolated mobile preview;
`ORDERS_BROWSER=webkit` selects WebKit. Synthetic QA ticks/forecasts are explicitly
test-only and never enter product data or release screenshots. All temporary
services/databases are removed. Mobile release capture uses archived observations
and never manufactures a fresh quote or a successful trade.

Interaction references (implementation is independent open-source workbench UI):
[TradingView Limit](https://www.tradingview.com/support/solutions/43000754941-what-is-a-limit-order/),
[Stop](https://www.tradingview.com/support/solutions/43000754944-mastering-stop-market-orders/),
[partial brackets](https://www.tradingview.com/support/solutions/43000772334-multiple-take-profit-and-stop-loss-levels/).
