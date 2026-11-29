/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** URL that receives the early-access sign-up as a JSON POST. Leave unset to keep the form disconnected. */
  readonly VITE_EARLY_ACCESS_ENDPOINT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
