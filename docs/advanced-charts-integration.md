# Native TradingView integration

The four main board charts now render with the actual TradingView Advanced
Charts **33.1.0** runtime, verified through its own `TradingView.version()` and
native UI in an isolated browser. The previous lookalike chart controls are not
used by these four main charts. See
`front/src/modules/financial-chart/README.md` for composition and data contracts.

The local installer/cache retrieves unmodified JS/CSS/font/image assets only
from the fixed official `charting-library.tradingview-widget.com` runtime path.
It accepts only bounded static-asset paths, uses normal HTTPS verification and
never forwards app cookies, authorization headers or chart data. Downloaded
files stay in ignored `front/.vendor/`; the wrapper hash is pinned in the
frontend `native-runtime.json`. This makes the genuine runtime available for
local integration without copying another provider's hosted distribution or
rebuilding TradingView's controls.

The development downloader is restricted to loopback requests in development or
the isolated preview. On deployed hosts it returns 404 unless the owner has
installed the official package under the documented local public path. A normal
Git push does not supply the production package. Deployment remains explicitly
disallowed by the owner's instruction for this work.

All market/forecast data still come from the app's own authorized responses;
TradingView's demo datafeed is not used. Source gaps, real OHLC, price units,
forecast fences, separate formula/plot selection and backend permissions remain
app-owned. Technical indicators, drawing, panning, zooming and study editing are
provided by the actual vendor runtime.

Native drawing and study layouts use a separate user/resource/surface namespace
in the existing workspace API. Legacy layouts are preserved without destructive
conversion. Native saved JSON and templates are opaque bounded payloads; the
existing owner, revision, size and permission checks still apply.

Official references checked on 2026-12-04:

- https://www.tradingview.com/advanced-charts/
- https://www.tradingview.com/charting-library-docs/latest/quick-start/
- https://www.tradingview.com/charting-library-docs/latest/connecting_data/
- https://www.tradingview.com/charting-library-docs/latest/custom_studies/Studies-Extending-The-Time-Scale/


## Production incident: missing static runtime

On 2026-12-05, the deployed application version 1.4.0 returned HTTP 404 for
`/vendor/tradingview/charting_library/charting_library.standalone.js`. The running
frontend container did not contain the installed file. The authenticated page
reported TradingView loading failures for gold, USD, silver and copper. This
blocks chart initialization before chart rendering; service health alone did not
cover this dependency.

The 1.5.0 deployment was cancelled during its backend build at the user's request,
before activation. The running application remained 1.4.0. Automatic deployment
flags remain false in both repositories; manual deployment is also suspended.

Production builds now require the installed approved runtime package before
packaging. Live verification additionally retrieves and checks the full pinned
entrypoint over verified HTTPS. Missing files, HTML fallbacks and different
runtime versions fail verification. These checks do not install the package or
prove datafeed completeness by themselves. Actual chart rendering and plotted
observations still require browser verification after any authorized deployment.
