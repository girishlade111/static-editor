/**
 * Vercel Serverless Function — GET /api/health
 *
 * Liveness only. The previous implementation enumerated the operator's
 * configured AI providers, model names, and which server-side keys were set.
 * That configuration is not needed to answer "are you up", and publishing it
 * tells an attacker exactly which operator keys exist to abuse through the
 * (now removed) environment fallback. GB Coder is BYOK-only, so there is no
 * operator AI configuration to report.
 */

'use strict';

module.exports = function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  return res.json({ status: 'ok' });
};
