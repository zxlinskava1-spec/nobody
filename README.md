# Nobody Viewport — Step 4

A small Vite + TypeScript + Three.js (WebGL2) viewport, wrapped in Capacitor Android.

- Dark studio background with a floor grid.
- Touch orbit controls: 1 finger rotates, 2 fingers pinch and pan. Panning clamps the orbit target to 0.1–1.4 m height, so the head or the feet cannot leave the view. The 60 m floor grid follows the pan target and fog fades its far edge, so the floor has no hard cutoff on angled pans.
- `Reset View` recenters the model, fits it in view, and returns to the 3/4 front view. A double tap on the view does the same.
- Model loader: checks `./assets/models/human_base_female.glb` first. If it is missing or fails to load, it uses `VITE_MODEL_URL` as a fallback.
- The loaded model is scaled to 1.7 m, its feet sit at `y = 0` on the floor grid, and the camera auto-frames it for the current screen shape.
- 5 turnaround camera buttons: `FRONT 0°`, `3/4 FRONT 45°`, `PROFILE 90°`, `3/4 BACK 135°`, `REAR 180°`. They keep the current zoom and height. The active button is highlighted when the camera lines up with a preset.
- Model cleanup for `Dva.Nyl.Packed.glb`: `COLOR_0` vertex colors are ignored by default (the data is mostly black and heat-map colors), rig helper shapes flagged by `KHR_node_visibility` (`BoneShape`, `CollarShape`, `PoleIKShape`) are hidden, and other hidden outfit parts stay hidden. Grounding and camera framing use the visible character meshes only.
- Studio lighting: PMREM room environment for image-based light, plus hemisphere, key, rim, and fill lights. Untextured parts stay visible instead of crushing to black.
- Look & feel bar above the camera presets:
  - Shading presets: `Neutral Clay` (default), `Warm Sculpt` (warm sculpt / skin tint), and `Matte Studio` (higher roughness, lower metalness and environment light so untextured parts do not blow out). The `Gold` material keeps its own colour and stays fully metallic in every preset.
  - `Background` toggles between the dark studio grid and a soft neutral slate background.
  - `Hide UI` hides all panels and bars for clean screenshots. Tap (or click) the view to show the UI again.
- Rig & Morphs drawer (opened from the `Rig & Morphs` button in the look bar, closed with `Collapse` or the same button):
  - Rig action playback for the `Dva Rig Action` clip: Play/Pause, Loop ON/OFF, a time scrubber, and speed (0.25× to 2×). The clip starts paused in the rest pose. Frames are drawn only while the clip plays or when the scrubber moves. The clip plays exactly as stored in the GLB. In this model the stored clip does not match the rest pose: it sets the hip translation to zero and drops the hip rest rotation, so the body turns upside down when it plays. The viewer does not change the clip data.
  - Morph sliders for the 194 deduplicated morph targets (one slider per name; a name shared by several meshes moves all of them), a search box to filter the list, and `Reset Morphs` to set all values to 0.
- Startup diagnostic panel: renderer label (`WebGLRenderer`), active context, WebGL2/WebGPU availability, GPU string, ANGLE backend, lighting, active shading and background, model state and source, and detected mesh count, triangle count, morph target names, bone names, vertex color state, helper meshes, hidden variant parts, and the largest meshes by bounding box. Two buttons toggle "Ignore vertex colors" and "Show helper meshes" for comparison.
- Renders on demand only: no frames are drawn while the camera is at rest.

## Model URL fallback

The fallback URL is read at build time from the Vite env variable `VITE_MODEL_URL`.

- Local: create a file named `.env` in the project root with `VITE_MODEL_URL=<url>`, or export the variable before `npm run build`.
- CI (GitHub Actions): the workflow uses the `Dva.Nyl.Packed.glb` asset of the `latest-debug` release as the default model. GitHub Release URLs send no CORS headers, so the workflow downloads the file into `public/assets/models/human_base_female.glb` before the build and the APK bundles it as the local model. To use another URL, add a repository variable or secret named `VITE_MODEL_URL` in GitHub → Settings → Secrets and variables → Actions.
- The URL must be reachable from the app WebView and allow cross-origin reads (CORS).
  The diagnostic panel shows the exact reason when the fallback check or load fails.

The local bundled file still wins when it exists at `public/assets/models/human_base_female.glb`.

## Run and build

```sh
npm install
npm run dev          # http://localhost:5173
npm run typecheck
npm run build        # writes dist/
```

## Android APK

Requirements on your machine: JDK 21 and Android SDK (set `ANDROID_HOME`), or open `android/` in Android Studio.

```sh
npx cap sync android
cd android && ./gradlew assembleDebug     # Windows: gradlew.bat assembleDebug
```

Or in one step:

```sh
npm run apk
```

The test APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`.
Install it with `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`.
