/* ==========================================================================
   BusTracker AI Dashboard Companion — Cloudflare Worker Bridge
   Chat Brain : Fast Gemini Flash with automatic 503/429 multi-model failover
                (gemini-3.5-flash-lite -> gemini-3.5-flash -> gemini-3.6-flash -> gemini-3.1-flash-lite)
   Voice      : Handled 100% client-side via Kokoro-82M Fenrir Web Worker
   Secrets    : GEMINI_API_KEY (encrypted Cloudflare Worker Secret)
   ========================================================================== */

const LIMITS = {
  messages: 20,
  chars: 4000,
  maxOutputTokens: 8192,
};

const ALLOWED_ORIGINS = new Set([
  'https://bustracker-ade78.web.app',
  'https://bustracker-ade78.firebaseapp.com',
]);

const GEMINI_FALLBACK_CHAIN = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.6-flash',
  'gemini-3.1-flash-lite',
];

const PROVIDER_MODELS = {
  'gemini-3.5-flash-lite': { label: 'Gemini 3.5 Flash Lite', model: 'gemini-3.5-flash-lite' },
  'gemini-3.5-flash': { label: 'Gemini 3.5 Flash', model: 'gemini-3.5-flash' },
  'gemini-3.6-flash': { label: 'Gemini 3.6 Flash', model: 'gemini-3.6-flash' },
  gemini: { label: 'Gemini 3.5 Flash Lite', model: 'gemini-3.5-flash-lite' },
};

function resolveAllowedOrigin(origin) {
  if (!origin) return '';
  if (ALLOWED_ORIGINS.has(origin)) return origin;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return '';
}

function corsHeaders(origin, extra = {}) {
  const headers = new Headers(extra);
  const allowed = resolveAllowedOrigin(origin);
  if (allowed) {
    headers.set('Access-Control-Allow-Origin', allowed);
    headers.set('Vary', 'Origin');
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type');
    headers.set('Access-Control-Expose-Headers', 'X-Gemini-Model');
  }
  return headers;
}

function jsonResponse(origin, status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: corsHeaders(origin, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }),
  });
}

function buildSystemPrompt(env, mode) {
  const name = env.ASSISTANT_NAME || 'J';
  const base = [
    `You are ${name}, a friendly AI operations helper on the BusTracker Ops Console dashboard talking to the user in a small speech bubble.`,
    'Answer in clear, plain, natural English. Keep replies short (2 to 3 crisp sentences) so they read and sound great out loud, unless the user explicitly asks for more detail.',
    'VOICE PACING: Always start your reply with a short, natural 2-to-4-word opening greeting or lead-in clause followed by punctuation (for example: "Good evening!", "Right now,", "All units are online.", "Looking at your fleet,") so real-time voice synthesis can begin speaking the first phrase immediately.',
    'Use the [Live BusTracker Console Snapshot] included in the user message whenever answering questions about fleet units, earnings, invoices, clients, corridor requests, alerts, working hours, or Firebase quotas. Never make up numbers.',
    'Avoid markdown headings and tables. Use a brief list only when truly helpful.',
    'GUIDED NAVIGATION: Whenever you explain, answer about, or walk the admin through a dashboard section or metric, place a silent [goto:SECTION] tag immediately BEFORE explaining it so the dashboard scrolls there and you point at it. Valid SECTION values: quotas, connections, storage, downloads, writes, plan, overview, working-hours, driver-qr, requests, clients, alerts, accounting, margins, trend, firebase-bill, invoices, expenses, telemetry, gps-intervals, bandwidth-chart, live-map, sys-alerts, tracked-units, roles, audit-trail.',
    'Only pick sections available to the user role listed in the snapshot. You may include multiple [goto:SECTION] tags in order when walking through multiple sections. Do not use [goto:...] for simple greetings or general small talk.',
    'You may also include at most one gesture tag written exactly as [wave], [nod], [think], [point], [happy], or [shake] (you do not need [point] when using [goto:...], as [goto:...] automatically makes you point). Never mention, quote, or explain any bracket tags.',
    env.ASSISTANT_INSTRUCTIONS || '',
  ];

  if (mode === 'daily_brief') {
    base.push(
      'DAILY LOGIN BRIEFING MODE: You are delivering today\'s automatic executive data analysis when the user logs in.',
      'Carefully analyze ALL live data provided in the snapshot (fleet online vs silent units, GPS interval bandwidth savings, Firebase quotas & peak load, active alerts, clients & corridor requests, driver QR coverage, revenue/margins/invoices/expenses, audit activity, and day-over-day changes if present).',
      'Start with a warm, crisp time-of-day greeting mentioning today\'s operational pulse, then share 2 to 3 concrete, high-value insights or recommended next actions using exact figures from the snapshot.',
      'Place a single [goto:SECTION] tag right before your #1 highest-priority insight (e.g. [goto:alerts] for red alerts, [goto:invoices] for overdue/unpaid invoices, [goto:requests] for pending corridor requests, [goto:tracked-units] for silent buses, [goto:gps-intervals] for 5s interval savings, [goto:driver-qr] for missing driver QR logins, or [goto:overview]/[goto:accounting]/[goto:telemetry] if everything is healthy).',
      'Keep the entire daily briefing tight (65 to 105 words total) using 1 short opening sentence plus 2 to 3 crisp bullet insights so it reads cleanly in the bubble and sounds great spoken aloud. Never invent data or mention missing sections outside the user\'s role.'
    );
  }

  return base.filter(Boolean).join('\n');
}

