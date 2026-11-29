# Headset Integration Status

Target runtime: Meta Quest 3 with Meta Quest Browser and the existing
`xr-spike` IWSDK 1.1.0 / WebXR AR stack. The spike already contains gesture
entry, passthrough, reference-space handling, a guided floor survey, persistent
anchors, a room navigation grid, and a local route overlay. Those pieces are
not yet wired to the shared assistant/navigation core.

## Ready in this repository

- DOM-free `AssistantService`, `NavigationService`, route planner, destination
  resolver, and voice-input adapter in `shared/src/core/`.
- Structured `START_NAVIGATION` / `STOP_NAVIGATION` actions with stable
  destination IDs, EN/SK aliases, ambiguity handling, and old-route
  preservation on failure.
- Backend EN/SK speech-to-text endpoint and mock/live assistant paths.
- Web page that exercises the same core as a future XR UI.
- Automated tests for route change, stale responses, missing position,
  unreachable routes, unknown targets, and text/voice parity.

## Still required on the headset

1. **XR UI.** No immersive assistant panel, route card, subtitle layer, or
   turn-by-turn hint exists. The web DOM UI is not reusable inside WebXR.
2. **Microphone permission and lifecycle.** The spike has a microphone smoke
   test, but Quest Browser permission behavior, interruption, and re-entry are
   still device-unverified (validation item D11 in
   [quest3-runtime-validation.md](quest3-runtime-validation.md)).
3. **Position integration.** Connect the spike's pose session, anchor
   localizer, or calibrated transform to `NavigationService.setPosition`.
   The web page currently supplies a labelled synthetic calibrated-position
   fixture, not real tracking.
4. **Coordinate and map integration.** `NavigationService` routes over the
   synthetic `NavigationMap` graph. The spike's `planRoomRoute` works on a
   scanned floor grid instead. A real integration must define the transform
   between the scanned room frame and the airport map frame, and feed reviewed
   waypoints or a reviewed graph into the core.
5. **Navigation hints and rendering.** The spike can draw a local room route,
   but it does not consume assistant actions, show the active destination or
   route status from the shared core, or provide arrival/turn hints. That bridge
   is issue #8/#12 work.
6. **Secure context and deployment.** Quest access needs HTTPS, a reachable
   host, and browser certificate handling. Local HTTPS was user-reported only;
   deployment remains pending.

Completing only the XR UI would not make headset navigation work. Device
microphone permission, pose/calibration integration, coordinate alignment, and
navigation-hint rendering are separate required integrations. The current route
planner and demo map must not be described as a physically verified terminal
route.
