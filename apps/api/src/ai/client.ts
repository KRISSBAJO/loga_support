import { createAnthropicProvider } from "./anthropic.ts";
import { createDeepSeekProvider, createOpenAiProvider } from "./chatCompletions.ts";
import { AiProviderError, type AiClient, type AiProvider, type AiRequest, type AiResult } from "./types.ts";

// Which providers are configured, and in what order they are tried.
//
// A provider is used when its API key is set. AI_PROVIDER names the one to try
// first; the others follow as fallbacks, used only when the one before is
// unreachable, overloaded or rate limited. A wrong key or a rejected request
// is not papered over by falling through to the next provider.

export interface AiSettings {
  /** The provider to try first: "anthropic", "openai" or "deepseek". */
  preferred: string | null;
  anthropic: { apiKey: string | null; model: string };
  openai: { apiKey: string | null; model: string | null };
  deepseek: { apiKey: string | null; model: string };
}

const DEFAULT_ORDER = ["anthropic", "openai", "deepseek"];

export function readAiSettings(env: NodeJS.ProcessEnv): AiSettings {
  const value = (name: string) => env[name]?.trim() || null;
  return {
    preferred: value("AI_PROVIDER")?.toLowerCase() ?? null,
    anthropic: { apiKey: value("ANTHROPIC_API_KEY"), model: value("ANTHROPIC_MODEL") ?? "claude-opus-5-5" },
    // No default: OpenAI's model line-up changes, so the model is named in .env.
    openai: { apiKey: value("OPENAI_API_KEY"), model: value("OPENAI_MODEL") },
    deepseek: { apiKey: value("DEEPSEEK_API_KEY"), model: value("DEEPSEEK_MODEL") ?? "deepseek-chat" },
  };
}

export function createAiClient(settings: AiSettings): AiClient {
  const configured = new Map<string, AiProvider>();
  if (settings.anthropic.apiKey) {
    configured.set("anthropic", createAnthropicProvider(settings.anthropic.apiKey, settings.anthropic.model));
  }
  if (settings.openai.apiKey) {
    if (settings.openai.model) {
      configured.set("openai", createOpenAiProvider(settings.openai.apiKey, settings.openai.model));
    } else {
      console.warn("OPENAI_API_KEY is set but OPENAI_MODEL is not, so OpenAI is not used. Set OPENAI_MODEL in .env.");
    }
  }
  if (settings.deepseek.apiKey) {
    configured.set("deepseek", createDeepSeekProvider(settings.deepseek.apiKey, settings.deepseek.model));
  }
  if (settings.preferred && !configured.has(settings.preferred)) {
    console.warn(`AI_PROVIDER is "${settings.preferred}" but that provider has no API key. Using the others.`);
  }

  const order = [settings.preferred, ...DEFAULT_ORDER].filter((name, index, all): name is string =>
    Boolean(name) && all.indexOf(name) === index,
  );
  return createFallbackClient(order.flatMap((name) => configured.get(name) ?? []));
}

/** Tries each provider in turn, moving on only when the failure is one another provider could avoid. */
export function createFallbackClient(providers: AiProvider[]): AiClient {
  return {
    available: providers.length > 0,
    providers: providers.map((provider) => provider.name),
    async complete(request: AiRequest): Promise<AiResult> {
      let last: unknown = new AiProviderError("none", "No AI provider is configured.", false);
      for (const provider of providers) {
        try {
          return await provider.complete(request);
        } catch (error) {
          last = error;
          if (!(error instanceof AiProviderError) || !error.retryable) throw error;
          console.warn(`AI provider ${provider.name} unavailable (${error.message}); trying the next one.`);
        }
      }
      throw last;
    },
  };
}
