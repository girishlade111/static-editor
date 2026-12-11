const { sendStatusPage, wantsStatusHtml } = require('./_lib/status-response.cjs');
const { createRedisClient, isValidShareId, shareStorageKey } = require('./_redis');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  try {
    const redis = createRedisClient();
    if (!redis) {
      if (wantsStatusHtml(req)) return sendStatusPage(res, 503);
      return res.status(503).json({
        error: 'Share/Preview storage is not configured (missing standalone Upstash Redis credentials).',
      });
    }

    const { id } = req.query;
    if (!isValidShareId(id)) {
      if (wantsStatusHtml(req)) return sendStatusPage(res, 400);
      return res.status(400).json({ error: 'Invalid preview ID' });
    }

    const data = await redis.get(shareStorageKey(id));
    if (!data) {
      if (wantsStatusHtml(req)) return sendStatusPage(res, 404);
      return res.status(404).json({ error: 'Preview not found or expired' });
    }

    const parsed = typeof data === 'string' ? JSON.parse(data) : data;
    return res.status(200).json({
      html: parsed.html || '',
      css: parsed.css || '',
      javascript: parsed.javascript || '',
      createdAt: parsed.createdAt,
    });
  } catch (error) {
    console.error('[api/preview] Error:', error.message);
    if (wantsStatusHtml(req)) return sendStatusPage(res, 500);
    return res.status(500).json({ error: 'Failed to load preview. Try again.' });
  }
};
