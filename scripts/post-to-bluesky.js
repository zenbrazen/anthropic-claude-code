import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_PATH = path.join(__dirname, '../data/papers.json');
const DOMAIN = 'https://paperplaine.com';
const BSKY_API = 'https://bsky.social/xrpc';

const IDENTIFIER = process.env.BSKY_IDENTIFIER;
const APP_PASSWORD = process.env.BSKY_APP_PASSWORD;

const CATEGORY_EMOJI = {
  'AI': '🤖',
  'Physics': '⚛️',
  'Math': '📐',
  'Biology': '🧬',
  'Economics': '📊',
  'Finance': '💹',
  'Comp Sci': '💻',
  'Engineering': '⚙️',
};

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
  const emoji = CATEGORY_EMOJI[paper.categoryLabel] || '📄';

  // Keep title under 120 chars
  let title = paper.title;
  if (title.length > 120) title = title.slice(0, 117) + '…';

  // Subtitle is the short plain-English one-liner
  let subtitle = paper.subtitle || '';
  // Budget: 300 total - emoji+title+newlines+url ~= remainder for subtitle
  const overhead = `${emoji} ${title}\n\n\n\n${url}`.length;
  const maxSubtitle = 295 - overhead;
  if (subtitle.length > maxSubtitle) subtitle = subtitle.slice(0, maxSubtitle - 1) + '…';

  const text = `${emoji} ${title}\n\n${subtitle}\n\n${url}`;
  return { text, url };
}

function buildFacets(text, url) {
  const enc = new TextEncoder();
  const urlIndex = text.lastIndexOf(url);
  if (urlIndex === -1) return [];
  const byteStart = enc.encode(text.slice(0, urlIndex)).length;
  const byteEnd = byteStart + enc.encode(url).length;
  return [{
    $type: 'app.bsky.richtext.facet',
    index: { byteStart, byteEnd },
    features: [{ $type: 'app.bsky.richtext.facet#link', uri: url }],
  }];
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

  const paper = recent[0];
  const { text, url } = buildText(paper);
  const facets = buildFacets(text, url);

  console.log(`Posting to Bluesky: "${paper.title}"`);

  const session = await authenticate();
  const result = await createPost(session, text, facets);
  console.log('Posted:', result.uri);
}

main().catch(err => { console.error(err); process.exit(1); });
