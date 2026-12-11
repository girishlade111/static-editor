/**
 * Shared BYOK credential validation for the serverless AI endpoints.
 *
 * GB Coder is BYOK-only: every upstream AI call must be paid for by a key the
 * caller supplied in the request body. Operator environment keys
 * (`INCEPTION_API_KEY`, `GEMINI_API_KEY`, ...) must never be used as a silent
 * fallback — an anonymous caller consuming operator credits is exactly the
 * failure this module exists to close.
 *
 * The check is deliberately shape-only: presence, a sane length band, and no
 * whitespace or control characters. Provider-side validity is the upstream's
 * call; an invalid user key must fail there, never fall back to a server key.
 */

'use strict';

const MIN_KEY_LENGTH = 8;
const MAX_KEY_LENGTH = 512;

/**
 * Validates a caller-supplied API key.
 *
 * @param {unknown} value raw `apiKey` field from the request body
 * @returns {{ ok: true, key: string } | { ok: false }}
 */
function readUserApiKey(value) {
  if (typeof value !== 'string') return { ok: false };
  const key = value.trim();
  if (key.length < MIN_KEY_LENGTH || key.length > MAX_KEY_LENGTH) return { ok: false };
  if (/[\s\x00-\x1f\x7f]/.test(key)) return { ok: false };
  return { ok: true, key };
}

module.exports = { readUserApiKey, MIN_KEY_LENGTH, MAX_KEY_LENGTH };
