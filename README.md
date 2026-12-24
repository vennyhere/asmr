# Mommy ASMR Tierlist

Press START, get a random English Mommy ASMR roleplay from YouTube, rate it 1 to 10, press NEXT. Every rating adds its score in points to a shared ranking (a 10 is 10 points, most points is #1), and lands in your own tier list.

## Run it

You need [Node.js](https://nodejs.org) 22.13 or newer. There is nothing to install.

1. Get a free YouTube key: in [Google Cloud Console](https://console.cloud.google.com/), create a project, enable **YouTube Data API v3**, then create an **API key** under Credentials. Restrict the key to YouTube Data API v3.
2. Copy `.env.example` to `.env` and paste the key after `YOUTUBE_API_KEY=`. Git ignores `.env`, and the key never reaches the browser.
3. Run `npm start` and open http://localhost:3000

`npm test` runs the tests. They use a stand-in for YouTube, so they need no key.

## Put it online

GitHub Pages only hosts static files, so it can't run the search or save ratings. This needs a host that runs Node and has a disk that survives restarts.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/vennyhere/asmr)

`render.yaml` sets everything up and asks for your YouTube key. It uses a paid plan, because the free one has no disk and would lose everyone's ratings. On any other host, run `server.js` with Node, set `YOUTUBE_API_KEY` and `PORT`, and point `DB_PATH` at a file on a persistent disk. If the host has no page for variables, put them in a `.env` file next to `server.js`.

## How discovery works

- The site searches YouTube live with a random phrase, sort order, length and time period. There is no list of videos in the code.
- One search finds many videos, so NEXT picks at random from everything live searches found in the last 30 days that you haven't had. A new search runs every 20 minutes while people play, or sooner when you're running out.
- Each result's full details are checked in `discover.js`: a Mommy, femdom or matching girlfriend theme, signs that it's a roleplay, English audio, embeddable, public, not age-restricted and not a Short. Age regression, family roleplay and anything childlike is always left out.
- When YouTube states the audio language, that decides. Otherwise the title and description must read as English.
- It picks a random creator, then one of their videos, and avoids creators you just heard. You never get a video you already rated.
- About 1 time in 7, NEXT serves a video another player already rated, so the shared list grows.
- If a video still won't play, the site skips it and finds another.

**Daily limit.** YouTube's default quota allows roughly 100 searches a day, shared by all visitors. When it's used up, the site keeps playing earlier finds and checks again once an hour. The quota resets at midnight Pacific time. You can ask Google for more in Cloud Console.

## One vote each

Each connection gets one vote per video. Rating the same video again from another browser or an incognito window on the same network saves to that person's own tiers but adds no points. Votes are final. The database stores a keyed hash, never the IP address.

If the site sits behind a reverse proxy, set `IP_HEADER` to the header that carries the visitor's address (often `X-Real-IP`). Without it the server can't tell visitors apart by address, logs a warning, and only catches repeats per browser. Don't set it without a proxy, because visitors could then fake it.

## Files

| File | What it does |
| --- | --- |
| `server.js` | Web server, profiles, ratings, SQLite storage |
| `discover.js` | Random searches and the Mommy ASMR filter |
| `public/` | The site |
