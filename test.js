import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
process.env.PORT = '0';
process.env.YOUTUBE_API_KEY = 'test-key';

// A stand-in for YouTube: every search finds the same 30 good videos plus ones that must be filtered out.
const good = Array.from({ length: 30 }, (_, i) => ({ id: `good${i}`, title: `Mommy gives you head pats ${i} [F4M]`, channel: `c${i % 10}` }));
const bad = [
  { id: 'korean', title: '한국어 mommy asmr [F4M]' },
  { id: 'dubbed', title: 'Mommy comforts you [F4M]', lang: 'es' },
  { id: 'noembed', title: 'Mommy comforts you [F4M]', status: { embeddable: false } },
  { id: 'aged', title: 'Mommy comforts you [F4M]', details: { contentRating: { ytRating: 'ytAgeRestricted' } } },
  { id: 'short', title: 'Mommy comforts you [F4M]', details: { duration: 'PT45S' } },
];
const catalogue = [...good, ...bad];
const searches = [];
let quotaGone = false;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const { hostname, pathname, searchParams } = new URL(url);
  if (hostname !== 'www.googleapis.com') return realFetch(url, options);
  assert.equal(options.headers['X-Goog-Api-Key'], 'test-key');
  if (quotaGone) return Response.json({ error: { message: 'quotaExceeded' } }, { status: 403 });
  if (pathname.endsWith('/search')) {
    searches.push(searchParams.get('q'));
    return Response.json({ items: catalogue.map((v) => ({ id: { videoId: v.id } })) });
  }
  const ids = searchParams.get('id').split(',');
  return Response.json({
    items: catalogue.filter((v) => ids.includes(v.id)).map((v) => ({
      id: v.id,
      snippet: { title: v.title, description: 'come here, you', channelTitle: v.channel ?? 'x', channelId: v.channel ?? 'x', liveBroadcastContent: 'none', defaultAudioLanguage: v.lang },
      contentDetails: { duration: 'PT1H2M3S', ...v.details },
      status: { embeddable: true, privacyStatus: 'public', uploadStatus: 'processed', ...v.status },
    })),
  });
};

const { server } = await import('./server.js');
const { isMommyAsmr, choose } = await import('./discover.js');
await new Promise((resolve) => (server.listening ? resolve() : server.once('listening', resolve)));
test.after(() => server.close());

