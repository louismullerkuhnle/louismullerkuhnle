// Renders the profile images (light and dark) and the README's project grid.
// No dependencies: Node 20+ (global fetch).
//
//   GITHUB_TOKEN / PROFILE_TOKEN  token for the GitHub GraphQL API
//   OFFLINE=1                     skip the network, rebuild from data/cache.json

import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(ROOT, 'assets');
const CACHE = path.join(ROOT, 'data', 'cache.json');
const cfg = JSON.parse(await readFile(path.join(ROOT, 'profile.config.json'), 'utf8'));
const TOKEN = process.env.PROFILE_TOKEN || process.env.GITHUB_TOKEN || '';
const OFFLINE = process.env.OFFLINE === '1';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r1 = (n) => Math.round(n * 10) / 10;
const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const frDate = (iso) => { const [y, m, d] = iso.split('-'); return `${+d} ${MONTHS[+m - 1]} ${y}`; };
const frNum = (n) => n.toLocaleString('fr-FR').replace(/\s/g, ' ');

// ---------------------------------------------------------------- data

async function fetchCalendar() {
  if (!TOKEN) throw new Error('GraphQL needs a token');
  const query = `query($login:String!){user(login:$login){contributionsCollection{
    contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}}}}`;
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { 'User-Agent': 'profile-readme', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ query, variables: { login: cfg.login } }),
  });
  if (!res.ok) throw new Error(`GraphQL HTTP ${res.status}`);
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  const cal = json.data.user.contributionsCollection.contributionCalendar;
  return { total: cal.totalContributions, days: cal.weeks.flatMap((w) => w.contributionDays).map((d) => ({ date: d.date, n: d.contributionCount })) };
}

const decode = (s) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').trim();

