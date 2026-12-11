/**
 * Supabase Edge Function: github-app-auth (Standalone Static Editor)
 *
 * Implements:
 * - PKCE S256 OAuth authorization with single-use atomic state
 * - Callback exchange, identity binding, and AES-256-GCM encrypted token storage
 * - Status check, refresh-token rotation with CAS lease, and disconnect revocation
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
  appOrigin: string;
}

const getEnv = (): EnvConfig => {
  const configuredOrigin =
    Deno.env.get('STATIC_EDITOR_APP_ORIGIN')?.trim() ||
    Deno.env.get('APP_ORIGIN')?.trim() ||
    '';

  return {
    supabaseUrl: Deno.env.get('SUPABASE_URL') || '',
    supabaseAnonKey: Deno.env.get('SUPABASE_ANON_KEY') || '',
    supabaseServiceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
    githubAppClientId: Deno.env.get('GITHUB_APP_CLIENT_ID') || '',
    githubAppClientSecret: Deno.env.get('GITHUB_APP_CLIENT_SECRET') || '',
    githubAppEncryptionKey: Deno.env.get('GITHUB_APP_ENCRYPTION_KEY') ?? '',
    appOrigin: configuredOrigin,
  };
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const DEFAULT_RETURN_PATH = '/projects';

function sanitizeReturnPath(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_RETURN_PATH;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.includes('..') || trimmed.includes('\\')) {
    return DEFAULT_RETURN_PATH;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return DEFAULT_RETURN_PATH;
  }
  if (trimmed === '/' || trimmed.startsWith('/projects') || trimmed.startsWith('/app')) {
    return trimmed;
  }
  return DEFAULT_RETURN_PATH;
}

/** Parse secretKey supporting 64-character hex, 44-character base64, or raw 32-byte string */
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

export async function encryptToken(plaintext: string, secretKey: string): Promise<string> {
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

export async function decryptToken(ciphertext: string, secretKey: string): Promise<string> {
  const keyData = parseEncryptionKey(secretKey);
  const cryptoKey = await crypto.subtle.importKey('raw', keyData, { name: 'AES-GCM' }, false, ['decrypt']);

  const combined = Uint8Array.from(atob(ciphertext), (c) => c.charCodeAt(0));
  const iv = combined.slice(0, 12);
  const data = combined.slice(12);

  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, data);
  return new TextDecoder().decode(decrypted);
}

export async function generateCodeChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function generateRandomString(length = 43): string {
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  return btoa(String.fromCharCode(...array))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
    .slice(0, length);
}

