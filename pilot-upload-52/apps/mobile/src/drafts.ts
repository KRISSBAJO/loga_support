export type Audience = "internal" | "public";
type Draft = { text: string; sendKey: string };
export type Composer = { audience: Audience; parent?: string; drafts: Record<string, Draft> };

// Owned by one signed-in LiveDesk. Drafts never enter persistent storage.
export function composerFor(store: Map<string, Composer>, conversation: string) {
  let composer = store.get(conversation);
  if (!composer) {
    composer = { audience: "internal", drafts: {} };
    store.set(conversation, composer);
  }
  return composer;
}

export function changeDraft(composer: Composer, key: string, text: string) {
  if (!text) { delete composer.drafts[key]; return; }
  if (composer.drafts[key]?.text === text) return;
  const sendKey = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + "-" + Math.random().toString(36).slice(2);
  composer.drafts[key] = { text, sendKey };
}
