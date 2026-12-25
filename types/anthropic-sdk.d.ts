// The slice of @anthropic-ai/sdk that Paperpilot uses, so `npm run typecheck`
// does not depend on the optional package (or its exact version) being
// installed. At runtime the real SDK is imported; see server/ai.ts.

export interface RequestOptions {
  signal?: AbortSignal;
}

export default class Anthropic {
  constructor(options?: { apiKey?: string; maxRetries?: number });
  beta: {
    messages: {
      create(params: Record<string, unknown>, options?: RequestOptions): Promise<unknown>;
    };
  };
}
