export type Audience = "internal" | "public";
import type {FileInfo} from "./liveData";
type Draft = { text: string; sendKey: string; awaitingReceipt?:boolean };
export type Composer = { audience: Audience; parent?: string; files?:Record<string,FileInfo[]>; drafts: Record<string, Draft> };

// Owned by one signed-in LiveDesk. Drafts never enter persistent storage.
export function composerFor(store: Map<string, Composer>, conversation: string) {
  let composer = store.get(conversation);
  if (!composer) {
    composer = { audience: "internal", drafts: {} };
    store.set(conversation, composer);
  }
  return composer;
}

export function changeFiles(composer:Composer,key:string,files:FileInfo[]) {
  if(composer.drafts[key]?.awaitingReceipt)return;
  composer.files ??= {};
  composer.files[key]=files;
  const draft=composer.drafts[key];
  if(draft) { delete composer.drafts[key]; changeDraft(composer,key,draft.text); }
}

export function changeDraft(composer: Composer, key: string, text: string) {
  if(composer.drafts[key]?.awaitingReceipt)return;
  if (!text) { delete composer.drafts[key]; return; }
  if (composer.drafts[key]?.text === text) return;
  const sendKey = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + "-" + Math.random().toString(36).slice(2);
  composer.drafts[key] = { text, sendKey };
}
