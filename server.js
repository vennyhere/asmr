import http from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import { randomBytes, createHash, createHmac, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { searchYouTube, choose } from './discover.js';

// Read here, not by npm start, because some hosts run server.js directly. Real environment variables win.
const ENV_FILE = path.join(import.meta.dirname, '.env');
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const PUBLIC = path.join(import.meta.dirname, 'public');
const YEAR = 365 * 86400;
const SEARCH_ATTEMPTS = 4;
// YouTube allows about 100 searches a day for the whole site, and one search finds many videos.
const SEARCH_EVERY = 20 * 60_000;
const LOW_POOL = 10; // search sooner when someone is running out of new videos
const QUOTA_PAUSE = 60 * 60_000;
const SHARE_CHANCE = 0.15; // how often NEXT serves a video someone else already rated
const hash = promisify(scrypt);

const db = new DatabaseSync(process.env.DB_PATH || 'data.db');
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE, password TEXT
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS videos (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, channel TEXT NOT NULL, channel_id TEXT NOT NULL,
    duration INTEGER NOT NULL, fetched_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS finds (
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    video_id TEXT NOT NULL REFERENCES videos,
    found_at INTEGER NOT NULL, broken INTEGER NOT NULL DEFAULT 0,
    score INTEGER CHECK (score BETWEEN 1 AND 10), rated_at INTEGER,
    PRIMARY KEY (user_id, video_id)
  );
  CREATE TABLE IF NOT EXISTS secret (value TEXT NOT NULL);
`);
// voter marks the ratings that earn points. Older databases don't have it, and all their ratings count.
if (!db.prepare('PRAGMA table_info(finds)').all().some((column) => column.name === 'voter')) {
  db.exec(`BEGIN;
    ALTER TABLE finds ADD COLUMN voter TEXT;
    UPDATE finds SET voter = 'user:' || user_id WHERE score IS NOT NULL;
    CREATE UNIQUE INDEX one_vote ON finds (video_id, voter);
    COMMIT;`);
}
db.prepare('INSERT INTO secret SELECT ? WHERE NOT EXISTS (SELECT 1 FROM secret)').run(randomBytes(32).toString('hex'));
const SECRET = db.prepare('SELECT value FROM secret').get().value;

const statements = {};
const sql = (text) => (statements[text] ??= db.prepare(text));

function transaction(work) {
  db.exec('BEGIN');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, { status, code });
  }
}

// ---- Who is this? Everyone gets a profile on first play; a name and password make it portable. ----

const sha = (token) => createHash('sha256').update(token).digest('hex');
const tokenOf = (req) => req.headers.cookie?.match(/(?:^|; )session=([\w-]+)/)?.[1];

function currentUser(req) {
  const token = tokenOf(req);
  return token && sql('SELECT users.* FROM sessions JOIN users ON users.id = user_id WHERE token = ?').get(sha(token));
}

function setCookie(req, res, token, maxAge = YEAR) {
  const secure = req.headers['x-forwarded-proto']?.startsWith('https') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
}

function startSession(req, res, userId) {
  const token = randomBytes(32).toString('base64url');
  sql('INSERT INTO sessions VALUES (?, ?)').run(sha(token), userId);
  setCookie(req, res, token);
}

function ensureUser(req, res) {
  const user = currentUser(req);
  if (user) return user;
  const id = Number(sql('INSERT INTO users (name) VALUES (NULL)').run().lastInsertRowid);
  startSession(req, res, id);
  return { id, name: null };
}

async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${(await hash(password, salt, 32)).toString('hex')}`;
}

function credentials({ name, password }) {
  if (typeof name !== 'string' || !/^[\w.-]{3,20}$/.test(name)) {
    throw new HttpError(400, 'bad_name', 'Names are 3 to 20 letters, numbers, dots or dashes.');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw new HttpError(400, 'bad_password', 'Passwords need at least 8 characters.');
  }
  return { name, password };
}

const INTERNAL = new BlockList();
for (const [net, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8], ['100.64.0.0', 10]]) INTERNAL.addSubnet(net, bits);
INTERNAL.addAddress('::1', 'ipv6');
INTERNAL.addSubnet('fc00::', 7, 'ipv6');

