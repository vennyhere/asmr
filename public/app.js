const TIERS = { 10: 'PERFECT', 9: 'AMAZING', 8: 'REALLY GOOD', 7: 'GOOD', 6: 'DECENT', 5: 'MID', 4: 'BAD', 3: 'TERRIBLE', 2: 'AWFUL', 1: 'NEVER AGAIN' };
const SCORES = Object.keys(TIERS).map(Number); // 1 to 10
const MAX_AUTO_SKIPS = 5;

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const calm = matchMedia('(prefers-reduced-motion: reduce)');

let me = { name: null, discoveries: 0, ratings: [] };
let current = null; // the video on the player
let landed = null; // id to drop into the tier list next time it is shown
let skips = 0;
let request = 0; // the latest load wins
let searching = false;

async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new Error('Can’t reach the site. Check your connection and try again.');
  }
  const data = await res.json().catch(() => ({ message: 'The site sent back something odd. Try again.' }));
  if (!res.ok) throw new Error(data.message);
  return data;
}

// ---- Player ----

let player;
function getPlayer() {
  return (player ??= new Promise((resolve, reject) => {
    const fail = () => {
      player = undefined;
      reject(new Error('The YouTube player didn’t load. An ad blocker or your network may be stopping it.'));
    };
    const timer = setTimeout(fail, 20_000);
    const create = () => {
      const instance = new YT.Player('player', {
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, origin: location.origin },
        events: {
          onReady: () => { clearTimeout(timer); resolve(instance); },
          onStateChange: ({ data }) => document.body.classList.toggle('lights-out', data === YT.PlayerState.PLAYING),
          onError: ({ data }) => playerError(data),
        },
      });
    };
    if (window.YT?.Player) return create();
    window.onYouTubeIframeAPIReady = create;
    document.head.append(el('script', { src: 'https://www.youtube.com/iframe_api', onerror: () => { clearTimeout(timer); fail(); } }));
  }));
}

function playerError(code) {
  if (!current || $('play').hidden) return;
  if (![2, 100, 101, 150].includes(code)) return showError(`YouTube couldn’t play this one (error ${code}).`);
  if (current.score) return showError('This one has been taken down or can’t be embedded any more. Your rating is still saved.');
  api('broken', { id: current.id }).catch(() => {}); // not counted as a discovery
  me.discoveries--;
  if (++skips > MAX_AUTO_SKIPS) return showError('Several videos in a row refused to play here. Try again in a moment.');
  discover('That one wouldn’t play. Finding another…');
}

// ---- Play view ----

function setState(state, text) {
  $('play').dataset.state = state;
  if (text) $('cover-text').textContent = text;
  $('next').disabled = state === 'loading';
}

function showError(message) {
  document.body.classList.remove('lights-out');
  setState('error', message);
}

async function pausePlayer() {
  document.body.classList.remove('lights-out');
  if (player) (await player.catch(() => null))?.pauseVideo();
}

async function load(video, mine) {
  const yt = await getPlayer();
  if (mine !== request) return;
  current = video;
  $('video-title').textContent = video.title;
  $('glow').src = `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`;
  $('video-meta').textContent = `${video.channel}, ${length(video.duration)}`;
  showScore(video.score);
  setState('ready');
  // The person may have wandered off to another page while this was loading.
  if ($('play').hidden) yt.cueVideoById(video.id);
  else yt.loadVideoById(video.id);
}

async function discover(message = 'Looking for someone new…') {
  const mine = ++request;
  searching = true;
  setState('loading', message);
  pausePlayer();
  current = null;
  try {
    const video = await api('next', {});
    me.discoveries++;
    await load(video, mine);
  } catch (err) {
    if (mine === request) showError(err.message);
  } finally {
    if (mine === request) searching = false;
  }
}

async function revisit(id) {
  const mine = ++request;
  searching = false;
  setState('loading', 'Putting it back on…');
  try {
    const video = me.ratings.find((v) => v.id === id) ?? (await api('top')).find((v) => v.id === id);
    if (mine !== request) return;
    if (!video) return void (location.hash = '#/tiers');
    await load(video, mine);
  } catch (err) {
    if (mine === request) showError(err.message);
  }
}

const length = (s) => [s >= 3600 && Math.floor(s / 3600), String(Math.floor(s / 60) % 60).padStart(s >= 3600 ? 2 : 1, 0), String(s % 60).padStart(2, 0)]
  .filter((part) => part !== false).join(':');

