# Virtual leverage API

The base path is `/api/leverage/{asset}`. Supported assets are `gold` (fine troy
ounces, USD settlement) and `usd` (US dollars, IRR settlement). Money fields
ending in `Minor` are integer strings in USD cents or whole IRR. Each owner and
asset has an independent virtual account.

| Method and suffix | Input | Result |
| --- | --- | --- |
| `GET` | Optional `before` cursor from the previous page | Account or `null`, currency, up to 50 positions and `nextCursor`. |
| `POST /credit` | `{clientId, amountMinor}` | Creates the virtual account if needed and credits it once. Returns the account ID, currency and available balance. |
| `POST /preview` | `{action:"open", direction:"long"\|"short", quantity, leverage}` or `{action:"close", positionId}` | Returns the preview ID, bound terms, source quote, calculation and expiry. Quantity is a decimal string in the asset unit. Leverage is a whole multiplier from 1 to 10. |
| `POST /open` | `{clientId, previewId}` | Opens the previewed position and returns it with the available balance. |
| `POST /close` | `{clientId, previewId}` | Closes the entire previewed position and returns the settlement and available balance. |

Supply a unique client ID for each write (16–80 characters from letters, digits,
hyphens and underscores). Use the same ID and preview to retry after an uncertain
response. A confirmed retry returns the original result, including after
expiry. A new confirmation has 45 seconds. A preview is scoped to the account,
action, terms and active panel context. Requests that change the quote price or
use an expired preview return HTTP 409 with `PRICE_CHANGED` or
`PREVIEW_EXPIRED`. Get a new preview to accept a changed price. An exit credits
positive isolated equity and records any deficit separately.

Both assets use the primary TGJU observation cached on the server
(`ons` and `price_dollar_rl`). The API uses the reference price as the
simulated execution price for the selected side. Observations must have
second-level time precision, with a maximum observation age of five minutes and
retrieval age of 90 seconds. Server policy uses 10 basis points per side for
fees and 500 basis points for maintenance. One basis point is 0.01%.

The session needs the matching `gold.simulator.leverage` or
`usd.simulator.leverage` grant, which depends on the matching simulation trade
permission. Read-only panels can view the account. In writable delegated
panels, ledger events belong to the viewed owner and audits identify the actor.
Forced liquidation is an internal ledger operation.
