# Four-market financial chart module

The personal-board gold, USD/IRR, silver and copper charts use the genuine
TradingView Advanced Charts runtime through `front/src/modules/financial-chart`.
The library supplies its native interface and interactions; the app supplies
already authorized prices, forecasts and factors through the Datafeed API.
Other shared chart surfaces retain their existing Lightweight Charts renderer.

Market replacement still uses the owned, revision-controlled chart-board
operation. The external selector lists current grants; server authorization
remains authoritative. Chart components remount when the board market changes,
so source/model state cannot carry over to another instrument.

The app's controls sit in a separate panel above the native chart. Technical
indicators use TradingView's actual catalogue, picker, settings and calculations.
Mobile hides the native drawing and date-range footers. Saved native layouts are
kept apart from legacy layouts, which remain unchanged in storage.

See `advanced-charts-integration.md` for runtime provenance and installation.
The local development runtime is not automatically downloaded on deployed hosts.
No deployment is included in this change.

Validation is `node test/financial-module-browser.mjs`, plus the frontend native
datafeed tests. The browser test uses Chromium and WebKit and synthetic metal
fixtures confined to its isolated database. Release screenshots never use those
fixtures or a production account.
