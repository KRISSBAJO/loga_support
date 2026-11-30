import { faq, type FaqItem } from '../content/site';

/** Words that say nothing about the topic of a question. */
const filler = new Set('a an and are about any can do does for from how i if in is it its me my of on or our the this to we what when where which who will with you your'.split(' '));

/** Everyday words visitors use, mapped onto words the FAQ uses. */
const synonyms: Record<string, string[]> = {
  price: ['cost'], pricing: ['cost'], plan: ['cost'], plans: ['cost'], paid: ['cost'], free: ['cost'], seat: ['cost'], seats: ['cost'],
  bot: ['ai'], chatbot: ['ai'], gpt: ['ai'], llm: ['ai'], automate: ['ai'], automatic: ['ai'],
  ios: ['mobile'], android: ['mobile'], phone: ['mobile'], webview: ['mobile'], sdk: ['mobile'],
  soc: ['certifications'], soc2: ['certifications'], iso: ['certifications'], gdpr: ['certifications'], compliance: ['certifications'], compliant: ['certifications'],
  secure: ['data', 'isolation'], security: ['data', 'isolation', 'certifications'], tenant: ['isolation'], privacy: ['data'],
  verify: ['verification'], verified: ['verification'], token: ['verification'], jwt: ['verification'], signed: ['verification'], identity: ['verification'],
  mail: ['email'], inbox: ['email'], reply: ['email'], replies: ['email'],
};

function words(text: string): string[] {
  return text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(word => word.length > 1 && !filler.has(word));
}

/**
 * Picks the FAQ entry that best fits a visitor's question, or null when nothing fits well enough.
 * A word in the question counts three times as much as one in the answer.
 */
export function findAnswer(question: string): FaqItem | null {
  const asked = words(question).flatMap(word => [word, ...(synonyms[word] ?? [])]);
  if (asked.length === 0) return null;
  let best: FaqItem | null = null;
  let bestScore = 0;
  for (const item of faq.items) {
    const title = new Set(words(item.question));
    const body = new Set(words(item.answer.join(' ')));
    const score = asked.reduce((sum, word) => sum + (title.has(word) ? 3 : 0) + (body.has(word) ? 1 : 0), 0);
    if (score > bestScore) {
      best = item;
      bestScore = score;
    }
  }
  return bestScore >= 3 ? best : null;
}

/** Asking for a human, in the ways people tend to say it. */
export function wantsPerson(question: string): boolean {
  return /\b(human|person|someone|real|sales|contact|talk|speak|representative)\b/i.test(question);
}
