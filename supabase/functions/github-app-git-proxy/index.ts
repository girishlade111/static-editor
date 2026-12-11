/**
 * Supabase Edge Function: github-app-git-proxy (Standalone Static Editor)
 *
 * Implements:
 * - Server-mediated GitHub Git Data API proxy for authenticated users
 * - Strict api.github.com target and allowlisted route/method rules
 * - Automatic CAS-leased token refresh using AES-256-GCM encrypted credentials
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';

interface EnvConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  githubAppClientId: string;
  githubAppClientSecret: string;
  githubAppEncryptionKey: string;
}

const getEnv = (): EnvConfig => ({
  supabaseUrl: Deno.env.get('SUPABASE_URL') || '',
  supabaseAnonKey: Deno.env.get('SUPABASE_ANON_KEY') || '',
  supabaseServiceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
  githubAppClientId: Deno.env.get('GITHUB_APP_CLIENT_ID') || '',
  githubAppClientSecret: Deno.env.get('GITHUB_APP_CLIENT_SECRET') || '',
  githubAppEncryptionKey: Deno.env.get('GITHUB_APP_ENCRYPTION_KEY') ?? '',
});

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
};

export function parseEncryptionKey(secretKey: string): Uint8Array {
  const trimmed = secretKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      bytes[i] = parseInt(trimmed.substring(i * 2, i * 2 + 2), 16);
    }
    return bytes;
  }
  if (/^[A-Za-z0-9+/]{43}=$/.test(trimmed)) {
    const decoded = atob(trimmed);
    if (decoded.length === 32 && btoa(decoded) === trimmed) {
      return Uint8Array.from(decoded, (c) => c.charCodeAt(0));
    }
  }
  const raw = new TextEncoder().encode(trimmed);
  // eslint-disable-next-line no-control-regex -- control characters are explicitly rejected
  if (raw.length === 32 && !/[\u0000-\u001f\u007f]/.test(trimmed)) return raw;
  throw new Error('Invalid GitHub App encryption configuration');
}

async function decryptToken(ciphertext: string, secretKey: string): Promise<string> {
  const keyData = parseEncryptionKey(secretKey);
  const cryptoKey = await crypto.subtle.importKey('raw', keyData, { name: 'AES-GCM' }, false, ['decrypt']);

  const combined = Uint8Array.from(atob(ciphertext), (c) => c.charCodeAt(0));
  const iv = combined.slice(0, 12);
  const data = combined.slice(12);

  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, data);
  return new TextDecoder().decode(decrypted);
}

async function encryptToken(plaintext: string, secretKey: string): Promise<string> {
  const keyData = parseEncryptionKey(secretKey);
  const cryptoKey = await crypto.subtle.importKey('raw', keyData, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    new TextEncoder().encode(plaintext),
  );

  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(encrypted), iv.length);
  return btoa(String.fromCharCode(...combined));
}

interface RouteRule {
  pattern: RegExp;
  allowedMethods: string[];
}

const ROUTE_RULES: RouteRule[] = [
  { pattern: /^\/user$/, allowedMethods: ['GET'] },
  { pattern: /^\/user\/repos(\?.*)?$/, allowedMethods: ['GET'] },
  { pattern: /^\/user\/installations(\?.*)?$/, allowedMethods: ['GET'] },
  { pattern: /^\/user\/installations\/\d+\/repositories(\?.*)?$/, allowedMethods: ['GET'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/, allowedMethods: ['GET'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/ref\/heads\/[a-zA-Z0-9._/-]+(\?.*)?$/, allowedMethods: ['GET', 'PATCH'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/refs(\/heads\/[a-zA-Z0-9._/-]+)?(\?.*)?$/, allowedMethods: ['GET', 'POST'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/commits\/[0-9a-fA-F]{40}$/, allowedMethods: ['GET'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/commits$/, allowedMethods: ['POST'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/commits(\?.*)?$/, allowedMethods: ['GET'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/trees(\/[0-9a-fA-F]{40})?(\?.*)?$/, allowedMethods: ['GET', 'POST'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/blobs(\/[0-9a-fA-F]{40})?$/, allowedMethods: ['GET', 'POST'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/pulls(\?.*)?$/, allowedMethods: ['GET', 'POST'] },
];

const MAX_BODY_BYTES = 25 * 1024 * 1024;

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Unauthorized: missing authorization header' }), {
      status: 401,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  const env = getEnv();
  try {
    parseEncryptionKey(env.githubAppEncryptionKey);
  } catch {
    return new Response(JSON.stringify({ error: 'GitHub App encryption is not configured' }), {
      status: 503,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  const serviceClient = createClient(env.supabaseUrl, env.supabaseServiceRoleKey);
  const userClient = createClient(env.supabaseUrl, env.supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: userError } = await userClient.auth.getUser();
  if (userError || !user) {
    return new Response(JSON.stringify({ error: 'Unauthorized: invalid or expired session' }), {
      status: 401,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  const { data: authRecord, error: recordError } = await serviceClient
    .from('github_app_authorizations')
    .select('*')
    .eq('user_id', user.id)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (recordError || !authRecord) {
    return new Response(JSON.stringify({ error: 'No active GitHub App authorization found for this user' }), {
      status: 403,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  let accessToken = '';
  try {
    accessToken = await decryptToken(authRecord.access_token_encrypted, env.githubAppEncryptionKey);
  } catch {
    return new Response(JSON.stringify({ error: 'Failed to decrypt access token' }), {
      status: 500,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  const expiresAt = new Date(authRecord.token_expires_at).getTime();
  if (expiresAt - Date.now() < 2 * 60 * 1000 && authRecord.refresh_token_encrypted) {
    const nowIso = new Date().toISOString();
    const leaseUntil = new Date(Date.now() + 30000).toISOString();

    const { data: leaseAcquired } = await serviceClient
      .from('github_app_authorizations')
      .update({ refreshing_until: leaseUntil })
      .eq('id', authRecord.id)
      .or(`refreshing_until.is.null,refreshing_until.lt.${nowIso}`)
      .select('id')
      .maybeSingle();

    if (leaseAcquired) {
      try {
        const refreshToken = await decryptToken(authRecord.refresh_token_encrypted, env.githubAppEncryptionKey);
        const refreshRes = await fetch('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': 'Static-Editor-App',
          },
          body: JSON.stringify({
            client_id: env.githubAppClientId,
            client_secret: env.githubAppClientSecret,
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
          }),
        });

        const refreshData = await refreshRes.json();
        if (refreshRes.ok && refreshData.access_token) {
          accessToken = refreshData.access_token;
          const newRefreshToken = refreshData.refresh_token || refreshToken;
          const expiresIn = refreshData.expires_in || 28800;

          const newAccessEncrypted = await encryptToken(accessToken, env.githubAppEncryptionKey);
          const newRefreshEncrypted = await encryptToken(newRefreshToken, env.githubAppEncryptionKey);
          const newExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

          await serviceClient
            .from('github_app_authorizations')
            .update({
              access_token_encrypted: newAccessEncrypted,
              refresh_token_encrypted: newRefreshEncrypted,
              token_expires_at: newExpiresAt,
              refreshing_until: null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', authRecord.id);
        } else {
          await serviceClient
            .from('github_app_authorizations')
            .update({ refreshing_until: null })
            .eq('id', authRecord.id);
        }
      } catch {
        await serviceClient
          .from('github_app_authorizations')
          .update({ refreshing_until: null })
          .eq('id', authRecord.id);
      }
    } else {
      for (let attempt = 0; attempt < 5; attempt++) {
        await new Promise((res) => setTimeout(res, 800));
        const { data: updatedRecord } = await serviceClient
          .from('github_app_authorizations')
          .select('access_token_encrypted, token_expires_at, refreshing_until')
          .eq('id', authRecord.id)
          .maybeSingle();

        if (updatedRecord) {
          const updatedExpiresAt = new Date(updatedRecord.token_expires_at).getTime();
          if (updatedExpiresAt - Date.now() > 2 * 60 * 1000) {
            try {
              accessToken = await decryptToken(updatedRecord.access_token_encrypted, env.githubAppEncryptionKey);
              break;
            } catch {
              // fallback to existing token
            }
          }
          if (!updatedRecord.refreshing_until) {
            break;
          }
        }
      }
    }
  }

  const url = new URL(req.url);
  const pathParam = url.searchParams.get('path');
  if (!pathParam) {
    return new Response(JSON.stringify({ error: 'Missing path query parameter' }), {
      status: 400,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  if (
    pathParam.includes('..') ||
    pathParam.includes('\\') ||
    pathParam.includes('//') ||
    pathParam.toLowerCase().includes('%2e') ||
    pathParam.startsWith('http://') ||
    pathParam.startsWith('https://')
  ) {
    return new Response(JSON.stringify({ error: 'Malformed or traversed path parameter' }), {
      status: 400,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  const matchedRule = ROUTE_RULES.find((rule) => rule.pattern.test(pathParam));
  if (!matchedRule) {
    return new Response(JSON.stringify({ error: `Forbidden path: ${pathParam}` }), {
      status: 403,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  if (!matchedRule.allowedMethods.includes(req.method)) {
    return new Response(JSON.stringify({ error: `Method ${req.method} not allowed for path: ${pathParam}` }), {
      status: 405,
      headers: {
        ...CORS_HEADERS,
        Allow: matchedRule.allowedMethods.join(', '),
        'Content-Type': 'application/json',
      },
    });
  }

  const targetUrl = `https://api.github.com${pathParam}`;
  let body: string | null = null;
  if (['POST', 'PATCH'].includes(req.method)) {
    const contentLength = req.headers.get('content-length');
    if (contentLength && parseInt(contentLength, 10) > MAX_BODY_BYTES) {
      return new Response(JSON.stringify({ error: 'Payload Too Large: exceeds 25 MB limit' }), {
        status: 413,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }
    body = await req.text();
    if (body.length > MAX_BODY_BYTES) {
      return new Response(JSON.stringify({ error: 'Payload Too Large: exceeds 25 MB limit' }), {
        status: 413,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }
  }

  try {
    const upstreamRes = await fetch(targetUrl, {
      method: req.method,
      headers: {
        Accept: 'application/vnd.github.v3+json',
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'Static-Editor-App',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body || undefined,
      signal: AbortSignal.timeout(15000),
    });

    const responseText = await upstreamRes.text();
    const forwardHeaders: Record<string, string> = {
      ...CORS_HEADERS,
      'Content-Type': upstreamRes.headers.get('Content-Type') || 'application/json',
    };

    ['x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'x-ratelimit-used', 'x-ratelimit-resource'].forEach((h) => {
      const val = upstreamRes.headers.get(h);
      if (val) forwardHeaders[h] = val;
    });

    return new Response(responseText, {
      status: upstreamRes.status,
      headers: forwardHeaders,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isTimeout = message.toLowerCase().includes('timeout') || message.toLowerCase().includes('aborted');
    return new Response(JSON.stringify({ error: `GitHub upstream request failed: ${message}` }), {
      status: isTimeout ? 504 : 502,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }
});