/** Same connection, same voter. Stored as a keyed hash so the database never holds an IP address. */
let warned = false;
function voterOf(req, user) {
  const header = process.env.IP_HEADER && req.headers[process.env.IP_HEADER.toLowerCase()];
  let ip = (header || req.socket.remoteAddress || '').split(',').at(-1).trim().replace(/^::ffff:(?=\d+\.)/, '');
  if (!isIP(ip) || INTERNAL.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4')) {
    // A proxy is hiding the real address. Treating everyone as one voter would freeze the board, so go by profile.
    if (!warned) console.warn('Visitors’ real IP addresses are hidden by a proxy, so repeat votes are only caught per browser. See IP_HEADER in the README.');
    warned = true;
    return `user:${user.id}`;
  }
  if (isIP(ip) === 6) {
    // One home gets a whole /64 block, so only the first half identifies it.
    const [head, tail] = ip.split('::').map((half) => half.split(':').filter(Boolean));
    ip = (tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head).slice(0, 4).map((part) => parseInt(part, 16)).join(':');
  }
  return createHmac('sha256', SECRET).update(ip).digest('hex');
}

// shortcut: limits live in memory, move them to the database if this ever runs on several servers.
const hits = new Map();
function limit(key, max, ms) {
  const now = Date.now();
  if (hits.size > 10_000) for (const [k, times] of hits) if (times.at(-1) < now - 9e5) hits.delete(k);
  const recent = (hits.get(key) ?? []).filter((time) => time > now - ms);
  if (recent.length >= max) throw new HttpError(429, 'slow_down', 'That was a lot at once. Give it a few minutes.');
  hits.set(key, [...recent, now]);
}

// ---- Discovery ----

const VIDEO = 'videos.id, title, channel, channel_id AS channelId, duration';

let lastSearch = 0;
let pausedUntil = 0;

async function discover(user) {
  if (!process.env.YOUTUBE_API_KEY) {
    throw new HttpError(503, 'no_key', 'This site has no YouTube API key yet, so it can’t search. The README explains how to add one.');
  }
  const recent = sql('SELECT channel_id FROM finds JOIN videos ON videos.id = video_id WHERE user_id = ? ORDER BY found_at DESC LIMIT 6')
    .all(user.id).map((row) => row.channel_id);
  const isNew = (v) => !sql('SELECT 1 FROM finds WHERE user_id = ? AND video_id = ?').get(user.id, v.id);

  let video;
  let failure;
  // Sometimes serve a video someone else already rated, so the shared list keeps growing.
  const shared = Math.random() < SHARE_CHANCE ? sql(`SELECT ${VIDEO} FROM videos WHERE id IN (SELECT video_id FROM finds WHERE score IS NOT NULL)
    AND id NOT IN (SELECT video_id FROM finds WHERE user_id = ?) ORDER BY random() LIMIT 20`).all(user.id) : [];
  if (shared.length) video = choose(shared, recent);
  // What live searches turned up in the last 30 days that this person hasn't had yet.
  const pool = sql(`SELECT ${VIDEO} FROM videos WHERE fetched_at > ?
    AND id NOT IN (SELECT video_id FROM finds WHERE user_id = ?)`).all(Date.now() - 30 * 864e5, user.id);
  const wanted = pool.length < LOW_POOL || Date.now() - lastSearch > SEARCH_EVERY;
  const attempts = !wanted || Date.now() < pausedUntil ? 0 : pool.length ? 1 : SEARCH_ATTEMPTS;
  for (let attempt = 0; attempt < attempts && !video; attempt++) {
    lastSearch = Date.now();
    try {
      const results = await searchYouTube(attempt);
      transaction(() => {
        for (const v of results) {
          sql(`INSERT INTO videos VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET
            title = excluded.title, channel = excluded.channel, duration = excluded.duration, fetched_at = excluded.fetched_at`)
            .run(v.id, v.title, v.channel, v.channelId, v.duration, Date.now());
        }
      });
      const unseen = results.filter(isNew);
      if (unseen.length) video = choose(unseen, recent);
    } catch (err) {
      failure = err;
      if (err.quota) pausedUntil = Date.now() + QUOTA_PAUSE;
      console.error(err.message);
      break;
    }
  }
  if (!video) {
    // Nothing new left at all: bring back something they skipped.
    const skipped = pool.length ? pool : sql(`SELECT ${VIDEO} FROM finds JOIN videos ON videos.id = video_id
      WHERE user_id = ? AND score IS NULL AND NOT broken`).all(user.id);
    if (skipped.length) video = choose(skipped, recent);
  }
  if (!video) {
    throw failure || Date.now() < pausedUntil
      ? new HttpError(503, 'youtube_down', 'You’ve heard everything found so far, and YouTube’s daily search limit is used up. New ones come after midnight Pacific time.')
      : new HttpError(404, 'nothing', 'Nothing new turned up that time. Try once more.');
  }
  sql('INSERT INTO finds (user_id, video_id, found_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET found_at = excluded.found_at')
    .run(user.id, video.id, Date.now());
  return { id: video.id, title: video.title, channel: video.channel, duration: video.duration };
}