async function fetchBlog() {
  const page = async (url) => {
    const r = await fetch(url, { headers: { 'User-Agent': 'profile-readme' } });
    if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
    return r.text();
  };
  const origin = new URL(cfg.blog).origin;
  const slugs = [...new Set([...(await page(cfg.blog)).matchAll(/href="(\/blog\/[a-z0-9-]+)"/gi)].map((m) => m[1]))].slice(0, 6);
  const posts = [];
  for (const slug of slugs) {
    try {
      const doc = await page(origin + slug);
      const title = decode((doc.match(/<title>([^<]*)<\/title>/i) || [])[1] || '').replace(/\s*[|–-]\s*(Blog|Louis Muller-Kuhnle).*$/i, '');
      const date = ((doc.match(/datetime="([^"]+)"/i) || [])[1] ?? '').slice(0, 10);
      if (title) posts.push({ url: origin + slug, title, date });
    } catch (e) {
      console.warn('blog post skipped:', slug, e.message);
    }
  }
  if (!posts.length) throw new Error('no blog post found');
  return posts.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
}

async function loadData() {
  let cache = {};
  try { cache = JSON.parse(await readFile(CACHE, 'utf8')); } catch { /* first run */ }
  if (OFFLINE) return cache;
  for (const [key, fn] of Object.entries({ calendar: fetchCalendar, blog: fetchBlog })) {
    try { cache[key] = await fn(); } catch (e) { console.warn(`[${key}] kept cached value:`, e.message); }
  }
  await mkdir(path.dirname(CACHE), { recursive: true });
  await writeFile(CACHE, JSON.stringify(cache, null, 2) + '\n');
  return cache;
}

// ---------------------------------------------------------------- style

const THEMES = {
  dark: { text: '#f0f3f6', muted: '#9198a1', faint: '#3d444d', border: '#30363d', accent: '#4493f8' },
  light: { text: '#1f2328', muted: '#59636e', faint: '#d1d9e0', border: '#d1d9e0', accent: '#0969da' },
};
const FONT = "Geist, 'Segoe UI', Helvetica, Arial, sans-serif";

const fontCache = {};
async function fontFaces(weights) {
  let css = '';
  for (const w of weights) {
    fontCache[w] ??= (await readFile(path.join(ROOT, 'scripts', 'fonts', `geist-sans-latin-${w}-normal.woff2`))).toString('base64');
    css += `@font-face{font-family:Geist;font-weight:${w};src:url(data:font/woff2;base64,${fontCache[w]}) format('woff2')}`;
  }
  return css;
}

// Approximate Geist advance widths (em), only used to wrap lines.
function width(s, size) {
  let w = 0;
  for (const ch of s) {
    if (ch === ' ') w += 0.27;
    else if (/[iljI'.,:;!|]/.test(ch)) w += 0.25;
    else if (/[frt]/.test(ch)) w += 0.36;
    else if (/[mwMW]/.test(ch)) w += 0.82;
    else if (/[A-Z0-9]/.test(ch)) w += 0.64;
    else w += 0.55;
  }
  return w * size;
}

function wrap(text, size, max, lines) {
  const out = [];
  let cur = '';
  for (const word of text.split(/\s+/)) {
    const next = cur ? `${cur} ${word}` : word;
    if (width(next, size) > max && cur) { out.push(cur); cur = word; } else cur = next;
  }
  if (cur) out.push(cur);
  if (out.length > lines) {
    out.length = lines;
    out[lines - 1] = out[lines - 1].replace(/\s*\S+$/, '') + '…';
  }
  return out;
}

// ---------------------------------------------------------------- hero

function stats(cal) {
  const days = (cal?.days ?? []).slice(-364);
  let best = 0;
  let run = 0;
  for (const d of days) { run = d.n > 0 ? run + 1 : 0; best = Math.max(best, run); }
  return { days, best, total: cal?.total ?? 0 };
}

async function hero(data, t) {
  const W = 900;
  const H = 330;
  const st = stats(data.calendar);
  const L = 4;
  const R = W - 4;

  // One bar per day, from the first contribution (at least four weeks, at
  // most 52): the chart fills the width instead of showing months of nothing.
  const firstActive = st.days.findIndex((d) => d.n > 0);
  const days = st.days.slice(Math.max(0, Math.min(firstActive < 0 ? 0 : firstActive - 2, st.days.length - 28)));
  const base = 296;
  const amp = 120;
  const max = Math.max(1, ...days.map((d) => d.n));
  const step = (R - L) / Math.max(1, days.length);
  const bw = r1(Math.max(1.2, Math.min(14, step * 0.62)));
  const peakIdx = days.reduce((m, d, i) => (d.n > days[m].n ? i : m), 0);
  let bars = '';
  let ticks = '';
  let peak = '';
  days.forEach((d, i) => {
    const x = r1(L + i * step + (step - bw) / 2);
    const today = i === days.length - 1;
    if (d.n > 0) {
      const h = Math.max(4, Math.sqrt(d.n / max) * amp);
      bars += `<rect x="${x}" y="${r1(base - h)}" width="${bw}" height="${r1(h)}" rx="${r1(Math.min(bw / 2, 3))}" fill="${today ? t.accent : t.text}"/>`;
      if (i === peakIdx) {
        const anchor = x > R - 60 ? 'end' : x < L + 60 ? 'start' : 'middle';
        const ax = anchor === 'end' ? x + bw : anchor === 'start' ? x : x + bw / 2;
        peak = `<text x="${r1(ax)}" y="${r1(base - h - 12)}" text-anchor="${anchor}" font-size="13" fill="${t.muted}"><tspan fill="${t.text}" font-weight="500">${d.n}</tspan> le ${frDate(d.date).replace(/ \d{4}$/, '')}</text>`;
      }
    } else {
      bars += `<rect x="${x}" y="${base - 2}" width="${bw}" height="2" rx="1" fill="${today ? t.accent : t.faint}"/>`;
    }
    if (d.date.endsWith('-01') || i === 0) {
      const label = d.date.endsWith('-01') ? MONTHS[+d.date.slice(5, 7) - 1] : frDate(d.date).replace(/ \d{4}$/, '');
      if (i === 0 || i > 3) ticks += `<text x="${x}" y="${base + 24}" font-size="12" fill="${t.muted}">${label}</text>`;
    }
  });
  ticks += `<text x="${R}" y="${base + 24}" text-anchor="end" font-size="12" fill="${t.accent}">aujourd'hui</text>`;

  const css = await fontFaces([400, 500, 600]);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(cfg.name)}, ${esc(cfg.role)}">
  <title>${esc(cfg.name)}, ${esc(cfg.role)} à ${esc(cfg.place)}. ${st.total} contributions sur les douze derniers mois.</title>
  <style>${css}
    .reveal{animation:sweep 1.6s cubic-bezier(.3,.7,.2,1) .2s both}
    @keyframes sweep{from{clip-path:inset(0 100% 0 0)}to{clip-path:inset(0 0 0 0)}}
    @media (prefers-reduced-motion:reduce){.reveal{animation:none}}
  </style>
  <g font-family="${FONT}">
    <text x="${L - 2}" y="74" font-size="58" font-weight="600" letter-spacing="-2" fill="${t.text}">${esc(cfg.name)}</text>
    <text x="${L}" y="112" font-size="21" font-weight="400" letter-spacing="-0.2" fill="${t.muted}">${esc(cfg.role)}, ${esc(cfg.place)}</text>

    <text x="${R}" y="44" text-anchor="end" font-size="30" font-weight="500" letter-spacing="-0.8" fill="${t.text}">${frNum(st.total)}</text>
    <text x="${R}" y="66" text-anchor="end" font-size="14" fill="${t.muted}">contributions sur 12 mois</text>
    <text x="${R}" y="108" text-anchor="end" font-size="30" font-weight="500" letter-spacing="-0.8" fill="${t.text}">${st.best} j</text>
    <text x="${R}" y="130" text-anchor="end" font-size="14" fill="${t.muted}">record de jours d'affilée</text>

    <g class="reveal">${bars}${peak}</g>
    ${ticks}
  </g>
</svg>
`;
}

// ---------------------------------------------------------------- cards

async function card({ title, desc, foot }, t) {
  const W = 440;
  const H = 156;
  const titleLines = wrap(title, 19, W - 48, desc ? 1 : 2);
  const descLines = desc ? wrap(desc, 14, W - 48, 3) : [];
  const css = await fontFaces([400, 600]);
  let y = 46;
  let body = titleLines.map((l) => { const s = `<text x="24" y="${y}" font-size="19" font-weight="600" letter-spacing="-0.3" fill="${t.text}">${esc(l)}</text>`; y += 25; return s; }).join('');
  y += 2;
  body += descLines.map((l) => { const s = `<text x="24" y="${y}" font-size="14" fill="${t.muted}">${esc(l)}</text>`; y += 20; return s; }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">
  <title>${esc(title)}${desc ? `. ${esc(desc)}` : ''}</title>
  <style>${css}</style>
  <g font-family="${FONT}">
    <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" fill="none" stroke="${t.border}"/>
    ${body}
    <text x="24" y="${H - 22}" font-size="12.5" fill="${t.muted}">${esc(foot)}</text>
  </g>
</svg>
`;
}

// ---------------------------------------------------------------- README

function replaceBlock(md, name, content) {
  const re = new RegExp(`(<!-- ${name}:START -->)[\\s\\S]*?(<!-- ${name}:END -->)`);
  if (!re.test(md)) throw new Error(`marker ${name} missing in README.md`);
  return md.replace(re, `$1\n${content}\n$2`);
}

const picture = (name, alt, w) => `<picture><source media="(prefers-color-scheme: dark)" srcset="assets/${name}-dark.svg"><img src="assets/${name}-light.svg" width="${w}" alt="${esc(alt)}"></picture>`;

async function main() {
  const data = await loadData();
  await mkdir(ASSETS, { recursive: true });
  for (const f of await readdir(ASSETS)) await rm(path.join(ASSETS, f));

  const post = data.blog?.[0];
  const cards = [
    ...cfg.projects.map((p) => ({ title: p.title, desc: p.desc, foot: p.stack, link: p.link })),
    post
      ? { title: post.title, foot: `Article${post.date ? `, ${frDate(post.date)}` : ''}`, link: post.url }
      : { title: 'Blog', desc: 'Infra, homelab et supervision.', foot: 'Articles', link: cfg.blog },
  ];

  for (const [mode, t] of Object.entries(THEMES)) {
    await writeFile(path.join(ASSETS, `hero-${mode}.svg`), await hero(data, t));
    for (const [i, c] of cards.entries()) await writeFile(path.join(ASSETS, `card-${i + 1}-${mode}.svg`), await card(c, t));
  }

  const readmePath = path.join(ROOT, 'README.md');
  let md = await readFile(readmePath, 'utf8');
  md = replaceBlock(md, 'HERO', picture('hero', `${cfg.name}, ${cfg.role} à ${cfg.place}. Une barre par jour de contribution sur les douze derniers mois.`, '100%'));
  md = replaceBlock(md, 'CARDS', `<p>\n${cards.map((c, i) => `<a href="${c.link}">${picture(`card-${i + 1}`, c.title, '49%')}</a>`).join('\n')}\n</p>`);
  await writeFile(readmePath, md);
  console.log(`ok: ${stats(data.calendar).total} contributions, ${cards.length} cards`);
}

await main();
