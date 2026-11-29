# STLTH Fleet

Explore how an autonomous drone fleet could recover from a dropout in a scripted 3D simulation of reserve handover.

## What STLTH explores

Autonomous fleets need a way to keep working when one drone becomes unavailable. STLTH was designed to explore whether a reserve could take over the vacant slot while the rest of the fleet continues its routes.

The browser demo makes that sequence visible with 24 simulated drones, including four reserves. Follow the outgoing drone, watch the reserve launch, and see the active count return to 20 as it fills the slot. The demo replays a scripted sequence.

## Try the demo

Open [STLTH on Sites](https://stlth.bedelau-2025.chatgpt.site/) and select **Run demo**. Follow the handover from the vacant slot through reserve launch to slot fill, or use the roster and camera controls to explore Forest, Ridge, and Valley.

## Run locally

```sh
npm ci
npm run dev
```

Run `npm run build` to type-check and build the static site in `dist/`. The renderer uses Three.js and requires WebGL2.
