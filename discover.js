// Finds a random Mommy ASMR roleplay by searching YouTube live.
const API = 'https://www.googleapis.com/youtube/v3/';
const DAY = 864e5;

const pick = (list) => list[Math.floor(Math.random() * list.length)];

// Ingredients for search phrases. Never video ids or creators.
const WHO = [
  'mommy', 'mommy', 'mommy dom', 'gentle femdom', 'gentle fdom', 'dom girlfriend', 'dommy mommy',
  'possessive girlfriend', 'possessive mommy', 'yandere mommy', 'soft dom girlfriend', 'goth mommy',
  'vampire mommy', 'dominant wife', 'protective mommy', 'teasing mommy', 'mommy girlfriend',
  'werewolf mommy', 'tomboy mommy', 'obsessed mommy', 'boss mommy',
];
const WHAT = [
  'head pats and praise', 'gives you a collar', 'pet play', 'puppy boy', 'kitten', 'comforts you',
  'after a hard day', 'reassurance', 'puts you to sleep', 'good boy praise', 'cuddles', 'heartbeat',
  'teases you', 'jealous', 'takes care of you', 'nightmare comfort', 'hair play', 'shushing',
  'spoils you', 'rain', 'lap pillow', 'forehead kisses', 'claims you', 'calls you good boy',
  'scratches', 'makes you behave', 'anxiety comfort', 'wakes you up', 'flustered', 'ear whispers',
];
const TAG = ['F4M', 'F4M', 'F4A', 'F4M ASMR roleplay', 'ASMR roleplay', 'audio roleplay', 'ASMR RP', 'F4M sfx sleep aid'];

export function randomSearch(attempt = 0, now = Date.now()) {
  const params = {
    part: 'snippet', type: 'video', maxResults: '50',
    videoEmbeddable: 'true', videoSyndicated: 'true', relevanceLanguage: 'en', safeSearch: 'none',
    q: `${pick(WHO)} ${pick(WHAT)} ${pick(TAG)}`,
    order: pick(['relevance', 'relevance', 'date', 'viewCount', 'rating']),
    videoDuration: pick(['any', 'medium', 'long']),
  };
  // A random slice of time digs past the usual top results. Later attempts drop it to widen the net.
  if (attempt < 2 && Math.random() < 0.6) {
    const start = Date.UTC(2020, 0, 1) + Math.random() * (now - Date.UTC(2020, 0, 1) - 90 * DAY);
    params.publishedAfter = new Date(start).toISOString();
    params.publishedBefore = new Date(Math.min(now, start + (180 + Math.random() * 360) * DAY)).toISOString();
  }
  return params;
}

// ---- Does it belong here? ----

const OTHER_SCRIPT = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Hebrew}]/u;
// "Russian accent" is still English audio; a bare "[Russian]" tag is not.
const OTHER_LANGUAGE = /\bkorean\b|\b(japanese|chinese|mandarin|spanish|español|espanol|german|deutsch|french|français|italian|italiano|portuguese|português|russian|polish|polski|turkish|türkçe|indonesian?|tagalog|filipino|hindi|arabic|thai|vietnamese|dutch|swedish|jp|kr|esp?)\b(?! (accent|mommy|girl|girlfriend|gf|wife|woman|vampire))/;
const ENGLISH = new Set('the you your youre and to her his she is are with for of in on my me that this after when gives takes helps lets makes comforts puts wants while from up down'.split(' '));
const FOREIGN = new Set('el los las una uno que por para con tu te der und ist ich dich dein mit você voce não com seu sua uma les une est pour vous dans il che ti sono untuk yang kamu dan aku ang ng mga sa bir ve seni jest się nie'.split(' '));

// Older listeners only: nothing childlike, no age regression, no family play.
const NOT_ADULT = /\bage ?re(g(ression)?)?\b|\bage ?play|\blittle ?space\b|\bcg\/?l\b|\b[dm]d ?l[bg]\b|\bdiapers?\b|\bpacifier\b/;
const NOT_ADULT_TITLE = /\b(kids?|child(ren)?|toddler|newborn|teen(s|ager)?|underage|minor|high ?school(er)?|school ?(girl|boy)|loli|shota|daughter)\b|\b(your|her) son\b|\bstep ?-?(mom|mommy|mother|mum|son|sister|sis)\b/;
const UNRELATED = /\b(mukbang|eating|unboxing|slime|soap|reaction|reacts?|compilation|haul|tutorial|review|podcast|gameplay|trailer|shorts?|cranial|makeup|cooking|long ?legs)\b|\bm4[a-z]+/;

