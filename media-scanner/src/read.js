import Anthropic from '@anthropic-ai/sdk';
import { READING_SCHEMA, cleanReading, readingPrompt } from '../web/reading.js';

const fail = (message, stop = true) => Object.assign(new Error(message), { stop });

/** Reads the names off one camera view. `image` is base64 JPEG. */
export function createReader(client) {
  return async function read({ image, width, height }) {
    let response;
    try {
      client ??= new Anthropic(); // takes ANTHROPIC_API_KEY or an `ant auth login` profile
      response = await client.beta.messages.create({
        model: 'claude-opus-5-6',
        max_tokens: 16000,
        // If a safety check wrongly declines a cover, another model reads it in the same call.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low', format: { type: 'json_schema', schema: READING_SCHEMA } },
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
            { type: 'text', text: readingPrompt(width, height) },
          ],
        }],
      }, { timeout: 60_000 });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw fail('Claude did not accept the sign-in on the server. See the README.');
      if (e instanceof Anthropic.RateLimitError) throw fail('Claude needs a break: too many views for now. Wait a minute, then carry on.');
      if (e instanceof Anthropic.APIConnectionError) throw fail('The server could not reach Claude.');
      if (e instanceof Anthropic.APIError) throw fail(`Claude could not read that view (${e.status}).`, false);
      throw fail('The server is not signed in to Claude yet. See the README.');
    }
    if (response.stop_reason !== 'end_turn') throw fail('Claude could not read that view.', false);
    const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    try { return cleanReading(JSON.parse(text), width, height); }
    catch { throw fail('Claude could not read that view.', false); }
  };
}