function light(score = 0) {
  for (const button of $('scores').children) button.classList.toggle('lit', Number(button.dataset.tier) <= score);
}

function lock(locked) {
  for (const button of $('scores').children) button.disabled = locked;
}

function showScore(score) {
  $('play').classList.toggle('rated', Boolean(score));
  $('next').textContent = score ? 'NEXT' : 'Skip';
  $('rate-label').textContent = score ? 'Your rating' : 'How was it? Your vote is final';
  light(score);
  lock(Boolean(score));
  for (const button of $('scores').children) button.setAttribute('aria-pressed', Number(button.dataset.tier) === score);
  $('medal').classList.remove('drop');
  $('verdict').dataset.tier = score ?? '';
  $('verdict').replaceChildren(...(score ? [el('strong', { textContent: TIERS[score] }), ' is your rating.'] : []));
  if (!score) return;
  $('medal').querySelector('text').textContent = score;
  $('medal').getBoundingClientRect(); // restart the animation
  $('medal').classList.add('drop');
}

async function rate(score) {
  const video = current;
  if (!video) return;
  let rank;
  let counted;
  lock(true); // a double click must not send a second vote
  try {
    ({ rank, counted, ...me } = await api('rate', { id: video.id, score }));
  } catch (err) {
    if (video !== current) return;
    lock(false);
    $('verdict').textContent = `Not saved. ${err.message}`;
    return;
  }
  video.score = score;
  skips = 0;
  landed = video.id;
  if (video !== current) return;
  showScore(score);
  $('verdict').lastChild.textContent = counted ? ` Now #${rank} on the board.` : ' Saved to your tiers. Your connection already voted on this one, so no extra points.';
  celebrate(score, counted);
  $('next').focus({ preventScroll: true }); // the numbers are locked now
}

// ---- Hearts ----

function heart(className, vars) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('class', className);
  svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'use'));
  svg.firstChild.setAttribute('href', '#heart');
  for (const [key, value] of Object.entries(vars)) svg.style.setProperty(key, value);
  return svg;
}
const between = (low, high) => low + Math.random() * (high - low);

/** Adds something that animates once and cleans up after itself. */
function flash(node) {
  node.addEventListener('animationend', () => node.remove());
  document.body.append(node);
}

function burst(target, count, tier = 9) {
  if (calm.matches) return;
  const box = target.getBoundingClientRect();
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2 + between(-.2, .2);
    const reach = between(60, 130);
    const petal = heart('petal', {
      '--x': `${Math.cos(angle) * reach}px`, '--y': `${Math.sin(angle) * reach - 30}px`, '--turn': `${between(-90, 90)}deg`, '--wait': `${between(0, 90)}ms`,
      left: `${box.left + box.width / 2}px`, top: `${box.top + box.height / 2}px`, width: `${between(10, 24)}px`,
    });
    petal.dataset.tier = tier;
    flash(petal);
  }
}

/** Bigger scores get a bigger show. Low ones get a shake. */
function celebrate(score, counted) {
  const button = $('scores').querySelector(`[data-tier="${score}"]`);
  $('play').dataset.tier = score;
  for (const name of ['hit', 'ouch']) $('play').classList.remove(name);
  $('play').getBoundingClientRect(); // restart the animations
  $('play').classList.add(score > 3 ? 'hit' : 'ouch');
  if (calm.matches) return;
  if (score > 3) burst(button, score * 2, score);
  if (counted) {
    const box = button.getBoundingClientRect();
    const points = el('span', { className: 'points-up', textContent: `+${score}` });
    points.style.left = `${box.left + box.width / 2}px`;
    points.style.top = `${box.top}px`;
    flash(points);
  }
  if (score === 10) {
    for (let i = 0; i < 36; i++) {
      flash(heart('rain', { left: `${between(0, 98)}vw`, width: `${between(12, 34)}px`, '--turn': `${between(-200, 200)}deg`, '--wait': `${between(0, 900)}ms`, '--fall': `${between(1.8, 3.2)}s` }));
    }
  }
}

for (let i = 0; i < 9; i++) {
  $('drift').append(heart('', { left: `${i * 11 + between(0, 9)}%`, width: `${between(10, 26)}px`, '--turn': `${between(-60, 60)}deg`, '--wait': `${between(-30, 0)}s`, '--rise': `${between(22, 38)}s` }));
}