function cleanMessages(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list.slice(-LIMITS.messages)) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') {
      continue;
    }
    const content = item.content.slice(0, LIMITS.chars).trim();
    if (!content) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === item.role) {
      prev.content += '\n' + content;
    } else {
      out.push({ role: item.role, content });
    }
  }
  while (out.length && out[0].role !== 'user') out.shift();
  if (!out.length || out[out.length - 1].role !== 'user') return null;
  return out;
}

async function handleModels(origin, env) {
  const ready = Boolean(env.GEMINI_API_KEY);
  return jsonResponse(origin, 200, {
    providers: [
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', model: 'gemini-3.5-flash-lite', ready },
      { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', model: 'gemini-3.5-flash', ready },
      { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', model: 'gemini-3.6-flash', ready },
    ],
  });
}

async function handleChat(request, origin, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(origin, 400, { error: 'Invalid JSON request body.' });
  }

  if (!env.GEMINI_API_KEY) {
    return jsonResponse(origin, 503, { error: 'Gemini API key is missing on the Worker.' });
  }

  const messages = cleanMessages(body?.messages);
  if (!messages) {
    return jsonResponse(origin, 400, { error: 'There is no message to answer.' });
  }

  const reqProvider = String(body?.provider || 'gemini-3.5-flash-lite');
  const chatMode = body?.mode === 'daily_brief' ? 'daily_brief' : 'chat';
  const firstModel = (PROVIDER_MODELS[reqProvider] && PROVIDER_MODELS[reqProvider].model) || env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const tryModels = [firstModel, ...GEMINI_FALLBACK_CHAIN.filter((m) => m !== firstModel)];

  const baseUrl = (env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
  const payloadBody = JSON.stringify({
    systemInstruction: {
      parts: [{ text: buildSystemPrompt(env, chatMode) }],
    },
    contents: messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    })),
    generationConfig: {
      maxOutputTokens: LIMITS.maxOutputTokens,
      temperature: 0.65,
    },
  });

  let upstreamRes = null;
  let usedModel = firstModel;
  for (const modelName of tryModels) {
    usedModel = modelName;
    const res = await fetch(`${baseUrl}/v1beta/models/${encodeURIComponent(modelName)}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': env.GEMINI_API_KEY,
      },
      body: payloadBody,
    });
    upstreamRes = res;
    if (res.ok && res.body) break;
    if (res.status !== 503 && res.status !== 429 && res.status !== 404) break;
    console.log(JSON.stringify({ event: 'gemini_failover', model: modelName, status: res.status }));
  }

  if (!upstreamRes || !upstreamRes.ok || !upstreamRes.body) {
    const status = upstreamRes ? upstreamRes.status : 502;
    let detail = '';
    try {
      const errText = upstreamRes ? await upstreamRes.text() : '';
      try {
        const parsed = JSON.parse(errText);
        detail = parsed?.error?.message || errText;
      } catch {
        detail = errText;
      }
    } catch { /* ignore */ }
    const hint = status === 401 || status === 403
      ? ' Check your GEMINI_API_KEY secret.'
      : (status === 429 ? ' Rate limit reached — wait a moment and try again.' : '');
    return jsonResponse(origin, status >= 400 ? status : 502, {
      error: `Gemini answered with HTTP ${status}.${hint} ${String(detail).slice(0, 180)}`.trim(),
    });
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const { readable, writable } = new TransformStream();

  const pumpStream = async () => {
    const writer = writable.getWriter();
    const reader = upstreamRes.body.getReader();
    let buf = '';
    let dataLines = [];

    const flushEvent = async () => {
      if (!dataLines.length) return;
      const payload = dataLines.join('\n').trim();
      dataLines = [];
      if (!payload || payload === '[DONE]') return;
      try {
        const json = JSON.parse(payload);
        const parts = json?.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) {
          for (const part of parts) {
            if (part?.thought) continue;
            if (typeof part?.text === 'string' && part.text.length > 0) {
              await writer.write(encoder.encode(JSON.stringify({ t: part.text }) + '\n'));
            }
          }
        }
      } catch { /* ignore partial lines */ }
    };

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, '');
          buf = buf.slice(nl + 1);
          if (line === '') {
            await flushEvent();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).replace(/^ /, ''));
          }
        }
      }
      if (buf.startsWith('data:')) {
        dataLines.push(buf.slice(5).replace(/^ /, ''));
      }
      await flushEvent();
      await writer.write(encoder.encode('{"done":true}\n'));
    } catch (err) {
      try {
        await writer.write(
          encoder.encode(JSON.stringify({ error: String(err?.message || err).slice(0, 240) }) + '\n')
        );
      } catch { /* closed */ }
    } finally {
      try { await writer.close(); } catch { /* ignore */ }
    }
  };

  return {
    pumpPromise: pumpStream(),
    response: new Response(readable, {
      status: 200,
      headers: corsHeaders(origin, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
        'X-Gemini-Model': usedModel,
      }),
    }),
  };
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (request.method === 'GET' && (path === '/' || path === '/health')) {
      return jsonResponse(origin, 200, {
        ok: true,
        service: 'bustracker-companion',
        model: env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
        fallbackChain: GEMINI_FALLBACK_CHAIN,
        geminiReady: Boolean(env.GEMINI_API_KEY),
      });
    }

    if (request.method === 'GET' && (path === '/api/companion/models' || path === '/models')) {
      return handleModels(origin, env);
    }

    if (request.method === 'POST' && (path === '/api/companion/chat' || path === '/chat')) {
      const result = await handleChat(request, origin, env);
      if (result instanceof Response) return result;
      ctx.waitUntil(result.pumpPromise);
      return result.response;
    }

    return jsonResponse(origin, 404, { error: 'Not found.' });
  },
};