function profile(user) {
  if (!user) return { name: null, discoveries: 0, ratings: [] };
  return {
    name: user.name,
    discoveries: sql('SELECT count(*) AS n FROM finds WHERE user_id = ? AND NOT broken').get(user.id).n,
    // shortcut: titles are kept as first found, refresh them through videos.list if YouTube's 30-day data rule matters to you.
    ratings: sql(`SELECT ${VIDEO}, score, rated_at AS ratedAt FROM finds JOIN videos ON videos.id = video_id
      WHERE user_id = ? AND score IS NOT NULL ORDER BY rated_at DESC`).all(user.id),
  };
}

// Every vote is worth its score in points. On equal points, the better average goes first, then the older find.
const BOARD = `SELECT ${VIDEO}, sum(score) AS points, count(*) AS votes,
  row_number() OVER (ORDER BY sum(score) DESC, count(*), min(found_at), videos.id) AS rank
  FROM finds JOIN videos ON videos.id = video_id WHERE voter IS NOT NULL GROUP BY videos.id`;

// ---- Routes ----

const routes = {
  'GET /api/me': (req, res) => {
    const user = currentUser(req);
    if (user) setCookie(req, res, tokenOf(req)); // keep regulars signed in
    return profile(user);
  },

  'POST /api/next': (req, res) => {
    const user = ensureUser(req, res);
    limit(`next:${user.id}`, 40, 10 * 60_000);
    return discover(user);
  },

  'POST /api/rate': (req, res, { id, score }) => {
    const user = ensureUser(req, res);
    if (!Number.isInteger(score) || score < 1 || score > 10) throw new HttpError(400, 'bad_score', 'Ratings go from 1 to 10.');
    if (!sql('SELECT 1 FROM videos WHERE id = ?').get(String(id))) throw new HttpError(404, 'not_found', 'That video isn’t one we know.');
    const voter = voterOf(req, user);
    const spent = sql('SELECT 1 FROM finds WHERE video_id = ? AND voter = ? AND user_id <> ?').get(String(id), voter, user.id);
    // Votes are final. A repeat from the same connection is saved without a voter, so it earns no points.
    const saved = sql(`INSERT INTO finds (user_id, video_id, found_at, score, rated_at, voter) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, video_id) DO UPDATE SET score = excluded.score, rated_at = excluded.rated_at, voter = excluded.voter
      WHERE score IS NULL RETURNING voter`).get(user.id, String(id), Date.now(), score, Date.now(), spent ? null : voter);
    if (!saved) throw new HttpError(409, 'voted', 'You already rated this one, and votes are final.');
    return { ...profile(user), counted: Boolean(saved.voter), rank: sql(`SELECT rank FROM (${BOARD}) WHERE id = ?`).get(String(id)).rank };
  },

  'GET /api/top': () => sql(`${BOARD} ORDER BY rank LIMIT 100`).all(),

  'POST /api/broken': (req, res, { id }) => {
    const user = currentUser(req);
    if (user) sql('UPDATE finds SET broken = 1 WHERE user_id = ? AND video_id = ? AND score IS NULL').run(user.id, String(id));
    return {};
  },

  'POST /api/register': async (req, res, body) => {
    const { name, password } = credentials(body);
    const stored = await hashPassword(password);
    const user = ensureUser(req, res);
    if (user.name) throw new HttpError(400, 'signed_in', 'You already have a profile.');
    if (sql('SELECT 1 FROM users WHERE name = ?').get(name)) throw new HttpError(409, 'taken', 'Someone already has that name.');
    sql('UPDATE users SET name = ?, password = ? WHERE id = ?').run(name, stored, user.id);
    return profile({ ...user, name });
  },

  'POST /api/login': async (req, res, body) => {
    const { name, password } = credentials(body);
    limit(`login:${name.toLowerCase()}`, 10, 15 * 60_000);
    const account = sql('SELECT * FROM users WHERE name = ?').get(name);
    const [salt, expected] = (account?.password ?? `none:${'0'.repeat(64)}`).split(':');
    const actual = (await hashPassword(password, salt)).split(':')[1];
    if (!timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
      throw new HttpError(401, 'wrong', 'That name and password don’t match.');
    }
    const guest = currentUser(req);
    if (guest && !guest.name) {
      // Bring along what they rated before signing in; ratings already on the account win.
      transaction(() => {
        sql(`DELETE FROM finds WHERE user_id = ? AND score IS NULL
          AND video_id IN (SELECT video_id FROM finds WHERE user_id = ? AND score IS NOT NULL)`).run(account.id, guest.id);
        sql('UPDATE OR IGNORE finds SET user_id = ? WHERE user_id = ?').run(account.id, guest.id);
        sql('DELETE FROM users WHERE id = ?').run(guest.id);
      });
    }
    startSession(req, res, account.id);
    return profile(account);
  },

  'POST /api/logout': (req, res) => {
    const token = tokenOf(req);
    if (token) sql('DELETE FROM sessions WHERE token = ?').run(sha(token));
    setCookie(req, res, '', 0);
    return profile();
  },
};

