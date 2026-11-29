import { AiDeclinedError, AiProviderError, type AiProvider, type AiRequest, type AiResult } from "./types.ts";

// OpenAI and DeepSeek, which share the chat-completions wire format. Plain
// HTTP: neither needs anything their SDKs would add here.
//
// These providers get no `effort` control from this code. The request is the
// same shape for a summary and a draft.

interface Settings {
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** OpenAI's current name for the output cap; DeepSeek still uses the older one. */
  outputLimitField: "max_completion_tokens" | "max_tokens";
}

const OUTPUT_LIMIT = 4_000;
const TIMEOUT_MS = 60_000;

interface ChatCompletion {
  model?: string;
  choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string };
}

function createChatCompletionsProvider(settings: Settings): AiProvider {
  return {
    name: settings.name,
    model: settings.model,
    async complete(request: AiRequest): Promise<AiResult> {
      let response: Response;
      try {
        response = await fetch(`${settings.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${settings.apiKey}` },
          body: JSON.stringify({
            model: settings.model,
            messages: [
              { role: "system", content: request.system },
              { role: "user", content: request.user },
            ],
            [settings.outputLimitField]: OUTPUT_LIMIT,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        throw new AiProviderError(settings.name, `Could not reach ${settings.name}.`, true);
      }

      const body = (await response.json().catch(() => null)) as ChatCompletion | null;
      if (!response.ok) {
        const detail = body?.error?.message ?? `status ${response.status}`;
        if (response.status === 401 || response.status === 403) {
          throw new AiProviderError(settings.name, `The ${settings.name} API key was not accepted.`, false);
        }
        if (response.status === 400 || response.status === 404) {
          throw new AiProviderError(settings.name, `${settings.name} rejected the request: ${detail}`, false);
        }
        // 429 and 5xx: the provider is busy or down, so another one is worth trying.
        throw new AiProviderError(settings.name, `${settings.name} returned an error: ${detail}`, true);
      }

      const choice = body?.choices?.[0];
      if (choice?.finish_reason === "content_filter") throw new AiDeclinedError(settings.name);
      const text = choice?.message?.content?.trim();
      if (!text) throw new AiProviderError(settings.name, `${settings.name} returned no text.`, true);

      return {
        text,
        provider: settings.name,
        model: body?.model ?? settings.model,
        inputTokens: body?.usage?.prompt_tokens ?? 0,
        outputTokens: body?.usage?.completion_tokens ?? 0,
      };
    },
  };
}

export const createOpenAiProvider = (apiKey: string, model: string) =>
  createChatCompletionsProvider({
    name: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKey,
    model,
    outputLimitField: "max_completion_tokens",
  });

export const createDeepSeekProvider = (apiKey: string, model: string) =>
  createChatCompletionsProvider({
    name: "deepseek",
    baseUrl: "https://api.deepseek.com",
    apiKey,
    model,
    outputLimitField: "max_tokens",
  });
