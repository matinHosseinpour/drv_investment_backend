# Full TradingView engine integration

The current renderer is TradingView Lightweight Charts 5.3.0 with app-owned
controls and drawing plugins. It is not TradingView Advanced Charts, even when
its controls resemble that product. The control panel is now separate from the
canvas; this separation alone does not install the full engine.

The full product for an application with its own data is **Advanced Charts**.
TradingView advertises a free edition for qualifying public implementations.
The official download is supplied through an approved private GitHub repository;
a normal TradingView website account does not install its runtime in this app.
The connected GitHub account could not read `tradingview/charting_library` during
the 2026-12-04 check, and no TradingView repository invitation was pending.

Official references checked on 2026-12-04:

- Product and demo: https://www.tradingview.com/advanced-charts/
- Access and installation: https://www.tradingview.com/charting-library-docs/latest/quick-start/
- Products and widget limits: https://www.tradingview.com/charting-library-docs/latest/product-comparison/
- Custom data feed: https://www.tradingview.com/charting-library-docs/latest/connecting_data/
- Hosting requirements: https://www.tradingview.com/charting-library-docs/latest/introduction/

The ready-made Advanced Chart widget displays TradingView's data and cannot
receive the application's own series. Replacing the current renderer with that
widget would lose local USD/IRR and Iranian metal data, forecast curves and
authenticated factor overlays. It is not an equivalent migration.

Once the official runtime is available, retain it as an unmodified private build
asset and implement the documented Datafeed API against already authorized app
data. Preserve exact units, observed/forecast identities, null gaps, source
timestamps, supported resolutions, per-user layouts and permission boundaries.
Do not fabricate OHLC to satisfy the API. Preserve published closes as line data
where actual candles are unavailable. Native study controls should remain owned
by Advanced Charts; model/factor/formula controls stay in the app panel above it.

Do not use another provider's hosted runtime or the official demo as a production
asset dependency. Public availability of a site's charts is not a distributable
library package. No third-party full-engine bundle was installed during this
change, and no Advanced Charts migration or full-engine verification is claimed.
