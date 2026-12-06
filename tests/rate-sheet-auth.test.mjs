import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Load the dependency-free edge module without changing the site's module type.
const source = await readFile(new URL('../netlify/edge-functions/rate-sheet-auth.js', import.meta.url), 'utf8');
const { default: handler } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const PASSWORD = 'test-only-long-shared-password';
let password = PASSWORD;
globalThis.Netlify = { env: { get: () => password } };
let served = 0;
const context = { next: async () => { served++; return new Response('PRIVATE PRICING'); } };
const get = (path = '/rate-sheet/', cookie = '') => handler(new Request(`https://example.com${path}`, { headers: { cookie } }), context);
const post = (value, origin = 'https://example.com') => handler(new Request('https://example.com/rate-sheet/', {
  method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ password: value }),
}), context);

test('shared-password protection', async (t) => {
  await t.test('all URL variants stay locked before login', async () => {
    for (const path of ['/rate-sheet', '/rate-sheet/', '/rate-sheet/index.html']) {
      const response = await get(path);
      assert.match(await response.text(), /type="password"/);
      assert.match(response.headers.get('cache-control'), /no-store/);
    }
    assert.equal(served, 0);
  });
  await t.test('missing or short configuration fails closed', async () => {
    for (const value of [undefined, 'short']) {
      password = value;
      assert.equal((await get()).status, 503);
    }
    password = PASSWORD;
    assert.equal(served, 0);
  });
  await t.test('wrong password and cross-origin login are rejected', async () => {
    const wrong = await post('incorrect');
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get('set-cookie'), null);
    assert.equal((await post(PASSWORD, 'https://other.example')).status, 403);
    assert.equal(served, 0);
  });
  let cookie;
  await t.test('correct password gets a secure cookie and access', async () => {
    const response = await post(PASSWORD);
    assert.equal(response.status, 303);
    const setCookie = response.headers.get('set-cookie');
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=86400']) assert.ok(setCookie.includes(flag));
    cookie = setCookie.split(';')[0];
    const protectedPage = await get('/rate-sheet/', cookie);
    assert.equal(await protectedPage.text(), 'PRIVATE PRICING');
    assert.match(protectedPage.headers.get('cache-control'), /no-store/);
  });
  await t.test('forged, expired, and password-rotation sessions are blocked', async () => {
    const before = served;
    for (const invalid of ['rate_sheet_access=true', `${cookie.slice(0, -1)}x`, `rate_sheet_access=1000000000.${'0'.repeat(64)}`]) {
      assert.match(await (await get('/rate-sheet/', invalid)).text(), /type="password"/);
    }
    password = 'a-different-long-shared-password';
    assert.match(await (await get('/rate-sheet/', cookie)).text(), /type="password"/);
    password = PASSWORD;
    assert.equal(served, before);
  });
});
