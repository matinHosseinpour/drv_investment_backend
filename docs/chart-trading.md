# Paper trading on the native chart

On gold and USD/IRR charts, open the paper trading section below the plot and
select New Order. Choose Buy or Sell in the order ticket. The ticket opens
beside the same chart on desktop, with matching height. On narrow screens it
opens within that chart's bounds. The chart stays mounted while account data,
orders and the ticket change. The former simulator route redirects to the
corresponding chart.

The existing server-owned paper wallets, FIFO inventory, decimal strings, quote
confirmation, request IDs, reservation accounting, order revisions, OCO exits and
asset-specific grants are unchanged. Gold settles in USD and dollar trades in
whole IRR. There is no leverage, real brokerage connection or implicit currency
conversion. The bid and ask shown in the ticket apply the account's configured
simulation spread to the published source quote.
Market execution still requires the server's fresh, unexpired confirmation.

Orders, positions and draft levels use native unsaved horizontal drawings.
Dragging an order opens an edit draft; only the existing revision-checked server
request can change it. Removing an order drawing opens cancellation confirmation.
Owned drawings are removed on disposal without changing user drawings. Native
context-menu entries pass only a reference price into the ticket, never a fill.
Draft levels never enter saved chart layouts. Account balances, holdings, order
history, forecast assessments, virtual funding and cost settings remain in the
collapsible account section below each chart.

The pinned runtime is Advanced Charts 33.1.0, not Trading Platform. TradingView's
ready-made order ticket and `createOrderLine` are Trading Platform features from
v29 onward. This integration uses the documented Advanced Charts drawing and
context-menu APIs, and an application-owned order ticket. DOM remains disabled
because the current source provides no genuine order-book depth. No synthetic
ladder, volume, margin or leverage is displayed.

References:

- https://www.tradingview.com/charting-library-docs/latest/api/interfaces/Charting_Library.IChartWidgetApi/#createorderline
- https://www.tradingview.com/charting-library-docs/latest/ui_elements/drawings/drawings-api/
- https://www.tradingview.com/charting-library-docs/latest/api/interfaces/Charting_Library.IChartingLibraryWidget/#oncontextmenu

Validation uses isolated accounts and explicitly tagged synthetic executable
ticks solely for order execution tests. Release screenshots use the real public
archives in an isolated database, without production accounts or invented quotes.
