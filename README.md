# 1GR-FE Explorer

An interactive 3D explorer of the 4.0 litre 1GR-FE V6, as fitted to the 2010-onwards FJ Cruiser (Dual VVT-i), based on the 2017 Japanese model. Rotate it, take it apart and see how each part works, all in your browser.

## [Open the explorer](https://quadmonkey.github.io/1gr-fe-explorer/)

Runs in your browser, with nothing to install. The engine is a 34 MB download.

[![The complete engine](docs/images/engine.jpg)](https://quadmonkey.github.io/1gr-fe-explorer/)

## What it does

- **72 separate parts**, from the engine cover down to the pistons, valves and individual chain links.
- **Click any part** to read what it does, how it works, where it sits and what it connects to.
- **Exploded view** with a slider, separating each cylinder bank along its own axis.
- **Internals view** that hides the outer parts and shows only what is inside.
- **Run the engine**: crank, pistons, valves, chains and belt all move in time, from slow motion up to idle, with sound. The volume slider goes down to silent.
- **Service notes** on many parts, such as fluid capacities and what to check.
- Free rotation in every direction, preset views, name labels and a searchable parts list.
- Isolate, hide or see through any part.
- **Quality button**: High is the sharpest; Fast is smoother on slower computers and phones.

| Internals | Exploded | Part information |
|---|---|---|
| ![Internals view](docs/images/internals.jpg) | ![Exploded view](docs/images/exploded.jpg) | ![Part information panel](docs/images/info.jpg) |

## Run it on your own computer

You need [Python 3](https://www.python.org/downloads/) and a current version of Chrome, Edge or Brave. Nothing else to install, and it works offline.

1. Click **Code**, then **Download ZIP**, and unzip it.
2. **Windows:** double-click `start.bat`. **Mac or Linux:** run `python3 serve.py --open` in the folder (not tested).
3. Your browser opens at `http://localhost:8123`.

Opening `index.html` directly will not work, because browsers block 3D files loaded that way.

## How accurate is it?

Part layout and visible shapes follow photographs of real 2010+ engines. Specifications come mainly from Toyota technical documents. Most casting dimensions are not published, so **shapes and sizes are estimates**, and small casting details are simplified. Each part's panel says what is verified and what is estimated.

Secondary air injection is modelled because it appears on photographed FJ Cruiser engines and in the Japanese parts catalogue. Its air pump is not modelled.

**Do not use this for measurements, repairs or ordering parts.** Use the official workshop manual.

## How it is made

The engine was modelled with Python scripts in [Blender](https://www.blender.org/) and is shown with [Three.js](https://threejs.org/). It was built with AI tools: Claude and Kimi.

## Sound

The start and idle are a real recording of a different car, a 2004 Saturn Vue, slowed to match a V6. It is [Car Engine Start](https://freesound.org/s/405322/) by tbsounddesigns, released as CC0 (public domain). The slow-motion thumps are made by the app.

## Licence

Released under the [MIT licence](LICENSE). Three.js and its bundled add-ons in `lib/three/` belong to their authors and keep their own licences.

This is an unofficial project. It is not affiliated with, endorsed by or sponsored by Toyota. Toyota and FJ Cruiser are trademarks of Toyota Motor Corporation, used here only to identify the engine.
