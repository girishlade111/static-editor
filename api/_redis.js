'use strict';

/**
 * Standalone Upstash Redis configuration for Static Editor.
 *
 * Requires dedicated `STATIC_EDITOR_UPSTASH_REDIS_REST_*` credentials (never
 * falls back to generic or shared GB Coder `UPSTASH_REDIS_REST_*` env vars),
 * and namespaces all keys under `STATIC_EDITOR_REDIS_PREFIX`
 * (default `static-editor:`).
 */

const DEFAULT_REDIS_PREFIX = 'static-editor:';
const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{8}$/;

function getRedisCredentials() {
  const url = (process.env.STATIC_EDITOR_UPSTASH_REDIS_REST_URL || '').trim();
  const token = (process.env.STATIC_EDITOR_UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return null;
  return { url, token };
}

function getRedisPrefix() {
  const raw = (process.env.STATIC_EDITOR_REDIS_PREFIX || DEFAULT_REDIS_PREFIX).trim();
  if (!raw) return DEFAULT_REDIS_PREFIX;
  return raw.endsWith(':') ? raw : `${raw}:`;
}

function createRedisClient() {
  const creds = getRedisCredentials();
  if (!creds) return null;
  const { Redis } = require('@upstash/redis');
  return new Redis({
    url: creds.url,
    token: creds.token,
  });
}

function isValidShareId(id) {
  return typeof id === 'string' && SHARE_ID_PATTERN.test(id);
}

function shareStorageKey(shortId) {
  return `${getRedisPrefix()}share:${shortId}`;
}

function shareRateLimitKey(ip) {
  return `${getRedisPrefix()}ratelimit:share:${ip}`;
}

function mobilePreviewPrefix() {
  return `${getRedisPrefix()}mbprev:`;
}

module.exports = {
  DEFAULT_REDIS_PREFIX,
  SHARE_ID_PATTERN,
  getRedisCredentials,
  getRedisPrefix,
  createRedisClient,
  isValidShareId,
  shareStorageKey,
  shareRateLimitKey,
  mobilePreviewPrefix,
};
