# Nobody Viewport — Step 1

A small Vite + TypeScript + Three.js (WebGL2) viewport, wrapped in Capacitor Android.

- Dark studio background with a floor grid.
- Touch orbit controls: 1 finger rotates, 2 fingers pinch and pan.
- Startup diagnostic panel: renderer class, active context, WebGL2/WebGPU availability, GPU string, ANGLE backend, and whether `public/assets/models/human_base_female.glb` exists.
- Renders on demand only: no frames are drawn while the camera is at rest.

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

## Model

Put the model at `public/assets/models/human_base_female.glb`. It is served at
`./assets/models/human_base_female.glb`. If the file is missing, the panel shows it in red
with the exact expected path. The grid still renders, so the screen is never blank.