function redirectError(appOrigin: string, code: string): Response {
  const target = new URL(DEFAULT_RETURN_PATH, appOrigin);
  target.searchParams.set('github_error', code);
  return Response.redirect(target.toString(), 302);
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  const url = new URL(req.url);
  let action = url.searchParams.get('action') || url.pathname.split('/').pop();
  if ((!action || action === 'github-app-auth') && url.searchParams.has('code') && url.searchParams.has('state')) {
    action = 'callback';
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

  if (!env.appOrigin) {
    return new Response(JSON.stringify({ error: 'Standalone STATIC_EDITOR_APP_ORIGIN is not configured' }), {
      status: 503,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  const serviceClient = createClient(env.supabaseUrl, env.supabaseServiceRoleKey);

  try {
    if (action === 'start' && req.method === 'POST') {
      const authHeader = req.headers.get('Authorization');
      if (!authHeader) {
        return new Response(JSON.stringify({ error: 'Unauthorized: missing bearer token' }), {
          status: 401,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const userClient = createClient(env.supabaseUrl, env.supabaseAnonKey, {
        global: { headers: { Authorization: authHeader } },
      });
      const { data: { user }, error: userError } = await userClient.auth.getUser();
      if (userError || !user) {
        return new Response(JSON.stringify({ error: 'Unauthorized: invalid session' }), {
          status: 401,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const body = await req.json().catch(() => ({}));
      const returnPath = sanitizeReturnPath(body?.returnPath);

      const state = generateRandomString(32);
      const codeVerifier = generateRandomString(64);
      const codeChallenge = await generateCodeChallenge(codeVerifier);
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

      const { error: stateError } = await serviceClient.from('github_app_oauth_states').insert({
        state,
        user_id: user.id,
        code_verifier: codeVerifier,
        return_path: returnPath,
        expires_at: expiresAt,
      });

      if (stateError) {
        return new Response(JSON.stringify({ error: `Failed to initiate state: ${stateError.message}` }), {
          status: 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const callbackUrl = `${env.supabaseUrl}/functions/v1/github-app-auth?action=callback`;
      const authUrl = new URL('https://github.com/login/oauth/authorize');
      authUrl.searchParams.set('client_id', env.githubAppClientId);
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('redirect_uri', callbackUrl);

      return new Response(JSON.stringify({ url: authUrl.toString() }), {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    if (action === 'callback' && req.method === 'GET') {
      const state = url.searchParams.get('state');
      const code = url.searchParams.get('code');
      const errorParam = url.searchParams.get('error');

      if (errorParam) {
        const errorDesc = url.searchParams.get('error_description') || errorParam;
        return redirectError(env.appOrigin, errorDesc);
      }

      if (!state || !code) {
        return redirectError(env.appOrigin, 'missing_callback_params');
      }

      const { data: stateData, error: stateError } = await serviceClient
        .from('github_app_oauth_states')
        .delete()
        .eq('state', state)
        .select('*')
        .maybeSingle();

      if (stateError || !stateData) {
        return redirectError(env.appOrigin, 'invalid_or_replayed_state');
      }

      if (new Date(stateData.expires_at).getTime() < Date.now()) {
        return redirectError(env.appOrigin, 'expired_state');
      }

      const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'Static-Editor-App',
        },
        body: JSON.stringify({
          client_id: env.githubAppClientId,
          client_secret: env.githubAppClientSecret,
          code,
          code_verifier: stateData.code_verifier,
        }),
      });

      const tokenData = await tokenRes.json();
      if (!tokenRes.ok || tokenData.error) {
        const errMessage = tokenData.error_description || tokenData.error || 'Token exchange failed';
        return redirectError(env.appOrigin, errMessage);
      }

      const accessToken = tokenData.access_token;
      const refreshToken = tokenData.refresh_token || '';
      const expiresIn = tokenData.expires_in || 28800;
      const refreshTokenExpiresIn = tokenData.refresh_token_expires_in || 15811200;
      const scope = tokenData.scope || '';

      const userRes = await fetch('https://api.github.com/user', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': 'Static-Editor-App',
          Accept: 'application/vnd.github.v3+json',
        },
      });

      if (!userRes.ok) {
        return redirectError(env.appOrigin, 'failed_fetching_github_profile');
      }

      const ghUser = await userRes.json();
      const accessTokenEncrypted = await encryptToken(accessToken, env.githubAppEncryptionKey);
      const refreshTokenEncrypted = refreshToken
        ? await encryptToken(refreshToken, env.githubAppEncryptionKey)
        : '';

      const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
      const refreshTokenExpiresAt = refreshToken
        ? new Date(Date.now() + refreshTokenExpiresIn * 1000).toISOString()
        : null;

      const { error: upsertError } = await serviceClient.from('github_app_authorizations').upsert(
        {
          user_id: stateData.user_id,
          github_user_id: ghUser.id,
          github_username: ghUser.login,
          access_token_encrypted: accessTokenEncrypted,
          refresh_token_encrypted: refreshTokenEncrypted,
          token_expires_at: tokenExpiresAt,
          refresh_token_expires_at: refreshTokenExpiresAt,
          scope,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,github_user_id' },
      );

      if (upsertError) {
        console.error('[github-app-auth] Upsert error:', upsertError);
        return redirectError(env.appOrigin, 'database_save_failed');
      }

      const redirectPath = sanitizeReturnPath(stateData.return_path);
      const successUrl = new URL(redirectPath, env.appOrigin);
      successUrl.searchParams.set('github_connected', '1');
      successUrl.searchParams.set('github_user', ghUser.login);

      return Response.redirect(successUrl.toString(), 302);
    }

    if (action === 'status' && req.method === 'GET') {
      const authHeader = req.headers.get('Authorization');
      if (!authHeader) {
        return new Response(JSON.stringify({ isConnected: false, reason: 'unauthenticated' }), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const userClient = createClient(env.supabaseUrl, env.supabaseAnonKey, {
        global: { headers: { Authorization: authHeader } },
      });
      const { data: { user } } = await userClient.auth.getUser();
      if (!user) {
        return new Response(JSON.stringify({ isConnected: false, reason: 'unauthenticated' }), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const { data: authRecord } = await serviceClient
        .from('github_app_authorizations')
        .select('github_user_id, github_username, token_expires_at, scope, installation_id')
        .eq('user_id', user.id)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!authRecord) {
        return new Response(JSON.stringify({ isConnected: false }), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const isExpired = new Date(authRecord.token_expires_at).getTime() < Date.now();
      return new Response(
        JSON.stringify({
          isConnected: true,
          githubUserId: authRecord.github_user_id,
          githubUsername: authRecord.github_username,
          tokenExpiresAt: authRecord.token_expires_at,
          isExpired,
          scope: authRecord.scope,
          installationId: authRecord.installation_id,
        }),
        { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } },
      );
    }

    if (action === 'refresh' && req.method === 'POST') {
      const authHeader = req.headers.get('Authorization');
      if (!authHeader) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const userClient = createClient(env.supabaseUrl, env.supabaseAnonKey, {
        global: { headers: { Authorization: authHeader } },
      });
      const { data: { user } } = await userClient.auth.getUser();
      if (!user) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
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
        .single();

      if (recordError || !authRecord || !authRecord.refresh_token_encrypted) {
        return new Response(JSON.stringify({ error: 'No refreshable authorization found' }), {
          status: 404,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const nowIso = new Date().toISOString();
      const leaseUntil = new Date(Date.now() + 30000).toISOString();
      const { data: leaseAcquired } = await serviceClient
        .from('github_app_authorizations')
        .update({ refreshing_until: leaseUntil })
        .eq('id', authRecord.id)
        .or(`refreshing_until.is.null,refreshing_until.lt.${nowIso}`)
        .select('id')
        .maybeSingle();

      if (!leaseAcquired) {
        for (let attempt = 0; attempt < 5; attempt++) {
          await new Promise((res) => setTimeout(res, 800));
          const { data: updatedRecord } = await serviceClient
            .from('github_app_authorizations')
            .select('token_expires_at, refreshing_until')
            .eq('id', authRecord.id)
            .maybeSingle();

          if (updatedRecord && new Date(updatedRecord.token_expires_at).getTime() - Date.now() > 2 * 60 * 1000) {
            return new Response(
              JSON.stringify({ success: true, tokenExpiresAt: updatedRecord.token_expires_at }),
              { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } },
            );
          }
        }
        return new Response(JSON.stringify({ error: 'Concurrent refresh in progress, please retry' }), {
          status: 409,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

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
        if (!refreshRes.ok || refreshData.error) {
          await serviceClient
            .from('github_app_authorizations')
            .update({ refreshing_until: null })
            .eq('id', authRecord.id);
          return new Response(JSON.stringify({ error: refreshData.error_description || 'Refresh failed' }), {
            status: 400,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          });
        }

        const newAccessToken = refreshData.access_token;
        const newRefreshToken = refreshData.refresh_token || refreshToken;
        const expiresIn = refreshData.expires_in || 28800;

        const newAccessEncrypted = await encryptToken(newAccessToken, env.githubAppEncryptionKey);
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

        return new Response(
          JSON.stringify({ success: true, tokenExpiresAt: newExpiresAt }),
          { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } },
        );
      } catch (refreshErr) {
        await serviceClient
          .from('github_app_authorizations')
          .update({ refreshing_until: null })
          .eq('id', authRecord.id);
        throw refreshErr;
      }
    }

    if (action === 'disconnect' && req.method === 'POST') {
      const authHeader = req.headers.get('Authorization');
      if (!authHeader) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const userClient = createClient(env.supabaseUrl, env.supabaseAnonKey, {
        global: { headers: { Authorization: authHeader } },
      });
      const { data: { user } } = await userClient.auth.getUser();
      if (!user) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const { data: authRecord } = await serviceClient
        .from('github_app_authorizations')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (authRecord && env.githubAppClientId && env.githubAppClientSecret) {
        try {
          const token = await decryptToken(authRecord.access_token_encrypted, env.githubAppEncryptionKey);
          await fetch(`https://api.github.com/applications/${env.githubAppClientId}/grant`, {
            method: 'DELETE',
            headers: {
              Accept: 'application/vnd.github.v3+json',
              Authorization: `Basic ${btoa(`${env.githubAppClientId}:${env.githubAppClientSecret}`)}`,
              'Content-Type': 'application/json',
              'User-Agent': 'Static-Editor-App',
            },
            body: JSON.stringify({ access_token: token }),
          });
        } catch {
          // Continue deletion even if remote revocation fails
        }
      }

      await serviceClient.from('github_app_authorizations').delete().eq('user_id', user.id);

      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ error: 'Invalid action or method' }), {
      status: 404,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return new Response(JSON.stringify({ error: errorMsg }), {
      status: 500,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }
});
