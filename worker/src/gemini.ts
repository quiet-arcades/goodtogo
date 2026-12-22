// Google AI Studio (Gemini Developer API) client using the Interactions API.
// Pure TypeScript with no WASM imports so node --test can import it directly.

export const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1/interactions';
export const GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const GEMINI_API_REVISION = '2026-05-20';

export function buildGeminiRequest(
  apiKey: string,
  prompt: string
): { url: string; init: { method: string; headers: Record<string, string>; body: string } } {
  return {
    url: GEMINI_API_URL,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Api-Revision': GEMINI_API_REVISION,
      },
      body: JSON.stringify({
        model: GEMINI_MODEL,
        store: false,
        input: prompt,
        generation_config: {
          thinking_level: 'minimal',
          max_output_tokens: 512,
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              concept: { type: 'string' },
              idea: { type: 'string' },
            },
            required: ['summary', 'concept', 'idea'],
          },
        },
      }),
    },
  };
}

export function parseGeminiInteraction(json: unknown): unknown | null {
  if (!json || typeof json !== 'object') return null;
  const steps = (json as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return null;

  let lastOutputStep: { content?: unknown } | null = null;
  for (const step of steps) {
    if (step && typeof step === 'object' && (step as { type?: unknown }).type === 'model_output') {
      lastOutputStep = step as { content?: unknown };
    }
  }
  if (!lastOutputStep || !Array.isArray(lastOutputStep.content)) return null;

  const text = lastOutputStep.content
    .filter(
      (item): item is { type: string; text: string } =>
        Boolean(item) &&
        typeof item === 'object' &&
        (item as { type?: unknown }).type === 'text' &&
        typeof (item as { text?: unknown }).text === 'string'
    )
    .map((item) => item.text)
    .join('');

  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function callGemini(
  apiKey: string,
  prompt: string
): Promise<{ ok: true; data: unknown } | { ok: false; status: number }> {
  const { url, init } = buildGeminiRequest(apiKey, prompt);
  const res = await fetch(url, init);

  if (!res.ok) {
    return { ok: false, status: res.status };
  }
  const json: unknown = await res.json();
  const data = parseGeminiInteraction(json);
  if (data === null) {
    return { ok: false, status: 502 };
  }
  return { ok: true, data };
}
