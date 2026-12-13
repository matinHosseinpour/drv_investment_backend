# Gold and USD paper trading

Each user has independent gold/USD and USD/IRR paper portfolios. It has no brokerage integration,
physical delivery, leverage, short positions, real deposits or real withdrawals.
It uses the application's existing TGJU `ons` collector. Purity-adjusted grams
and mithqal are intrinsic USD spot values, **not Iranian shop quotes**. Iranian
premiums, workmanship, VAT and coin premiums are not modelled.

## Prices and units

- One fine troy ounce is exactly 31.1034768 grams. See [LBMA](https://www.lbma.org.uk/publications/the-otc-guide/conversion-table).
- The Iranian sarrafi mithqal used here is 4.6083 gross grams. The unit does not
  change the selected purity. For the conventional Iranian 705 quote select
  the 705 product and mithqal together. See [TGJU](https://www.tgju.org/gold-chart).
- Products: fine gold (1000), bars (999.9 and 995), 18k (750), and 705 gold.
- Fine grams = quantity × gross grams per unit × fineness / 1000.
- Quantity input accepts up to eight decimal places. Internally, weights are
  exact integers in units of 10^-21 fine grams. Cash and cost basis are integer
  USD cents. JSON financial amounts are decimal strings, not binary floats.
- Buy gross cost rounds up to cents; sale gross proceeds round down. Positive
  commission rounds up to cents. A trade must deliver a positive cent amount.
  This prevents sub-cent rounding from creating money.

Commission and the spread **on each side** are explicit user-selected simulation
assumptions (0–500 basis points each), not an observed exchange bid/ask. A buy
adds the spread to spot; a sale subtracts it. Changing assumptions affects future
orders and current indicative liquidation estimates, never historical fills.

The quote collector checks TGJU every two seconds when healthy and backs off
after failures. Observations follow the provider's publication times.
Execution requires a successful feed,
second-precision observation no more than five minutes old, and retrieval no
more than 90 seconds old. A preview expires after 45 seconds. At confirmation the
server checks ownership, wallet revision, feed freshness and unchanged spot
price again. Changed prices require a new preview. There is no closing-price
fallback or invented weekend rate for execution.

## Accounting and persistence

Each fill, source timestamp, assumptions and linked forecast is stored on the
server. SQLite immediate transactions serialize cash and lot updates. Quote
consumption and client request IDs prevent duplicate fills, including retries
after a lost response. Cash and inventory cannot go negative. Other users,
including an administrator using these endpoints, cannot read a user's wallet.

Sales consume oldest lots first (FIFO). Buy commissions enter lot cost basis;
sale commissions reduce proceeds. Partial lot allocations conserve the complete
original cent cost when the final remainder is sold. Sell-all uses the exact
remaining weight, independently of the display unit, avoiding conversion dust.

Mark-to-market equity = cash + fine-gold value at spot. Open P&L excludes an
unexecuted future exit cost; a separate liquidation value includes the current
assumed sale costs. Total profit = equity + withdrawals − deposits. The displayed
simple percentage divides profit by all deposits; it is not time-weighted or
annualized. Deposits are never counted as profit.

Valuation runs every minute and retains a five-minute sample, plus every wallet
revision caused by a trade or cash flow. Current summaries also include the
current live mark. Charts retain all older days as daily closing samples (Tehran
day) and detailed samples for the last seven days. No prices are interpolated
into missing periods. Stale values are labelled; stale marks do not extend the
live equity history. Events are independently paginated, with full provenance
available in trade details.

## Forecast assessment

The default model's existing daily-horizon engine prepares a published issue on
startup, then checks each minute for a new snapshot or Tehran day. It reuses the
same model-service cache as the dashboard; trading does not fit models. Failed
preparation and unavailable prices appear in Monitoring.

Only already-calculated, archived live outputs, issued before the quote, with a
valid training cutoff and a future target can be attached. Older reconstructed
backtests are not substituted for issued forecasts. The issue ID, original
prediction, model, input-origin price and target are frozen in the fill. Another
day's model revision does not rewrite it.

Settlement waits until after the target Tehran date and uses the exact published
gold close in a valid model snapshot. Flagged dates, today's intraday price and
nearest trading-day replacements are excluded. The first accepted close and
snapshot are retained if later source revisions arrive. A holiday with no exact
close remains explicitly unassessable. The detail chart uses the frozen endpoint
for completed assessments and the original archived forecast path and band.

Price APE = 100 × |prediction − actual| / actual. Direction compares both changes
with the **published origin price**, not a later trade's entry. Summary metrics
count each `(issue ID, target date)` once even when many trades reference it.
Direction success is an observed fraction of assessed forecasts, not a future
win probability or causal contribution percentage.

Trade details also compare a frozen hypothetical hold-to-target net result for
buys, or sale advantage versus holding for sells, using the costs agreed at the
trade. These counterfactuals are separate from the wallet's actual realized FIFO
profit, especially when a position is sold before the forecast target.

## Authorization and routes

`gold.simulator.read` requires `gold.chart.read`. `gold.simulator.trade` additionally
requires simulator read and permits writes only to the caller's wallet. Forecast
viewing still requires `gold.forecast.read`; withdrawing it redacts frozen forecast
and assessment fields. The new `simulator-trader` role is opt-in. Existing custom
roles and existing analyst grants are preserved.

- `GET /api/simulator`: personal summary, feed, positions, permitted predictions,
  assessment statistics, price and equity history, and recent events.
- `POST /api/simulator/wallet`: initial virtual cash and assumptions.
- `POST /api/simulator/quotes`: server-priced preview for buy/sell, product,
  quantity/unit or exact sell-all, and optional published forecast target.
- `POST /api/simulator/orders`: confirm quote ID with client idempotency ID.
- `POST /api/simulator/funds`: virtual deposit/withdrawal with idempotency ID.
- `PATCH /api/simulator/settings`: change future assumptions with wallet revision.
- `GET /api/simulator/events[?cursor=...]`: owned account ledger.
- `GET /api/simulator/events/:id`: owned fill, immutable prediction and assessment.

Existing session, Origin, HttpOnly cookie and RBAC protections apply. Unknown
request fields (including submitted price, forecast or owner) fail closed.

## Verification

Run `npm run build && npm test`. The simulator tests cover exact unit conversion,
FIFO, partial and exact final sales, rounding, fees/spread, funds, idempotency,
price changes, stale rates, ownership, authorization, frozen forecasts, redaction
and unavailable closes. Browser flows use isolated labelled fixtures, not real
trades: `GOLD_QA_SIMULATOR_FOCUS=true npm run test:browser`; add
`GOLD_QA_BROWSER=webkit` for the WebKit run. Live provider connectivity is a
separate check and does not demonstrate future forecast accuracy or deployment.

## USD/IRR account

Append `?asset=usd` to every simulator endpoint (or `&asset=usd` after a cursor).
Omitting the selector preserves the existing gold account. Unknown selectors are
rejected. Asset selection is authorized before any account data is read or changed.
`usd.simulator.read` depends on `usd.chart.read`; trade depends on read.
`usd.forecast.read` independently controls issued dollar forecasts and assessments.
The opt-in `usd-simulator-trader` role grants dollar trading and forecasts without
a gold simulator grant. Existing role assignments are unchanged.

The dollar product is `usd`, its quantity unit is `dollar` (up to eight decimals).
Its cash, FIFO cost basis, fees, deposits, withdrawals and P&L are integer IRR.
The market cache converts the primary TGJU quote from rial to toman. The
Alanchand fallback already publishes in toman. The simulator converts that
cache to rial once, recording the cached value, unit, conversion factor and
provider in each preview and each new fill. These separately recorded
observations may come from different providers. The USD/IRR model archive is
already in rial.
Buy cost and commission round up to a whole rial; sale gross rounds down.

For example, buying USD 100 at IRR 3,000,000 costs IRR 300,000,000 before fees.
At IRR 3,300,000 the open profit is IRR 30,000,000. Selling USD 40 realizes
IRR 12,000,000; the remaining USD 60 has IRR 18,000,000 open profit. The gold
account remains unchanged. No USD and IRR totals are combined or converted
implicitly. Each account has its own cash, FIFO lots, history, assumptions,
revision and chart. Legacy gold IDs and their complete ledger survive migration.

The same strict executable-quote requirements apply to dollars. The code
checks the Alanchand fallback at most once per minute when needed. An old
historical quote remains visible but cannot execute.
Dollar assessments freeze an already issued global USD model forecast and use
an exact subsequent USD/IRR close, never a gold close. Their output is in IRR.

## Chart order desk

The main Trade panel now uses the [chart order desk](chart-orders.md), shared
price/forecast charts and server-matched conditional orders. The older immediate
`quotes`/`orders` API remains supported; available cash/inventory now excludes
pending-order reservations. New automated permissions are opt-in. The portfolio,
funding, FIFO ledger and frozen-forecast assessment remain independently available.

## Paper portfolio

The right navigation opens `/paper-portfolio`. Each account uses the balance and positions recorded by its trading ledger. The dashboard adds visible accounts in the same currency using exact minor units. A missing valuation leaves the affected total unknown. The account detail shows the market source and observation time for available marks.

- `GET /api/simulator/portfolio?asset=gold|usd` returns the user’s cash account, available and reserved holdings, cost basis, market and estimated exit values, and valuation status. It requires the asset's simulator read permission. Funding and withdrawal use the existing `/api/simulator/funds` write contract. Account creation uses `/api/simulator/wallet`.
- `GET /api/gold-funds/paper/portfolio` values held units from eligible TSETMC observations for the same instrument. `GET /api/gold-funds/paper/activity?cursor=...` pages trades and credits together. `POST /api/gold-funds/paper/credit` takes `{ "amountRial": "100000000", "clientId": "paper-credit-example" }` and requires fund trading access in a writable panel. The wallet update and new credit record commit in one SQLite transaction. Existing fund wallets retain their original capital, and the ledger adds the credit table on startup. A replay returns the original result, and a conflicting reuse returns `409`.
- `GET /api/leverage/gold/portfolio` and `GET /api/leverage/usd/portfolio` require explicit leverage access. Open position value is estimated cash after exit costs and the isolated margin floor. Realized profit uses the amount actually booked at settlement, including fees. Funding uses each asset's existing `/credit` route in cents or whole rials.

Deposits and withdrawals change net contributed capital. Total profit is marked equity minus net contributed capital. Open spot profit uses market value less FIFO cost and shows estimated liquidation value separately. Fund profit uses weighted-average cost. Stale marks are labelled and kept out of order execution.