function browser() {
  let cookie = '';
  return async (path, body) => {
    const res = await fetch(`http://localhost:${server.address().port}/api/${path}`, {
      headers: { cookie, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { method: 'POST', body: JSON.stringify(body) }),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, ...(await res.json()) };
  };
}

test('keeps Mommy ASMR roleplays and drops everything else', () => {
  const yes = [
    'your dom girlfriend gives you a collar (and head pats) [F4M][sfx][sleepaid][pet play][gentle fdom]',
    'Obsessive Mommy Loves You Soooo Much [yandere] [F4M] [good boy]',
    'Possessive Girlfriend Teases You ASMR Roleplay',
    '[F4A] Your Mommy Has A Russian Accent',
    '𝓜𝓸𝓶𝓶𝔂 takes care of you [F4M]',
  ];
  const no = [
    '한국어 mommy asmr [F4M]', '[Korean ASMR] mommy comforts you [F4M]', 'Mommy cuida de ti [F4M] [Spanish]', 'Mamá mommy te cuida con amor [F4M] para dormir',
    'ASMR whispering in your ear for sleep', 'Mommy eating sounds ASMR roleplay for you', 'Girlfriend helps you study [F4M]',
    'Mommy takes care of you [F4M] [Age Regression]', 'Mommy and her toddler ASMR roleplay', 'Your boyfriend praises you, good girl [M4F] audio',
  ];
  for (const title of yes) assert.ok(isMommyAsmr({ title }), title);
  for (const title of no) assert.ok(!isMommyAsmr({ title }), title);
  assert.ok(!isMommyAsmr({ title: yes[1], audioLanguage: 'ko' }));
  assert.ok(isMommyAsmr({ title: yes[1], audioLanguage: 'en-US' }));
});

test('prefers creators you have not just heard', () => {
  const videos = [{ id: 1, channelId: 'a' }, { id: 2, channelId: 'b' }];
  for (let i = 0; i < 20; i++) assert.equal(choose(videos, ['a']).id, 2);
  assert.equal(choose([videos[0]], ['a']).id, 1);
});

test('searches live every time and never repeats or shows filtered videos', async () => {
  const me = browser();
  const before = searches.length;
  const seen = new Set();
  for (let i = 0; i < 30; i++) {
    const video = await me('next', {});
    assert.ok(video.id.startsWith('good'), video.id);
    assert.equal(video.duration, 3723);
    assert.ok(!seen.has(video.id), 'repeat');
    seen.add(video.id);
    await me('rate', { id: video.id, score: (i % 10) + 1 });
  }
  assert.equal(searches.length - before, 30);
  assert.ok(new Set(searches).size > 20);
  assert.equal((await me('next', {})).code, 'nothing'); // all rated, so nothing rather than a repeat
});

test('ratings can change, are validated, and belong to one person', async () => {
  const me = browser();
  const { id } = await me('next', {});
  for (const score of [0, 11, 5.5, '7', null]) assert.equal((await me('rate', { id, score })).status, 400);
  await me('rate', { id, score: 3 });
  assert.equal((await me('rate', { id, score: 9 })).ratings[0].score, 9);
  assert.equal((await me('me')).ratings.length, 1);
  assert.equal((await me('rate', { id: 'nope', score: 5 })).status, 404);
  const broken = await me('next', {});
  await me('broken', { id: broken.id });
  assert.equal((await me('me')).discoveries, 1);
});

test('a vote lands on the shared tier list, and every player adds to the same row', async () => {
  const tiersNow = async () => (await (await fetch(`http://localhost:${server.address().port}/api/tiers`)).json()).find((v) => v.id === 'good0');
  const before = (await tiersNow())?.votes ?? 0;
  await browser()('rate', { id: 'good0', score: 9 });
  await browser()('rate', { id: 'good0', score: 5 });
  const row = await tiersNow();
  assert.equal(row.votes, before + 2);
  assert.ok(row.score >= 1 && row.score <= 10);
});

test('a profile follows you to another browser and keeps guest ratings', async () => {
  const laptop = browser();
  const first = await laptop('next', {});
  await laptop('rate', { id: first.id, score: 8 });
  assert.equal((await laptop('register', { name: 'venny', password: 'headpats1' })).name, 'venny');

  const phone = browser();
  let other;
  do other = await phone('next', {}); while (other.id === first.id);
  await phone('rate', { id: other.id, score: 2 });
  assert.equal((await phone('register', { name: 'VENNY', password: 'headpats1' })).status, 409);
  assert.equal((await phone('login', { name: 'venny', password: 'wrong-one' })).status, 401);
  const merged = await phone('login', { name: 'venny', password: 'headpats1' });
  assert.deepEqual(new Set(merged.ratings.map((v) => v.id)), new Set([first.id, other.id]));
  assert.equal((await phone('logout', {})).ratings.length, 0);
  assert.equal((await laptop('me')).ratings.length, 2);
});

test('keeps going on earlier finds when the YouTube quota runs out', async () => {
  quotaGone = true;
  const me = browser();
  assert.ok((await me('next', {})).id.startsWith('good'));
  quotaGone = false;
});

test('serves only the public folder', async () => {
  const base = `http://localhost:${server.address().port}`;
  assert.equal((await fetch(base)).status, 200);
  for (const path of ['/server.js', '/..%2fserver.js', '/%2e%2e%2f.env', '/%']) assert.notEqual((await fetch(base + path)).status, 200, path);
});
