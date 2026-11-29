import { loadRootEnv } from "@logaxp/db";
import { createAnthropicProvider } from "../ai/anthropic.ts";
import { createDeepSeekProvider, createOpenAiProvider } from "../ai/chatCompletions.ts";
import { readAiSettings } from "../ai/client.ts";
import type { AiProvider } from "../ai/types.ts";

// Makes one tiny real call to every AI provider that has a key in .env, and
// says whether each one answered. Sends no customer data: the whole prompt is
// the sentence below. Each call costs a fraction of a cent.
//
//   pnpm ai:check

loadRootEnv();
const settings = readAiSettings(process.env);

const providers: AiProvider[] = [];
if (settings.anthropic.apiKey) providers.push(createAnthropicProvider(settings.anthropic.apiKey, settings.anthropic.model));
if (settings.openai.apiKey && settings.openai.model) providers.push(createOpenAiProvider(settings.openai.apiKey, settings.openai.model));
if (settings.deepseek.apiKey) providers.push(createDeepSeekProvider(settings.deepseek.apiKey, settings.deepseek.model));

if (settings.openai.apiKey && !settings.openai.model) console.log("openai     skipped: OPENAI_API_KEY is set but OPENAI_MODEL is not");
if (providers.length === 0) {
  console.log("No AI provider has an API key in .env. Set ANTHROPIC_API_KEY, OPENAI_API_KEY (with OPENAI_MODEL) or DEEPSEEK_API_KEY.");
  process.exit(1);
}

let failed = false;
for (const provider of providers) {
  const started = Date.now();
  try {
    const result = await provider.complete({
      system: "You are checking that an integration works. Follow the user's instruction exactly.",
      user: "Reply with the single word: ready",
      effort: "low",
    });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    console.log(
      `${provider.name.padEnd(10)} ok       model ${result.model}, answered "${result.text.slice(0, 40)}" in ${seconds}s (${result.inputTokens} tokens in, ${result.outputTokens} out)`,
    );
  } catch (error) {
    failed = true;
    console.log(`${provider.name.padEnd(10)} FAILED   ${error instanceof Error ? error.message : String(error)}`);
  }
}

const order = [settings.preferred, "anthropic", "openai", "deepseek"].filter((name, index, all) => name && all.indexOf(name) === index);
console.log(`\nOrder tried for each request: ${order.filter((name) => providers.some((provider) => provider.name === name)).join(" -> ")}`);
process.exit(failed ? 1 : 0);
