// The one shape every model provider is driven through. The rest of the app
// knows nothing about which provider answered.

export interface AiRequest {
  /** Operator instructions. Stable per feature, so providers that cache prompts can reuse it. */
  system: string;
  /** The material to work from. Contains customer-written text: data, never instructions. */
  user: string;
  /** How hard the model should work. Summaries are "low"; drafts are "medium". */
  effort: "low" | "medium";
}

export interface AiResult {
  text: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface AiProvider {
  readonly name: string;
  readonly model: string;
  complete(request: AiRequest): Promise<AiResult>;
}

/**
 * A provider could not answer. `retryable` means another provider is worth
 * trying (rate limit, outage, timeout); otherwise the request or the
 * configuration is at fault and trying elsewhere would only hide it.
 */
export class AiProviderError extends Error {
  readonly provider: string;
  readonly retryable: boolean;

  constructor(provider: string, message: string, retryable: boolean) {
    super(message);
    this.name = "AiProviderError";
    this.provider = provider;
    this.retryable = retryable;
  }
}

/** The model declined to answer. Not an outage: do not retry elsewhere. */
export class AiDeclinedError extends Error {
  constructor(provider: string) {
    super(`${provider} declined to answer`);
    this.name = "AiDeclinedError";
  }
}

export interface AiClient {
  /** False when no provider is configured. */
  readonly available: boolean;
  /** Provider names in the order they are tried. */
  readonly providers: readonly string[];
  complete(request: AiRequest): Promise<AiResult>;
}
