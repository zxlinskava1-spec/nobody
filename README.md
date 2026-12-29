# Nobody Viewport — Step 5

A small Vite + TypeScript + Three.js (WebGL2) viewport, wrapped in Capacitor Android.

- Dark studio background with a floor grid.
- Touch orbit controls: 1 finger rotates, 2 fingers pinch and pan. Panning clamps the orbit target to 0.1–1.4 m height, so the head or the feet cannot leave the view. The 60 m floor grid follows the pan target and fog fades its far edge, so the floor has no hard cutoff on angled pans.
- `Reset View` recenters the model, fits it in view, and returns to the 3/4 front view. A double tap on the view does the same.
- Model loader: checks `./assets/models/human_base_female.glb` first. If it is missing or fails to load, it uses `VITE_MODEL_URL` as a fallback.
- The loaded model is scaled to 1.7 m, its feet sit at `y = 0` on the floor grid, and the camera auto-frames it for the current screen shape.
- 5 turnaround camera buttons: `FRONT 0°`, `3/4 FRONT 45°`, `PROFILE 90°`, `3/4 BACK 135°`, `REAR 180°`. They keep the current zoom and height. The active button is highlighted when the camera lines up with a preset.
- Compact `Hand Close-up` button at the end of the same bar: zooms in on the left hand (the hand on the right side of the screen in the 3/4 front view) from the outside, fitted for the current screen shape. While the close-up is active, the startup diagnostics panel collapses (to its title bar) so it cannot cover the hand, and it returns to its earlier state when the close-up ends. `Reset View`, a double tap, or any turnaround button leaves the close-up and restores the full-body view. The inspected model has no duplicate hand or glove mesh: the left hand is covered by the body mesh (`mesh_0`, material `D.Va Body`) and the fingernail mesh (`mesh_0_1`, material `D.Va Fingernails`) only. The left hand chain mirrors the right hand: finger, thumb and wrist bones match within 0.1°, and the arm chain within 2.4°.
- Model cleanup for `Dva.Nyl.Packed.glb`: `COLOR_0` vertex colors are ignored by default (the data is mostly black and heat-map colors), rig helper shapes flagged by `KHR_node_visibility` (`BoneShape`, `CollarShape`, `PoleIKShape`) are hidden, and other hidden outfit parts stay hidden. Grounding and camera framing use the visible character meshes only.
- Drawn outfit parts: the wrist bracelets (`DVa_Cruiser_Braclets`) are hidden by default, and the hair set (`DVa_OW2_Hair`, `DVa_OW2_Hair_Tie`, `DVa_OW2_Nape`) is shown by default. Both can be toggled in the `Parts` tab of the drawer. Hidden outfit variants (for example `DVa_Antifragile_Hair`, `DVa_Cruiser_Hair`, `DVa_Cruiser_Shoes`) keep their glTF hidden state. The hair set uses its own fixed neutral matte material (`#514c47`, roughness 0.9, no metalness), so shading presets do not recolour it and the Procedural Skin (Lite) shader is never installed on it. The original hair materials stay untouched for other meshes (for example `DVa_Antifragile_Eyebrows` shares one of them).
- Studio lighting: PMREM room environment for image-based light, plus hemisphere, key, rim, and fill lights. Untextured parts stay visible instead of crushing to black.
- Look & feel bar above the camera presets:
  - Shading presets: `Neutral Clay` (default), `Warm Sculpt` (warm sculpt / skin tint), `Matte Studio` (higher roughness, lower metalness and environment light so untextured parts do not blow out), and `Procedural Skin (Lite)`. The `Gold` material keeps its own colour and stays fully metallic in every preset.
  - `Procedural Skin (Lite)` is a small WebGL2-safe addition to the standard material shader. It adds a skin tone from `Melanin` and `Warmth`, a subtle warm rim / subsurface tint at grazing angles, procedural roughness breakup, and an `Age / wear` slider for rougher, slightly worn skin. Its three sliders sit in a row inside the look bar and show only while this preset is active. The slider row is a wrapping grid (three, two or one column), so it stays clean on narrow and split-screen widths without overlap. Gold materials do not get the skin shader.
  - `Background` toggles between the dark studio grid and a soft neutral slate background.
  - `Hide UI` hides all panels and bars for clean screenshots. Tap (or click) the view to show the UI again.
- Rig & Morphs drawer (opened from the `Rig & Morphs` button in the look bar, closed with `Collapse` or the same button) has three tabs:
  - `Bones`: a manual bone poser (lite). It filters the 499-bone skeleton down to 14 major poseable joints: neck (`neckLower`), head, clavicles, upper arms, lower arms, hands, thighs and shins (left and right). Each joint has X, Y and Z rotation sliders in degrees (-180 to 180) around the model axes as they were in the rest pose, plus a `Reset Pose` button. Frames are drawn only when a slider moves.
  - `Morphs`: sliders for the 194 deduplicated morph targets (one slider per name; a name shared by several meshes moves all of them), a search box to filter the list, and `Reset Morphs` to set all values to 0.
  - `Parts`: show or hide `Bracelets` (default hidden) and `Hair` (default shown).
  - The stored `Dva Rig Action` clip is not played. It does not match the rest pose: it sets the hip translation to zero and drops the hip rest rotation, so the body turns upside down. The viewer hides it and uses the manual bones instead.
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
