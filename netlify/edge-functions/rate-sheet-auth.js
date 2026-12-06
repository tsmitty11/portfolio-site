const COOKIE = 'rate_sheet_access';
const LIFETIME = 24 * 60 * 60;
const encoder = new TextEncoder();
const headers = {
  'Cache-Control': 'private, no-store',
  'Netlify-CDN-Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function reply(body, status = 200, extra = {}) {
  return new Response(body, { status, headers: { ...headers, ...extra } });
}

function form(error = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow"><title>Rate sheet — Tom Smith Design</title>
    <style>
      *{box-sizing:border-box}body{margin:0;color:#222;background:#fff;font:16px/1.6 system-ui,sans-serif}
      main{max-width:400px;margin:15vh auto;padding:24px}h1{font-size:28px;font-weight:600;letter-spacing:-.03em}
      p{color:#666}label{display:block;margin-bottom:8px}input,button{width:100%;padding:12px 16px;font:inherit;border:1px solid #ddd;border-radius:8px}
      button{margin-top:16px;background:#22333b;color:white;cursor:pointer}input:focus-visible,button:focus-visible{outline:2px solid #22333b;outline-offset:3px}
      .error{color:#a12424;font-size:14px}
    </style></head><body><main><h1>Rate sheet</h1>
    <p>Enter the shared password to view services and pricing.</p>
    <form method="post" action="/rate-sheet/">
      <label for="password">Password</label>
      <input type="password" id="password" name="password" autocomplete="current-password" required maxlength="256" ${error ? 'aria-describedby="error" aria-invalid="true"' : ''}>
      ${error ? `<p class="error" id="error" role="alert">${error}</p>` : ''}
      <button type="submit">View rate sheet</button>
    </form></main></body></html>`;
}

function login(error = '', status = 200) {
  return reply(form(error), status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
}

async function matchesPassword(candidate, password) {
  const digest = async (value) => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
  const [a, b] = await Promise.all([digest(candidate), digest(password)]);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

async function signingKey(password) {
  return crypto.subtle.importKey('raw', encoder.encode(password), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function validSession(token, password) {
  const match = /^(\d{10})\.([a-f0-9]{64})$/.exec(token || '');
  if (!match) return false;
  const expires = Number(match[1]);
  const now = Math.floor(Date.now() / 1000);
  if (expires <= now || expires > now + LIFETIME) return false;
  const signature = Uint8Array.from(match[2].match(/../g), (hex) => parseInt(hex, 16));
  return crypto.subtle.verify('HMAC', await signingKey(password), signature, encoder.encode(`rate-sheet:${expires}`));
}

export default async function handler(request, context) {
  const password = Netlify.env.get('RATE_SHEET_PASSWORD');
  // Never serve protected content if the secret is missing or too weak.
  if (!password || password.length < 16 || password.length > 256) {
    return reply('The rate sheet is temporarily unavailable. Please contact Tom for access.', 503);
  }
  const url = new URL(request.url);
  if (request.method === 'POST') {
    if (request.headers.get('origin') !== url.origin) return reply('Request not allowed.', 403);
    if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
      return reply('Unsupported form format.', 415);
    }
    if (Number(request.headers.get('content-length')) > 4096) return reply('Request too large.', 413);
    const body = await request.text();
    if (body.length > 4096) return reply('Request too large.', 413);
    const candidate = new URLSearchParams(body).get('password') || '';
    if (!(await matchesPassword(candidate, password))) return login('That password didn’t match. Please try again.', 401);
    const expires = Math.floor(Date.now() / 1000) + LIFETIME;
    const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(password), encoder.encode(`rate-sheet:${expires}`)));
    const token = `${expires}.${Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
    return reply(null, 303, {
      Location: '/rate-sheet/',
      'Set-Cookie': `${COOKIE}=${token}; Path=/rate-sheet; Max-Age=${LIFETIME}; HttpOnly; Secure; SameSite=Strict`,
    });
  }
  if (!['GET', 'HEAD'].includes(request.method)) return reply('Method not allowed.', 405, { Allow: 'GET, HEAD, POST' });
  const token = request.headers.get('cookie')?.split(';').map((cookie) => cookie.trim()).find((cookie) => cookie.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!(await validSession(token, password))) {
    const response = login();
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  const response = await context.next();
  const protectedHeaders = new Headers(response.headers);
  for (const [name, value] of Object.entries(headers)) protectedHeaders.set(name, value);
  return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers: protectedHeaders });
}
