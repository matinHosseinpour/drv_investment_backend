# Fixed support control

The shared report button uses a headset and the visible label «پشتیبانی».
Its complete hit area includes both the round 54 px icon and the label, and
clamping accounts for their full 64 × 80 px footprint. The report editor uses a single screen; authentication, explicit support routing and private capture exclusions remain enforced.

Ordinary document/modal scrolling and Safari toolbar/visual-viewport scrolling
never rewrite its position. The user's preferred viewport anchor is separate
from the rendered position. Only an intentional drag or accessible arrow-key
move saves that preference. Genuine width/orientation/window-size changes may
clamp it into the safe viewport. An open keyboard/composer can temporarily move
the rendered control out of the way; closing it restores the user's anchor.
This exception does not accumulate scroll-induced drift or overwrite storage.

A primary pointer must remain within 10 px for 1000 ms before dragging starts.
The control then wiggles, shows a readiness ring and requests vibration where
supported. Motion before that threshold, scrolling, focus loss, another pointer
or pointer cancellation stops the gesture. A completed drag never triggers a
screenshot. A normal tap still opens the screenshot editor. Reduced motion uses
the existing static readiness outline. The existing manual top-layer host keeps
the control accessible above native dialogs and fullscreen without weakening
native inert/focus protections.

`test/support-button-browser.mjs` verifies stationary scrolling, simulated Safari
viewport changes, early cancellation, the one-second threshold, animation, drag
persistence, native modal layering, touch capture, small viewports and anonymous
visibility in Chromium/WebKit. The keyboard and safe-area browser suites cover
composer avoidance and simulated iPhone insets. No physical-device claim is made.


## Single-screen report editor (1.5.6)

The report dialog contains the full captured viewport, freehand/rectangle marks,
undo/clear and a color selector, followed by one composer for text, voice and Send.
The image alone is sendable. Annotation coordinates use intrinsic canvas pixels;
resizing the display does not change marks. The latest annotated JPEG is created
at Send, cached for an unchanged draft, and reused after a failed message request
so upload IDs and the idempotent client message ID remain stable. Closing or
editing starts a different draft. Voice streams stop after MediaRecorder has flushed its final audio data, or on unmount. Sending stays disabled during finalization. A bounded flush timeout releases failed streams and preserves the report draft.

The backend screenshot-context allowlist includes the personal board and all
registered current workspaces. It previously rejected `personal-charts`, which
caused a valid image upload to fail at message creation. Unknown screen names
remain invalid; this fix does not broaden mailbox or attachment permissions.

`test/workspace-features-browser.mjs` captures actual native chart pixels and
annotates upper/lower image areas in isolated accounts. Chromium and WebKit test actual
MediaRecorder audio from an oscillator stream, with no user microphone access.
Retry QA injects a network error after server commit to check deduplication.
The support float temporarily avoids the report composer while preserving the
user's stored anchor, and its default no longer reserves space for the removed
mobile dock.


### Native chart pixels

A whole-document html2canvas clone can reload a running chart iframe without its
canvas state. `front/src/lib/report-capture.ts` renders each visible same-origin
native frame first, while its original canvases still contain the actual chart,
and substitutes that real frame image in the outer viewport clone. It preserves
native headers, axes, drawings, forecasts and price pixels without changing the
vendor runtime. Failure to render an accessible frame aborts capture for retry.
The browser check counts actual red/green candle and blue forecast pixels before
annotation; colored controls alone cannot pass. Release images are also reviewed
visually so a blank plot cannot be mistaken for a successful screenshot.
