import Anthropic from "@anthropic-ai/sdk";
import { AiDeclinedError, AiProviderError, type AiProvider, type AiRequest, type AiResult } from "./types.ts";

// Claude, through the official SDK.
//
// Thinking is always on for this model family, so no `thinking` parameter is
// sent; depth is set with `output_config.effort`. The system prompt is marked
// cacheable because it is identical on every call of a feature.
//
// Server-side fallbacks are enabled: if a safety classifier declines a
// request, the API re-runs it on a fallback model inside the same call. A
// `refusal` that survives that means the whole chain declined.

const PROVIDER = "anthropic";

export function createAnthropicProvider(apiKey: string, model: string): AiProvider {
  const client = new Anthropic({ apiKey, timeout: 60_000, maxRetries: 1 });

  return {
    name: PROVIDER,
    model,
    async complete(request: AiRequest): Promise<AiResult> {
      let response;
      try {
        response = await client.beta.messages.create({
          model,
          max_tokens: 16_000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: request.effort },
          system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }],
          messages: [{ role: "user", content: request.user }],
        });
      } catch (error) {
        // Most specific first: only some failures are worth trying another provider for.
        if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
          throw new AiProviderError(PROVIDER, "The Anthropic API key was not accepted.", false);
        }
        if (error instanceof Anthropic.BadRequestError || error instanceof Anthropic.NotFoundError) {
          throw new AiProviderError(PROVIDER, `Anthropic rejected the request: ${error.message}`, false);
        }
        if (error instanceof Anthropic.RateLimitError) {
          throw new AiProviderError(PROVIDER, "Anthropic rate limit reached.", true);
        }
        if (error instanceof Anthropic.APIConnectionError) {
          throw new AiProviderError(PROVIDER, "Could not reach Anthropic.", true);
        }
        if (error instanceof Anthropic.APIError) {
          throw new AiProviderError(PROVIDER, `Anthropic returned an error (${error.status ?? "unknown"}).`, true);
        }
        throw error;
      }

      if (response.stop_reason === "refusal") throw new AiDeclinedError(PROVIDER);

      const text = response.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("")
        .trim();
      if (!text) throw new AiProviderError(PROVIDER, "Anthropic returned no text.", true);

      return {
        text,
        provider: PROVIDER,
        // With fallbacks on, the model that answered can differ from the one asked for.
        model: response.model,
        inputTokens:
          response.usage.input_tokens +
          (response.usage.cache_creation_input_tokens ?? 0) +
          (response.usage.cache_read_input_tokens ?? 0),
        outputTokens: response.usage.output_tokens,
      };
    },
  };
}
