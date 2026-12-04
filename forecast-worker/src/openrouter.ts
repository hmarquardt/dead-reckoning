/**
 * OpenRouter inference gateway (Phase 5).
 *
 * - Native HTTPS `fetch`; no SDK. The key comes only from the encrypted Worker
 *   secret `OPENROUTER_API_KEY` and is never logged, echoed or persisted.
 * - Application identification headers are set as OpenRouter requests.
 * - One bounded request per model per round; explicit max completion tokens; a
 *   hard timeout so a slow provider can never hold the tick open.
 * - Web search / tools / plugins are never sent, so a model cannot retrieve
 *   anything beyond the frozen evidence packet in the prompt.
 */

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
export const HTTP_REFERER = "https://deadreckoning.elasticbanana.com";
export const APP_TITLE = "Dead Reckoning Proof of Signal";

export interface OpenRouterUsage {
  prompt_tokens: number | null;
  completion_tokens: number | null;
  /** Hidden reasoning spend, when the provider reports it separately. */
  reasoning_tokens: number | null;
}

export interface OpenRouterReply {
  ok: boolean;
  status: number;
  latencyMs: number;
  content: string | null;
  usage: OpenRouterUsage;
  returnedModel: string | null;
  provider: string | null;
  /** Provider-side request id, so a charge can be matched to a request. */
  requestId: string | null;
  /** \`stop\` = the model finished; \`length\` = the token bound starved the answer. */
  finishReason: string | null;
  error?: string;
}

export interface OpenRouterRequest {
  apiKey: string;
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  /** Ask reasoning-capable providers for a low reasoning effort, so the visible
   *  JSON answer is not starved by hidden reasoning tokens. */
  reasoningEffort?: "low" | "medium" | "high";
  /** Explicit reasoning budget: shrink unnecessary reasoning instead of growing the
   *  completion allowance, which is what actually starves the visible answer. */
  reasoningMaxTokens?: number;
  /** Ask the provider to answer without hidden reasoning at all. */
  reasoningDisabled?: boolean;
  /**
   * Provider routing. `require_parameters` makes the router reject any provider that cannot
   * honour the request we send, which is what stopped silent parameter dropping; pinning the
   * order removes the per-round provider lottery.
   */
  providerRouting?: {
    order: string[];
    requireParameters: boolean;
    allowFallbacks: boolean;
  };
  temperature?: number;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

export type FetchLike = (
  input: string,
  init?: RequestInit & { cf?: Record<string, unknown> },
) => Promise<Response>;

function asInt(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

/** Dispatch one chat completion. Never throws: every failure is a recorded result. */
export async function callOpenRouter(req: OpenRouterRequest): Promise<OpenRouterReply> {
  const started = Date.now();
  const doFetch: FetchLike = req.fetchImpl ?? ((input, init) => fetch(input, init));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), req.timeoutMs ?? 60_000);
  try {
    const res = await doFetch(OPENROUTER_URL, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${req.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": HTTP_REFERER,
        "X-Title": APP_TITLE,
      },
      body: JSON.stringify({
        model: req.model,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
        max_tokens: req.maxTokens,
        temperature: req.temperature ?? 0,
        // The provider rejects a request that sets BOTH reasoning.effort and
        // reasoning.max_tokens ("Only one of ... can be specified"), so a hard cap wins:
        // it is the bound that actually stops reasoning from starving the answer. When
        // reasoning is disabled entirely, neither is sent.
        ...(req.reasoningDisabled
          ? { reasoning: { enabled: false } }
          : req.reasoningMaxTokens
            ? { reasoning: { max_tokens: req.reasoningMaxTokens } }
            : req.reasoningEffort
              ? { reasoning: { effort: req.reasoningEffort } }
              : {}),
        ...(req.providerRouting
          ? {
              provider: {
                order: req.providerRouting.order,
                require_parameters: req.providerRouting.requireParameters,
                allow_fallbacks: req.providerRouting.allowFallbacks,
              },
            }
          : {}),
        // Deterministic, tool-free, retrieval-free inference only.
        tools: undefined,
        plugins: undefined,
        response_format: { type: "json_object" },
      }),
    });
    const latencyMs = Date.now() - started;
    const text = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        content: null,
        usage: { prompt_tokens: null, completion_tokens: null, reasoning_tokens: null },
        returnedModel: null,
        provider: null,
        requestId: null,
        finishReason: null,
        // Keep the body short and never echo credentials.
        error: text.slice(0, 200),
      };
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        content: null,
        usage: { prompt_tokens: null, completion_tokens: null, reasoning_tokens: null },
        returnedModel: null,
        provider: null,
        requestId: null,
        finishReason: null,
        error: "unparseable_response",
      };
    }
    const choice = (parsed.choices as Record<string, unknown>[] | undefined)?.[0];
    const message = (choice?.message as Record<string, unknown> | undefined) ?? {};
    const content =
      typeof message.content === "string" ? message.content : null;
    const usage = (parsed.usage as Record<string, unknown> | undefined) ?? {};
    const details =
      (usage.completion_tokens_details as Record<string, unknown> | undefined) ?? {};
    const finishReason =
      typeof choice?.finish_reason === "string" ? choice.finish_reason : null;
    return {
      ok: true,
      status: res.status,
      latencyMs,
      content,
      usage: {
        prompt_tokens: asInt(usage.prompt_tokens),
        completion_tokens: asInt(usage.completion_tokens),
        reasoning_tokens: asInt(details.reasoning_tokens ?? usage.native_tokens_reasoning),
      },
      returnedModel: typeof parsed.model === "string" ? parsed.model : null,
      provider: typeof parsed.provider === "string" ? parsed.provider : null,
      requestId: typeof parsed.id === "string" ? parsed.id : null,
      finishReason,
    };
  } catch (err) {
    const aborted = err instanceof Error && err.name === "AbortError";
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      content: null,
      usage: { prompt_tokens: null, completion_tokens: null, reasoning_tokens: null },
      returnedModel: null,
      provider: null,
      requestId: null,
      finishReason: null,
      error: aborted ? "timeout" : "transport_error",
    };
  } finally {
    clearTimeout(timeout);
  }
}
