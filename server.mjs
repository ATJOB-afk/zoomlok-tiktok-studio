#!/usr/bin/env node
/**
 * ZoomLok Studio — Local Production OAuth & TikTok Open API v2 Bridge
 *
 * Keeps TIKTOK_CLIENT_SECRET strictly server-side (never exposed to browser JS),
 * serves the ZoomLok Studio web UI locally on http://127.0.0.1:8787,
 * handles TikTok Login Kit OAuth 2.0 (Web HTTPS redirect + Desktop PKCE),
 * Display API (user.info.basic, video.list), and Content Posting API v2
 * (creator_info/query, Direct Post, Inbox Draft, chunked FILE_UPLOAD, status/fetch).
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_REDIRECT_URI = 'https://atjob-afk.github.io/zoomlok-tiktok-studio/callback.html';
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';

const LOCAL_SECRETS_DIR = path.join(__dirname, '.secrets');
const LOCAL_TOKENS_PATH = path.join(LOCAL_SECRETS_DIR, 'tokens.json');
const ZOMLOK_ROOT = path.resolve(__dirname, '..', 'CutVideo', 'ZoomLok');
const ZOMLOK_ENV_PATH = path.join(ZOMLOK_ROOT, '.env');
const ZOMLOK_TOKENS_PATH = path.join(ZOMLOK_ROOT, '.secrets', 'tokens.json');

const ALLOWED_ORIGINS = new Set([
  'https://atjob-afk.github.io',
  `http://127.0.0.1:${PORT}`,
  `http://localhost:${PORT}`,
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
};

// In-memory CSRF state & optional PKCE verifier store (TTL 15 min)
const pendingOAuthStates = new Map();

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

// Load local .env first, then inherit from ZoomLok/.env if present
loadEnvFile(path.join(__dirname, '.env'));
loadEnvFile(ZOMLOK_ENV_PATH);

function getTikTokConfig() {
  const clientKey = process.env.TIKTOK_CLIENT_KEY || '';
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET || '';
  const redirectUri = process.env.TIKTOK_REDIRECT_URI || DEFAULT_REDIRECT_URI;
  const auditApproved = process.env.TIKTOK_AUDIT_APPROVED === 'true';
  return {
    clientKey,
    clientSecret,
    redirectUri,
    auditApproved,
    configured: Boolean(clientKey && clientSecret),
  };
}

function isLoopbackRedirect(uri) {
  return uri.startsWith('http://localhost') || uri.startsWith('http://127.0.0.1');
}

function readTokenStore(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return {};
  }
}

function writeTokenStore(filePath, data) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore on platforms without POSIX chmod
  }
}

function loadTikTokToken() {
  const localStore = readTokenStore(LOCAL_TOKENS_PATH);
  if (localStore.tiktok?.accessToken) return localStore.tiktok;
  if (fs.existsSync(ZOMLOK_TOKENS_PATH)) {
    const zoomLokStore = readTokenStore(ZOMLOK_TOKENS_PATH);
    if (zoomLokStore.tiktok?.accessToken) return zoomLokStore.tiktok;
  }
  return null;
}

function saveTikTokToken(tiktokObj) {
  const localStore = readTokenStore(LOCAL_TOKENS_PATH);
  localStore.tiktok = tiktokObj;
  writeTokenStore(LOCAL_TOKENS_PATH, localStore);

  // Mirror into ZoomLok/.secrets/tokens.json if the sibling ZoomLok workspace exists
  if (fs.existsSync(ZOMLOK_ROOT)) {
    const zoomLokStore = readTokenStore(ZOMLOK_TOKENS_PATH);
    zoomLokStore.tiktok = tiktokObj;
    writeTokenStore(ZOMLOK_TOKENS_PATH, zoomLokStore);
  }
}

function clearTikTokToken() {
  const localStore = readTokenStore(LOCAL_TOKENS_PATH);
  delete localStore.tiktok;
  writeTokenStore(LOCAL_TOKENS_PATH, localStore);

  if (fs.existsSync(ZOMLOK_TOKENS_PATH)) {
    const zoomLokStore = readTokenStore(ZOMLOK_TOKENS_PATH);
    delete zoomLokStore.tiktok;
    writeTokenStore(ZOMLOK_TOKENS_PATH, zoomLokStore);
  }
}

async function ensureFreshAccessToken() {
  const cfg = getTikTokConfig();
  const tok = loadTikTokToken();
  if (!tok?.accessToken) {
    throw new Error('Not connected to TikTok. Click "Continue with TikTok" first.');
  }
  // Refresh if expiring within 5 minutes
  if (tok.expiresAt && Date.now() < tok.expiresAt - 5 * 60 * 1000) {
    return tok.accessToken;
  }
  if (!tok.refreshToken || !cfg.configured) {
    return tok.accessToken;
  }

  const res = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: cfg.clientKey,
      client_secret: cfg.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: tok.refreshToken,
    }),
  });
  const json = await res.json();
  if (!res.ok || json.error || !json.access_token) {
    throw new Error(`TikTok token refresh failed: ${json.error_description || json.error || res.status}`);
  }

  const updated = {
    ...tok,
    openId: json.open_id || tok.openId,
    accessToken: json.access_token,
    refreshToken: json.refresh_token || tok.refreshToken,
    expiresAt: Date.now() + Number(json.expires_in ?? 86400) * 1000,
    refreshExpiresAt: json.refresh_expires_in
      ? Date.now() + Number(json.refresh_expires_in) * 1000
      : tok.refreshExpiresAt,
    scope: json.scope || tok.scope,
    updatedAt: new Date().toISOString(),
  };
  saveTikTokToken(updated);
  return updated.accessToken;
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-ZoomLok-Meta');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
}

function sendJson(req, res, statusCode, payload) {
  setCorsHeaders(req, res);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function readBodyBuffer(req, maxBytes = 512 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error(`Payload exceeds limit (${Math.round(maxBytes / (1024 * 1024))} MB)`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBodyBuffer(req, 2 * 1024 * 1024);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

function computeTikTokChunks(videoSize) {
  const MIN_CHUNK = 5 * 1024 * 1024;
  const MAX_SINGLE = 64 * 1024 * 1024;
  const DEFAULT_MULTI = 10 * 1024 * 1024;

  if (videoSize <= MAX_SINGLE) {
    return { chunkSize: videoSize, totalChunkCount: 1 };
  }
  const chunkSize = Math.max(MIN_CHUNK, DEFAULT_MULTI);
  const totalChunkCount = Math.floor(videoSize / chunkSize);
  return { chunkSize, totalChunkCount };
}

async function uploadBufferToTikTok(uploadUrl, videoBuffer, contentType = 'video/mp4') {
  const videoSize = videoBuffer.length;
  const { chunkSize, totalChunkCount } = computeTikTokChunks(videoSize);

  for (let i = 0; i < totalChunkCount; i++) {
    const start = i * chunkSize;
    const isLast = i === totalChunkCount - 1;
    const end = isLast ? videoSize - 1 : start + chunkSize - 1;
    const slice = videoBuffer.subarray(start, end + 1);

    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(slice.length),
        'Content-Range': `bytes ${start}-${end}/${videoSize}`,
      },
      body: slice,
    });

    if (!putRes.ok && putRes.status !== 201 && putRes.status !== 206) {
      const errText = await putRes.text();
      throw new Error(`Chunk ${i + 1}/${totalChunkCount} upload failed (HTTP ${putRes.status}): ${errText}`);
    }
  }
}

async function exchangeAuthCode({ code, state, redirectUriOverride }) {
  const cfg = getTikTokConfig();
  if (!cfg.configured) {
    throw new Error('Missing TIKTOK_CLIENT_KEY or TIKTOK_CLIENT_SECRET in .env');
  }
  if (!code) {
    throw new Error('Missing authorization code');
  }

  let savedState = null;
  if (state && pendingOAuthStates.has(state)) {
    savedState = pendingOAuthStates.get(state);
    pendingOAuthStates.delete(state);
  }

  const effectiveRedirectUri = savedState?.redirectUri || redirectUriOverride || cfg.redirectUri;
  const params = new URLSearchParams({
    client_key: cfg.clientKey,
    client_secret: cfg.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: effectiveRedirectUri,
  });

  if (savedState?.codeVerifier) {
    params.set('code_verifier', savedState.codeVerifier);
  }

  const tokenRes = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
  });
  const tokenJson = await tokenRes.json();
  if (!tokenRes.ok || tokenJson.error || !tokenJson.access_token) {
    throw new Error(`TikTok token exchange failed: ${tokenJson.error_description || tokenJson.error || JSON.stringify(tokenJson)}`);
  }

  const saved = {
    openId: tokenJson.open_id,
    accessToken: tokenJson.access_token,
    refreshToken: tokenJson.refresh_token,
    expiresAt: Date.now() + Number(tokenJson.expires_in ?? 86400) * 1000,
    refreshExpiresAt: Date.now() + Number(tokenJson.refresh_expires_in ?? 31536000) * 1000,
    scope: tokenJson.scope,
    auditApproved: cfg.auditApproved,
    updatedAt: new Date().toISOString(),
  };
  saveTikTokToken(saved);
  return saved;
}

function serveStaticFile(req, res, pathname) {
  let cleanPath = pathname === '/' ? '/index.html' : pathname;
  try {
    cleanPath = decodeURIComponent(cleanPath);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  // Block path traversal & sensitive dotfiles
  const resolved = path.resolve(__dirname, '.' + cleanPath);
  const rel = path.relative(__dirname, resolved);
  if (
    rel.startsWith('..') ||
    path.isAbsolute(rel) ||
    rel.startsWith('.env') ||
    rel.startsWith('.secrets') ||
    rel.startsWith('.git')
  ) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime });
  fs.createReadStream(resolved).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const { pathname } = url;

  if (req.method === 'OPTIONS') {
    setCorsHeaders(req, res);
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    // 1. Health check
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(req, res, 200, { ok: true, service: 'zoomlok-tiktok-studio', port: PORT });
    }

    // 2. Public-safe config & connection status (NEVER returns client_secret or raw access token)
    if (req.method === 'GET' && pathname === '/api/config') {
      const cfg = getTikTokConfig();
      const tok = loadTikTokToken();
      return sendJson(req, res, 200, {
        configured: cfg.configured,
        connected: Boolean(tok?.accessToken),
        redirectUri: cfg.redirectUri,
        auditApproved: cfg.auditApproved,
        scope: tok?.scope || '',
        openIdPreview: tok?.openId ? `${tok.openId.slice(0, 8)}...` : null,
        updatedAt: tok?.updatedAt || null,
      });
    }

    // 3. Build TikTok Login Kit OAuth 2.0 Authorization URL
    if (req.method === 'GET' && pathname === '/api/auth/url') {
      const cfg = getTikTokConfig();
      if (!cfg.configured) {
        return sendJson(req, res, 400, {
          error: 'Missing TIKTOK_CLIENT_KEY or TIKTOK_CLIENT_SECRET in .env (or ../CutVideo/ZoomLok/.env).',
        });
      }

      const state = crypto.randomBytes(16).toString('hex');
      const scopes = (process.env.TIKTOK_SCOPES || 'user.info.basic,video.list,video.upload,video.publish')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const query = new URLSearchParams({
        client_key: cfg.clientKey,
        scope: scopes.join(','),
        response_type: 'code',
        redirect_uri: cfg.redirectUri,
        state,
      });

      let codeVerifier = null;
      // TikTok Login Kit for Desktop (loopback redirect) requires PKCE with hex-encoded SHA256
      if (isLoopbackRedirect(cfg.redirectUri)) {
        codeVerifier = crypto.randomBytes(32).toString('hex');
        const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('hex');
        query.set('code_challenge', codeChallenge);
        query.set('code_challenge_method', 'S256');
      }

      pendingOAuthStates.set(state, {
        redirectUri: cfg.redirectUri,
        codeVerifier,
        createdAt: Date.now(),
      });

      // Prune stale states older than 15 minutes
      const cutoff = Date.now() - 15 * 60 * 1000;
      for (const [k, v] of pendingOAuthStates.entries()) {
        if (v.createdAt < cutoff) pendingOAuthStates.delete(k);
      }

      const authUrl = `https://www.tiktok.com/v2/auth/authorize/?${query.toString()}`;
      return sendJson(req, res, 200, { authUrl, redirectUri: cfg.redirectUri, scopes });
    }

    // 4a. Direct GET callback (when using localhost Desktop redirect URI)
    if (req.method === 'GET' && (pathname === '/api/oauth/callback' || pathname === '/callback')) {
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const err = url.searchParams.get('error');
      if (err) {
        res.writeHead(302, { Location: `/studio.html?error=${encodeURIComponent(err)}` });
        res.end();
        return;
      }
      await exchangeAuthCode({ code, state, redirectUriOverride: `${url.origin}${pathname}` });
      res.writeHead(302, { Location: '/studio.html?connected=1' });
      res.end();
      return;
    }

    // 4b. POST exchange (invoked automatically by https://atjob-afk.github.io/zoomlok-tiktok-studio/callback.html)
    if (req.method === 'POST' && pathname === '/api/oauth/exchange') {
      const body = await readJsonBody(req);
      const saved = await exchangeAuthCode({
        code: body.code,
        state: body.state,
        redirectUriOverride: body.redirect_uri,
      });
      return sendJson(req, res, 200, {
        ok: true,
        openIdPreview: `${String(saved.openId || '').slice(0, 8)}...`,
        scope: saved.scope,
      });
    }

    // 5. Disconnect & revoke OAuth token
    if (req.method === 'POST' && pathname === '/api/disconnect') {
      const cfg = getTikTokConfig();
      const tok = loadTikTokToken();
      if (tok?.accessToken && cfg.configured) {
        try {
          await fetch('https://open.tiktokapis.com/v2/oauth/revoke/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              client_key: cfg.clientKey,
              client_secret: cfg.clientSecret,
              token: tok.accessToken,
            }),
          });
        } catch {
          // Always clear local token even if upstream revoke times out
        }
      }
      clearTikTokToken();
      return sendJson(req, res, 200, { ok: true });
    }

    // 6. Query live Creator Info (/v2/post/publish/creator_info/query/)
    if (req.method === 'GET' && pathname === '/api/creator-info') {
      const accessToken = await ensureFreshAccessToken();
      const apiRes = await fetch('https://open.tiktokapis.com/v2/post/publish/creator_info/query/', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: '{}',
      });
      const apiJson = await apiRes.json();
      const errCode = apiJson?.error?.code;
      if (!apiRes.ok || (errCode && errCode !== 'ok')) {
        const isLimit = errCode === 'spam_risk_too_many_posts' || errCode === 'spam_risk_user_banned_from_posting';
        return sendJson(req, res, isLimit ? 200 : 400, {
          can_post: !isLimit,
          data: apiJson.data || {},
          error: isLimit ? null : (apiJson?.error?.message || errCode || 'creator_info_failed'),
        });
      }
      return sendJson(req, res, 200, { can_post: true, data: apiJson.data });
    }

    // 7. Display API — User Info + Video List (/v2/user/info/ & /v2/video/list/)
    if (req.method === 'GET' && pathname === '/api/videos') {
      const accessToken = await ensureFreshAccessToken();
      const userRes = await fetch(
        'https://open.tiktokapis.com/v2/user/info/?fields=open_id,avatar_url,display_name',
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      const userJson = await userRes.json();

      const listRes = await fetch(
        'https://open.tiktokapis.com/v2/video/list/?fields=id,title,video_description,duration,cover_image_url,share_url,create_time,like_count,comment_count,share_count,view_count',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ max_count: 20 }),
        }
      );
      const listJson = await listRes.json();
      if (!listRes.ok || (listJson?.error?.code && listJson.error.code !== 'ok')) {
        return sendJson(req, res, 400, {
          error: listJson?.error?.message || listJson?.error?.code || 'video_list_failed',
        });
      }
      return sendJson(req, res, 200, {
        user: userJson?.data?.user || {},
        videos: listJson?.data?.videos || [],
      });
    }

    // 8. Content Posting API — Direct Post (/v2/post/publish/video/init/) & Inbox Draft (/v2/post/publish/inbox/video/init/)
    if (req.method === 'POST' && (pathname === '/api/publish/direct' || pathname === '/api/publish/inbox')) {
      const isDirect = pathname === '/api/publish/direct';
      const accessToken = await ensureFreshAccessToken();
      const rawMetaHeader = req.headers['x-zoomlok-meta'] || '{}';
      const meta = JSON.parse(decodeURIComponent(String(rawMetaHeader)));
      const contentType = String(req.headers['content-type'] || 'video/mp4').split(';')[0];

      if (isDirect) {
        if (!meta.privacy_level) {
          return sendJson(req, res, 400, { error: 'Privacy level must be manually selected before Direct Post.' });
        }
        if (meta.brand_content_toggle && meta.privacy_level === 'SELF_ONLY') {
          return sendJson(req, res, 400, { error: 'Branded content visibility cannot be set to private.' });
        }
      }

      const videoBuffer = await readBodyBuffer(req);
      if (!videoBuffer.length) {
        return sendJson(req, res, 400, { error: 'Empty video file payload.' });
      }

      const videoSize = videoBuffer.length;
      const { chunkSize, totalChunkCount } = computeTikTokChunks(videoSize);

      const endpoint = isDirect
        ? 'https://open.tiktokapis.com/v2/post/publish/video/init/'
        : 'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/';

      const initPayload = isDirect
        ? {
            post_info: {
              title: String(meta.title || '').slice(0, 2200),
              privacy_level: meta.privacy_level,
              disable_comment: Boolean(meta.disable_comment),
              disable_duet: Boolean(meta.disable_duet),
              disable_stitch: Boolean(meta.disable_stitch),
              brand_organic_toggle: Boolean(meta.brand_organic_toggle),
              brand_content_toggle: Boolean(meta.brand_content_toggle),
              is_aigc: Boolean(meta.is_aigc),
            },
            source_info: {
              source: 'FILE_UPLOAD',
              video_size: videoSize,
              chunk_size: chunkSize,
              total_chunk_count: totalChunkCount,
            },
          }
        : {
            source_info: {
              source: 'FILE_UPLOAD',
              video_size: videoSize,
              chunk_size: chunkSize,
              total_chunk_count: totalChunkCount,
            },
          };

      const initRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify(initPayload),
      });
      const initJson = await initRes.json();
      if (!initRes.ok || (initJson?.error?.code && initJson.error.code !== 'ok')) {
        return sendJson(req, res, 400, {
          error: initJson?.error?.message || initJson?.error?.code || JSON.stringify(initJson),
        });
      }

      const { publish_id: publishId, upload_url: uploadUrl } = initJson.data || {};
      if (!publishId || !uploadUrl) {
        return sendJson(req, res, 502, { error: 'TikTok init did not return publish_id/upload_url.' });
      }

      await uploadBufferToTikTok(uploadUrl, videoBuffer, contentType);
      return sendJson(req, res, 200, { ok: true, publish_id: publishId, mode: isDirect ? 'direct' : 'inbox' });
    }

    // 9. Poll Publish Status (/v2/post/publish/status/fetch/)
    if (req.method === 'GET' && pathname === '/api/publish/status') {
      const publishId = url.searchParams.get('publish_id');
      if (!publishId) {
        return sendJson(req, res, 400, { error: 'Missing publish_id query parameter.' });
      }
      const accessToken = await ensureFreshAccessToken();
      const statusRes = await fetch('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify({ publish_id: publishId }),
      });
      const statusJson = await statusRes.json();
      if (!statusRes.ok || (statusJson?.error?.code && statusJson.error.code !== 'ok')) {
        return sendJson(req, res, 400, {
          error: statusJson?.error?.message || statusJson?.error?.code || 'status_fetch_failed',
        });
      }
      return sendJson(req, res, 200, { ok: true, data: statusJson.data });
    }

    // Static web app files
    if (req.method === 'GET') {
      return serveStaticFile(req, res, pathname);
    }

    res.writeHead(405);
    res.end('Method Not Allowed');
  } catch (err) {
    sendJson(req, res, 500, { error: err?.message || 'Internal Server Error' });
  }
});

server.listen(PORT, HOST, () => {
  const cfg = getTikTokConfig();
  console.log(`\nZoomLok Studio (TikTok Production Bridge) running at http://${HOST}:${PORT}/studio.html`);
  console.log(`- Configured credentials : ${cfg.configured ? 'YES' : 'NO (set TIKTOK_CLIENT_KEY & TIKTOK_CLIENT_SECRET in .env)'}`);
  console.log(`- OAuth Redirect URI     : ${cfg.redirectUri}`);
  console.log(`- Connected TikTok token : ${loadTikTokToken()?.accessToken ? 'YES' : 'NO'}\n`);
});
