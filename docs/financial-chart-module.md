# Four-market financial chart module

The frontend module is `front/src/modules/financial-chart`; see its README for
composition, upstream versions and explicit data limits. Main personal-board
cards for gold, USD/IRR, silver and copper use this presentation. Other surfaces
retain the shared renderer and their previous chrome. Existing authorized gold
and dollar predictions and factor settings remain in their calling model view.

Market replacement uses the existing owned, revision-controlled chart-board
operation. The selector only lists grants returned in `access.permissions`;
backend checks remain authoritative. No new grants, roles, external widgets,
provider credentials, fabricated candles or forecast algorithms are introduced.
Saved layouts keep their existing resource/card/surface namespaces. Initial
settings apply only to new layouts, not user-saved preferences.

Validation: `node test/financial-module-browser.mjs` runs Chromium and WebKit in
an isolated preview, switches through four instruments, verifies absent OHLC,
right-axis geometry at 320/390/844/1440 pixels, scale and display controls and
cloud persistence of drawings. Synthetic metal candles are explicitly confined
to this QA test and are never capture/release/production data. Mobile release
capture uses only repository archives and honest missing-data states.