for (const score of SCORES) {
  const button = el('button', { type: 'button', textContent: score, title: TIERS[score] });
  button.dataset.tier = score;
  button.style.setProperty('--i', score);
  button.setAttribute('aria-label', `${score}, ${TIERS[score].toLowerCase()}`);
  button.addEventListener('click', () => rate(score));
  button.addEventListener('pointerenter', (event) => event.pointerType === 'mouse' && !button.disabled && light(score));
  $('scores').append(button);
}
$('scores').addEventListener('pointerleave', () => light(current?.score));

function next() {
  skips = 0;
  if (location.hash === '#/play') discover();
  else {
    current = null;
    location.hash = '#/play';
  }
}
$('next').addEventListener('click', next);
$('retry').addEventListener('click', next);
$('start').addEventListener('submit', (event) => {
  event.preventDefault();
  burst(event.submitter ?? event.target, 14);
  location.hash = '#/play';
});

// ---- Tier list and stats ----

function tile(video) {
  const link = el('a', { className: 'tile', href: `#/watch/${video.id}`, title: `${video.title} (${video.channel})` },
    el('img', { src: `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`, alt: '', loading: 'lazy', width: 320, height: 180 }),
    el('b', { textContent: video.title }));
  link.dataset.id = video.id;
  return link;
}

function countUp(node, to) {
  if (calm.matches) return void (node.textContent = to);
  const start = performance.now();
  requestAnimationFrame(function step(now) {
    const part = Math.min(1, Math.max(0, now - start) / 1000);
    node.textContent = Math.round(to * (1 - (1 - part) ** 3));
    if (part < 1) requestAnimationFrame(step);
  });
}

function boardItem(video, i) {
  const points = el('strong');
  countUp(points, video.points);
  const link = tile(video);
  mark(link, video);
  link.append(el('small', { textContent: video.channel }));
  const item = el('li', {}, link, el('div', { className: 'place' },
    el('span', { className: 'rank', textContent: video.rank }),
    el('span', { className: 'score' }, points, video.points === 1 ? ' point' : ' points'),
    el('small', { textContent: video.votes === 1 ? '1 vote' : `${video.votes} votes` })));
  item.style.setProperty('--i', i);
  return item;
}

function mark(link, video) {
  link.classList.toggle('current', video.id === current?.id);
  link.classList.toggle('landed', video.id === landed && video.id !== current?.id);
}

let list = 'top';
async function drawTiers() {
  const wanted = list;
  for (const button of document.querySelectorAll('.switch button')) button.setAttribute('aria-pressed', button.dataset.list === wanted);
  let top = [];
  let note = 'Everything you rated. Pick one to listen again.';
  if (wanted === 'top') {
    try {
      top = await api('top');
      note = top.length ? 'A vote is worth its score, so a 10 adds 10 points. Most points wins.' : 'Nobody is on the board yet. Your first rating takes #1.';
    } catch (err) {
      note = err.message;
    }
    if (list !== wanted) return; // switched while loading
  }
  $('tiers-note').textContent = note;
  $('podium').replaceChildren(...top.slice(0, 3).map(boardItem));
  $('ranks').replaceChildren(...top.slice(3).map(boardItem));
  $('tier-rows').replaceChildren(...(wanted === 'mine' ? SCORES.toReversed().map(tierRow) : []));
  landed = null;
}

function tierRow(score, i) {
  const videos = me.ratings.filter((v) => v.score === score);
  const row = el('li', { className: videos.length ? 'tier' : 'tier empty' },
    el('h2', { textContent: score }, el('span', { textContent: TIERS[score] })),
    el('div', { className: 'tiles' }, ...videos.map((video) => {
      const link = tile(video);
      mark(link, video);
      return link;
    })));
  row.dataset.tier = score;
  row.style.setProperty('--i', i);
  return row;
}

$('tiers').addEventListener('click', (event) => {
  const button = event.target.closest('.switch button');
  if (button) {
    list = button.dataset.list;
    drawTiers();
  }
  const link = event.target.closest('.tile');
  if (!link) return;
  // Marks the thumbnail that grows into the player.
  document.querySelector('#tiers .tile.current')?.classList.remove('current');
  link.classList.add('current');
});

