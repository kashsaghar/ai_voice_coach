// Holds the Gemini key on the server so it never ships to the browser.
// Uses the Gemini Interactions API in stateless mode (store: false): the
// browser keeps the conversation steps and resends them each turn, which lets
// it edit the coach's turn when you interrupt.
// Works as a Vercel serverless function and under server.js locally.

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';
const MAX_STEPS = 60;

const SYSTEM_PROMPT =
  'You are a friendly, encouraging voice coach. Reply in 1 to 3 short sentences ' +
  'in plain spoken language: no lists, no markdown, no emojis. Ask at most one ' +
  'question at a time. If one of your earlier turns ends with [interrupted], the ' +
  'user cut you off at that point, so respond to what they said next instead of ' +
  'repeating yourself.';

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

function outputText(steps) {
  return (steps || [])
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => s.content || [])
    .filter((c) => c.type === 'text')
    .map((c) => c.text || '')
    .join('')
    .trim();
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });

  const key = process.env.GEMINI_API_KEY;
  if (!key) return send(res, 500, { error: 'GEMINI_API_KEY is not set on the server.' });

  let steps = req.body && req.body.steps;
  if (!Array.isArray(steps) || steps.length === 0 || !steps.every((s) => s && typeof s.type === 'string')) {
    return send(res, 400, { error: 'steps must be a non-empty array of Interactions steps.' });
  }

  // Keep the request small by dropping the oldest turns. Always start on a
  // user_input step, and never cut inside a turn.
  if (steps.length > MAX_STEPS) {
    steps = steps.slice(-MAX_STEPS);
    while (steps.length && steps[0].type !== 'user_input') steps.shift();
  }
  if (!steps.length || steps[steps.length - 1].type !== 'user_input') {
    return send(res, 400, { error: 'The last step must be a user_input.' });
  }

  try {
    const r = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': key,
        'Api-Revision': API_REVISION,
      },
      body: JSON.stringify({
        model: MODEL,
        store: false,
        system_instruction: SYSTEM_PROMPT,
        input: steps,
        generation_config: {
          // Voice needs speed. Thinking tokens count toward max_output_tokens.
          thinking_level: 'minimal',
          max_output_tokens: 400,
        },
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      const message = (data.error && (data.error.message || data.error)) || 'Gemini request failed.';
      return send(res, 502, { error: typeof message === 'string' ? message : JSON.stringify(message) });
    }

    const reply = outputText(data.steps);
    if (!reply) return send(res, 502, { error: 'Gemini returned an empty reply.' });
    // Return the raw steps too: thought steps carry signatures that must be
    // resent unchanged on the next turn.
    return send(res, 200, { reply, steps: data.steps });
  } catch (err) {
    return send(res, 502, { error: 'Could not reach Gemini.' });
  }
}
