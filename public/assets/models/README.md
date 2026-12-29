Place `human_base_female.glb` in this folder (`public/assets/models/human_base_female.glb`).

The app checks this local file first. If it is missing, the app uses the fallback URL from the build env variable `VITE_MODEL_URL` (for example a GitHub Release asset URL). If both are missing, the diagnostic panel shows the error in red with the exact paths.

In CI, the workflow downloads the default model (`Dva.Nyl.Packed.glb` on the `latest-debug` release) into this folder before the build. GitHub Release URLs send no CORS headers, so a direct remote fetch from the WebView fails without this bundled copy.