function drawStats() {
  const { ratings, discoveries } = me;
  const counts = SCORES.map((score) => ratings.filter((v) => v.score === score).length);
  const total = ratings.reduce((sum, v) => sum + v.score, 0);
  $('stat-rated').textContent = ratings.length;
  $('stat-average').textContent = ratings.length ? (total / ratings.length).toFixed(1) : '–';
  $('stat-found').textContent = discoveries;
  $('chart').replaceChildren(...SCORES.map((score, i) => {
    const bar = el('div', { className: 'bar' });
    bar.style.setProperty('--part', counts[i] / Math.max(1, ...counts));
    bar.style.setProperty('--i', i);
    const item = el('li', { title: `${TIERS[score]}: ${counts[i]}` },
      el('div', { className: 'plot' }, el('span', { className: 'count', textContent: counts[i] || '' }), bar), score);
    item.setAttribute('aria-label', `Rated ${score}: ${counts[i]}`);
    return item;
  }));
  // Ratings arrive newest first, so ties go to the most recent one.
  const best = ratings.reduce((a, b) => (b.score > a.score ? b : a), ratings[0]);
  const worst = ratings.reduce((a, b) => (b.score < a.score ? b : a), ratings[0]);
  $('extremes').replaceChildren(...(best
    ? [['Highest rated', best], ['Lowest rated', worst]].map(([name, v]) => el('div', {}, el('h2', { textContent: `${name}: ${v.score}` }), tile(v)))
    : [el('p', { textContent: 'Rate something and your favourites and regrets show up here.' })]));
}

// ---- Moving between views ----

function show(view) {
  for (const section of document.querySelectorAll('.view')) section.hidden = section.id !== view;
  for (const link of document.querySelectorAll('.top nav a')) {
    if (link.hash === `#/${view}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (view === 'home') $('collar-count').textContent = me.ratings.length || '?';
  if (view === 'tiers') drawTiers();
  if (view === 'stats') drawStats();
  if (view !== 'play') pausePlayer();
  scrollTo(0, 0);
}

function route() {
  const [, name, id] = location.hash.split('/');
  const view = { play: 'play', watch: 'play', tiers: 'tiers', stats: 'stats' }[name] ?? 'home';
  if (document.startViewTransition && !calm.matches) document.startViewTransition(() => show(view));
  else show(view);
  if (name === 'watch' && (current?.id !== id || $('play').dataset.state !== 'ready')) revisit(id);
  // Coming back to an unrated video resumes it; otherwise Play means a new one.
  if (name === 'play' && (!current || current.score) && !searching) {
    skips = 0;
    discover();
  }
}
addEventListener('hashchange', route);

// ---- Profile ----

let signingUp = true;
function drawAccount() {
  const { name } = me;
  $('account').textContent = name ?? 'Sign in';
  $('account-title').textContent = name ? `Hi, ${name}` : signingUp ? 'Keep your tier list' : 'Welcome back';
  $('account-text').textContent = name ? 'Your ratings are saved to this profile. Sign in with the same name on any device.'
    : signingUp ? 'Your ratings are already saved in this browser. Add a name and password to reach them from anywhere.'
      : 'Anything you rated in this browser comes with you.';
  $('account-fields').hidden = $('account-switch').hidden = Boolean(name);
  for (const input of $('account-fields').querySelectorAll('input')) input.disabled = Boolean(name);
  $('account-form').elements.password.autocomplete = signingUp ? 'new-password' : 'current-password';
  $('account-form').querySelector('.primary').textContent = name ? 'Sign out' : signingUp ? 'Create profile' : 'Sign in';
  $('account-switch').textContent = signingUp ? 'I already have one' : 'Make a new profile';
  $('account-error').textContent = '';
}
$('account').addEventListener('click', () => { drawAccount(); $('account-dialog').showModal(); });
$('account-close').addEventListener('click', () => $('account-dialog').close());
$('account-switch').addEventListener('click', () => { signingUp = !signingUp; drawAccount(); });
$('account-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('.primary');
  button.disabled = true;
  try {
    me = await api(me.name ? 'logout' : signingUp ? 'register' : 'login', Object.fromEntries(new FormData(form)));
    if (!me.name) {
      // The next person starts clean.
      signingUp = false;
      request++;
      searching = false;
      current = null;
      location.hash = '#/';
    }
    form.reset();
    $('account-dialog').close();
    drawAccount();
    if (!$('tiers').hidden) drawTiers();
    if (!$('stats').hidden) drawStats();
    if (!$('home').hidden) $('collar-count').textContent = me.ratings.length || '?';
  } catch (err) {
    $('account-error').textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

try {
  me = await api('me');
} catch (err) {
  console.error(err);
}
drawAccount();
route();
