# Fixed support control

The shared report button uses a headset and the visible label «پشتیبانی».
Its complete hit area includes both the round 54 px icon and the label, and
clamping accounts for their full 64 × 80 px footprint. The report editor,
authentication, support routing and screenshot exclusions are unchanged.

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