const MOMMY = /\b(mommy|mommies|mummy|mama|fem ?dom|f-?dom|gfd)\b|\b(dom(me|my|inant|inating)?|domme) (\w+ )?(gf|girlfriend|wife|mommy|woman|girl|vampire|goddess|queen)\b/;
const ROLEPLAY = /\bf4(m|a|tm|nb)\b|\brole ?-?play\b|\brp\b|\bgirlfriend\b|\bgf\b/;
const AUDIO = /\basmr\b|\bf4(m|a|tm|nb)\b|\baudio\b|\brole ?-?play\b/;
const THEMES = [
  /head ?-?(pats?|scratch)/, /\bprais(e|es|ing)\b|\bgood (boy|girl|pet|puppy|kitten)\b/, /\bcollar(s|ed|ing)?\b|\bleash\b/,
  /\bpet ?-?play\b|\bpuppy\b|\bkitten\b|\bcat ?boy\b|\bpet\b/, /\bpossessive\b|\byandere\b|\bobsess(ed|ive)\b|\bjealous\b|\bclaims?\b/,
  /\bteas(e|es|ing)\b|\bfluster/, /\bdom(inant|me|my)?\b|\bgentle dom\b/, /\bspoil(s|ed|ing)?\b|\bpamper/,
];

const clean = (text = '') => text.normalize('NFKC').toLowerCase().replace(/https?:\S+/g, ' ').replace(/[’']/g, '');

export function isMommyAsmr({ title, description = '', tags = [], audioLanguage }) {
  if (audioLanguage && !/^en\b/i.test(audioLanguage)) return false;
  const t = clean(title);
  const all = `${t} ${clean(description)} ${clean(tags.join(' '))}`;
  if (OTHER_SCRIPT.test(t) || OTHER_LANGUAGE.test(t)) return false;
  if (NOT_ADULT.test(all) || NOT_ADULT_TITLE.test(t) || UNRELATED.test(t)) return false;
  if (!audioLanguage) {
    const words = `${t} ${clean(description).slice(0, 400)}`.match(/\p{L}+/gu) ?? [];
    const english = words.filter((w) => ENGLISH.has(w)).length;
    if (!english || words.filter((w) => FOREIGN.has(w)).length >= english) return false;
  }
  if (!ROLEPLAY.test(all) || !AUDIO.test(all)) return false;
  return MOMMY.test(t) || THEMES.filter((theme) => theme.test(t)).length >= 2;
}

// ---- YouTube ----

async function youtube(path, params) {
  const res = await fetch(`${API}${path}?${new URLSearchParams(params)}`, {
    headers: { 'X-Goog-Api-Key': process.env.YOUTUBE_API_KEY },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok) return res.json();
  const body = await res.json().catch(() => ({}));
  const error = new Error(`YouTube ${path} ${res.status}: ${body.error?.message ?? 'no details'}`);
  error.quota = res.status === 429 || body.error?.errors?.[0]?.reason === 'quotaExceeded';
  throw error;
}

const seconds = (iso) => {
  const [, d = 0, h = 0, m = 0, s = 0] = iso?.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/) ?? [];
  return d * 86400 + h * 3600 + m * 60 + +s;
};

const playable = ({ snippet, contentDetails, status }) =>
  status?.embeddable && status.privacyStatus === 'public' && status.uploadStatus === 'processed' &&
  snippet.liveBroadcastContent === 'none' &&
  contentDetails.contentRating?.ytRating !== 'ytAgeRestricted' &&
  !contentDetails.regionRestriction?.allowed &&
  seconds(contentDetails.duration) > 180; // up to 3 minutes is a Short

/** One live search. Returns every result that is playable and really Mommy ASMR. */
export async function searchYouTube(attempt) {
  const found = await youtube('search', randomSearch(attempt));
  const ids = [...new Set((found.items ?? []).map((item) => item.id.videoId).filter(Boolean))];
  if (!ids.length) return [];
  // Search only returns shortened text, so the full details are what gets checked.
  const { items = [] } = await youtube('videos', { part: 'snippet,contentDetails,status', id: ids.join(',') });
  return items
    .filter((v) => playable(v) && isMommyAsmr({ ...v.snippet, audioLanguage: v.snippet.defaultAudioLanguage }))
    .map((v) => ({
      id: v.id, title: v.snippet.title, channel: v.snippet.channelTitle,
      channelId: v.snippet.channelId, duration: seconds(v.contentDetails.duration),
    }));
}

/** Random creator first, then a random video of theirs, so prolific channels don't take over. */
export function choose(videos, recentChannels = []) {
  const fresh = videos.filter((v) => !recentChannels.includes(v.channelId));
  const from = fresh.length ? fresh : videos;
  const channel = pick([...new Set(from.map((v) => v.channelId))]);
  return pick(from.filter((v) => v.channelId === channel));
}
