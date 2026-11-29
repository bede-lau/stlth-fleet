<p align="center">
  <img src="public/favicon.svg" width="72" alt="STLTH Fleet mark">
</p>

<h1 align="center">STLTH Fleet</h1>

<p align="center">
  <strong>See how a virtual drone fleet responds when one aircraft drops out.</strong><br>
  <sub>An interactive 3D browser simulation of fleet recovery across three landscapes.</sub>
</p>

<p align="center">
  <a href="https://stlth.bedelau-2025.chatgpt.site/"><strong>Open the live demo ↗</strong></a>
</p>

<p align="center">
  <img alt="React" src="https://img.shields.io/badge/React-UI-0b0f0e?style=flat-square&amp;logo=react">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-app-0b0f0e?style=flat-square&amp;logo=typescript">
  <img alt="Three.js" src="https://img.shields.io/badge/Three.js-3D-0b0f0e?style=flat-square&amp;logo=threedotjs">
  <img alt="Vite" src="https://img.shields.io/badge/Vite-build-0b0f0e?style=flat-square&amp;logo=vite">
</p>

---

## ▍The idea

Fleet status can be hard to follow on a flat dashboard. STLTH puts the aircraft, terrain, and roster in the same view so you can see what changes when a drone leaves the formation.

## ▍The demo

Choose Forest, Ridge, or Valley, then select **Run demo**. Use the camera to explore the scene and the roster to follow the fleet as it recovers. All aircraft and terrain are simulated.

## ▍Run it

```sh
npm ci
npm run dev
```

Use a browser with WebGL2. Run `npm run build` to type-check the app and write the static site to `dist/`.
