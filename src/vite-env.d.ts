/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional fallback URL for the model file, for example a GitHub Release asset URL. */
  readonly VITE_MODEL_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