async function readJson(req) {
  // A JSON content type can't be sent cross-site without a CORS check, which this server never passes.
  if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'json_only', 'Send JSON.');
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 4096) throw new HttpError(413, 'too_big', 'Too much data.');
  }
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object') return body;
  } catch {}
  throw new HttpError(400, 'bad_json', 'That wasn’t valid JSON.');
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain' };

async function serveFile(pathname, res) {
  const file = path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname);
  const type = TYPES[path.extname(file)];
  if (!file.startsWith(PUBLIC + path.sep) || !type) throw new HttpError(404, 'not_found', 'Not found.');
  const data = await readFile(file).catch(() => { throw new HttpError(404, 'not_found', 'Not found.'); });
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', type === 'font/woff2' ? 'public, max-age=31536000' : 'no-cache');
  res.end(data);
}

export const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // The YouTube player refuses to run without a referrer (error 153).
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://www.youtube.com; frame-src https://www.youtube.com; img-src 'self' https://i.ytimg.com; frame-ancestors 'none'; base-uri 'none'");
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (!pathname.startsWith('/api/')) return await serveFile(decodeURIComponent(pathname), res);
    const route = routes[`${req.method} ${pathname}`];
    if (!route) throw new HttpError(404, 'not_found', 'Not found.');
    const result = await route(req, res, req.method === 'POST' ? await readJson(req) : undefined);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(result));
  } catch (err) {
    const known = err instanceof HttpError;
    if (!known && !(err instanceof URIError)) console.error(err);
    res.writeHead(known ? err.status : 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: known ? err.code : 'oops', message: known ? err.message : 'Something broke on our side. Try again.' }));
  }
});

server.listen(process.env.PORT || 3000, () => {
  console.log(`Listening on http://localhost:${server.address().port}`);
  if (!process.env.YOUTUBE_API_KEY) console.warn('YOUTUBE_API_KEY is not set, so discovery is off.');
});
