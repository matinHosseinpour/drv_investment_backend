# Chart exports on Safari and iOS

All chart surfaces prepare a real named File for PNG, JSON or UTF-8 CSV. The
format selection does not navigate away or click a detached data-URL anchor.
Gold job files still come from the authenticated, permission-checked download
endpoint; custom chart files contain only the data already authorized for that
screen. Raw ISO dates, units and null gaps are preserved.

The ready state offers native file sharing only when `navigator.canShare` accepts
that File. A separate tap invokes `navigator.share` synchronously, with no fetch,
encoding or popup before it. This avoids Safari's transient activation expiring
while preparing a large file. See [WebKit's activation guidance](https://webkit.org/blog/13862/the-user-activation-api/).
On an iPhone, choose Save to Files in the system share sheet; PNG can also be
saved as an image. Sharing completion reports handoff, not proof of disk storage.
Cancellation leaves the file ready. Rejection shows a retry/download option.

The ordinary download is a visible, attached link to the same File. Its blob URL
remains live while the menu is open and for five minutes after it closes, instead
of being revoked after two seconds. PNG has an in-page preview. Unsupported file
sharing falls back to this download link without changing the extension or MIME.
Export/settings popovers live inside their containing modal or fullscreen host,
so native dialog inertness does not place the controls behind the chart.

Run `npm test` in front and `node test/chart-export-browser.mjs` in backend.
Use `EXPORT_BROWSER=chromium` for Chromium and `EXPORT_REUSE_BUILD=true` to reuse
the unchanged release preview build. Tests use disposable authenticated data,
read actual browser download bytes, verify nested dialogs and 320/390px layout,
and simulate the native share API for activation, cancellation and rejection.
Playwright WebKit is not a physical iPhone: its tests do not automate the iOS
Files app, the Photos app or the operating system share sheet.
