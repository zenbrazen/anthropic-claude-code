import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_PATH = path.join(__dirname, '../data/papers.json');
const DOMAIN = 'https://paperplaine.com';
const BSKY_API = 'https://bsky.social/xrpc';

const IDENTIFIER = process.env.BSKY_IDENTIFIER;
const APP_PASSWORD = process.env.BSKY_APP_PASSWORD;


async function authenticate() {
  const res = await fetch(`${BSKY_API}/com.atproto.server.createSession`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: IDENTIFIER, password: APP_PASSWORD }),
  });
  if (!res.ok) throw new Error(`Auth failed: ${res.status} ${await res.text()}`);
  return res.json();
}

function buildText(paper) {
  const url = `${DOMAIN}/papers/${paper.slug}`;
  const tags = paper.categoryLabel === 'AI'
    ? ['AI', 'Research', 'AcademicSky']
    : ['Research', 'Science', 'AcademicSky'];
  const tagLine = tags.map(t => `#${t}`).join(' ');

  // Keep title under 120 chars
  let title = paper.title;
  if (title.length > 120) title = title.slice(0, 117) + '…';

  // Subtitle is the short plain-English one-liner
  let subtitle = paper.subtitle || '';
  // Budget: 300 total - title+newlines+url+tags ~= remainder for subtitle
  const overhead = `${title}\n\n\n\n${url}\n${tagLine}`.length;
  const maxSubtitle = 295 - overhead;
  if (subtitle.length > maxSubtitle) subtitle = subtitle.slice(0, maxSubtitle - 1) + '…';

  const text = `${title}\n\n${subtitle}\n\n${url}\n${tagLine}`;
  return { text, url, tags };
}

function buildFacets(text, url, tags) {
  const enc = new TextEncoder();
  const facets = [];

  // Link facet for the URL
  const urlIndex = text.lastIndexOf(url);
  if (urlIndex !== -1) {
    const byteStart = enc.encode(text.slice(0, urlIndex)).length;
    facets.push({
      $type: 'app.bsky.richtext.facet',
      index: { byteStart, byteEnd: byteStart + enc.encode(url).length },
      features: [{ $type: 'app.bsky.richtext.facet#link', uri: url }],
    });
  }

  // Tag facets for each hashtag
  for (const tag of tags) {
    const hashTag = `#${tag}`;
    const idx = text.lastIndexOf(hashTag);
    if (idx === -1) continue;
    const byteStart = enc.encode(text.slice(0, idx)).length;
    facets.push({
      $type: 'app.bsky.richtext.facet',
      index: { byteStart, byteEnd: byteStart + enc.encode(hashTag).length },
      features: [{ $type: 'app.bsky.richtext.facet#tag', tag }],
    });
  }

  return facets;
}

async function createPost(session, text, facets) {
  const res = await fetch(`${BSKY_API}/com.atproto.repo.createRecord`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.accessJwt}`,
    },
    body: JSON.stringify({
      repo: session.did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text,
        facets,
        langs: ['en'],
        createdAt: new Date().toISOString(),
      },
    }),
  });
  if (!res.ok) throw new Error(`Post failed: ${res.status} ${await res.text()}`);
  return res.json();
}

async function main() {
  if (!IDENTIFIER || !APP_PASSWORD) {
    console.log('BSKY_IDENTIFIER or BSKY_APP_PASSWORD not set — skipping.');
    return;
  }

  const papers = JSON.parse(await fs.readFile(DATA_PATH, 'utf8'));

  // Find papers fetched in the last 13 hours (covers one run with buffer)
  const cutoff = Date.now() - 13 * 60 * 60 * 1000;
  const recent = papers
    .filter(p => p.slug && p.fetchedAt && new Date(p.fetchedAt).getTime() > cutoff)
    .sort((a, b) => new Date(b.fetchedAt) - new Date(a.fetchedAt));

  if (recent.length === 0) {
    console.log('No new papers in the last 13 hours — skipping Bluesky post.');
    return;
  }

  // Prefer AI papers; fall back to the most recent paper from any category
  const paper = recent.find(p => p.categoryLabel === 'AI') || recent[0];
  const { text, url, tags } = buildText(paper);
  const facets = buildFacets(text, url, tags);

  console.log(`Posting to Bluesky: "${paper.title}"`);

  const session = await authenticate();
  const result = await createPost(session, text, facets);
  console.log('Posted:', result.uri);
}

main().catch(err => { console.error(err); process.exit(1); });
