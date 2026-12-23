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
  const own = me.ratings.find((v) => v.id === id);
  const video = own ?? (await api('tiers')).find((v) => v.id === id);
  if (!video) return void (location.hash = '#/tiers');
  if (!own) video.score = undefined; // the average is not your rating
  const mine = ++request;
  searching = false;
  setState('loading', 'Putting it back on…');
  try {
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

function showScore(score) {
  $('play').classList.toggle('rated', Boolean(score));
  $('next').textContent = score ? 'NEXT' : 'Skip';
  light(score);
  for (const button of $('scores').children) button.setAttribute('aria-pressed', Number(button.dataset.tier) === score);
  $('medal').classList.remove('drop');
  $('verdict').replaceChildren(...(score ? [el('strong', { textContent: TIERS[score] }), ' Saved to your tier list.'] : []));
  if (!score) return;
  $('medal').querySelector('text').textContent = score;
  $('medal').getBoundingClientRect(); // restart the animation
  $('medal').classList.add('drop');
}

async function rate(score) {
  const video = current;
  if (!video) return;
  try {
    me = await api('rate', { id: video.id, score });
  } catch (err) {
    $('verdict').textContent = `Not saved. ${err.message}`;
    return;
  }
  video.score = score;
  skips = 0;
  landed = video.id;
  if (video !== current) return;
  showScore(score);
  if (score === 10 && !calm.matches) petals();
}

function petals() {
  const box = $('medal').getBoundingClientRect();
  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * Math.PI * 2;
    const heart = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    heart.setAttribute('viewBox', '0 0 100 100');
    heart.setAttribute('class', 'petal');
    heart.append(document.createElementNS('http://www.w3.org/2000/svg', 'use'));
    heart.firstChild.setAttribute('href', '#heart');
    const vars = { '--x': `${Math.cos(angle) * 95}px`, '--y': `${Math.sin(angle) * 95}px`, '--turn': `${Math.random() * 80 - 40}deg`, '--wait': `${150 + Math.random() * 120}ms` };
    for (const [key, value] of Object.entries(vars)) heart.style.setProperty(key, value);
    heart.style.left = `${box.left + scrollX + box.width / 2 - 9}px`;
    heart.style.top = `${box.top + scrollY + box.height / 2}px`;
    heart.addEventListener('animationend', () => heart.remove());
    document.body.append(heart);
  }
}

for (const score of SCORES) {
  const button = el('button', { type: 'button', textContent: score, title: TIERS[score] });
  button.dataset.tier = score;
  button.style.setProperty('--i', score);
  button.setAttribute('aria-label', `${score}, ${TIERS[score].toLowerCase()}`);
  button.addEventListener('click', () => rate(score));
  button.addEventListener('pointerenter', (event) => event.pointerType === 'mouse' && light(score));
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

async function drawTiers() {
  const everyone = await api('tiers');
  $('tiers-note').textContent = everyone.length ? 'Every vote from every player lands here, placed by its average. Pick one to listen again.' : 'Nothing here yet. The first vote starts the list.';
  $('tier-rows').replaceChildren(...SCORES.toReversed().map((score, i) => {
    const videos = everyone.filter((v) => v.score === score);
    const row = el('li', { className: videos.length ? 'tier' : 'tier empty' },
      el('h2', { textContent: score }, el('span', { textContent: TIERS[score] })),
      el('div', { className: 'tiles' }, ...videos.map((video) => {
        const link = tile(video);
        link.classList.toggle('current', video.id === current?.id);
        link.classList.toggle('landed', video.id === landed && video.id !== current?.id);
        return link;
      })));
    row.dataset.tier = score;
    row.style.setProperty('--i', i);
    return row;
  }));
  landed = null;
}
$('tier-rows').addEventListener('click', (event) => {
  const link = event.target.closest('.tile');
  if (!link) return;
  // Marks the thumbnail that grows into the player.
  document.querySelector('.tile.current')?.classList.remove('current');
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
  if (view === 'tiers') drawTiers().catch((err) => { $('tiers-note').textContent = err.message; });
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
