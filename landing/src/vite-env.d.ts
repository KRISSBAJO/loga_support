/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** URL that receives the early-access sign-up as a JSON POST. Leave unset to keep the form disconnected. */
  readonly VITE_EARLY_ACCESS_ENDPOINT?: string;
  /** Our own help center on LogaRelay. "Talk to a person" in the home page chat opens its widget. */
  readonly VITE_HELP_CENTER_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
