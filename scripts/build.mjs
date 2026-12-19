// Draws the profile as a 19" rack and refreshes the README's dynamic list.
// No dependencies: Node 20+ (global fetch).
//
//   GITHUB_TOKEN / PROFILE_TOKEN  token for the GitHub GraphQL API
//   OFFLINE=1                     skip the network, rebuild from data/cache.json

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, 'data', 'cache.json');
const cfg = JSON.parse(await readFile(path.join(ROOT, 'profile.config.json'), 'utf8'));
const TOKEN = process.env.PROFILE_TOKEN || process.env.GITHUB_TOKEN || '';
const OFFLINE = process.env.OFFLINE === '1';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r1 = (n) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------- data

async function api(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { 'User-Agent': 'profile-rack', ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}), ...(init.headers || {}) },
  });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res;
}

async function fetchCalendar() {
  if (!TOKEN) throw new Error('GraphQL needs a token');
  const query = `query($login:String!){user(login:$login){contributionsCollection{
    contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}}}}`;
  const json = await (await api('https://api.github.com/graphql', {
    method: 'POST', body: JSON.stringify({ query, variables: { login: cfg.login } }),
  })).json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  const cal = json.data.user.contributionsCollection.contributionCalendar;
  return { total: cal.totalContributions, days: cal.weeks.flatMap((w) => w.contributionDays).map((d) => ({ date: d.date, n: d.contributionCount })) };
}

const decode = (s) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').trim();

async function fetchBlog() {
  const page = (url) => fetch(url, { headers: { 'User-Agent': 'profile-rack' } }).then((r) => {
    if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
    return r.text();
  });
  const origin = new URL(cfg.blog).origin;
  const html = await page(cfg.blog);
  const slugs = [...new Set([...html.matchAll(/href="(\/blog\/[a-z0-9-]+)"/gi)].map((m) => m[1]))].slice(0, 6);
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
  return posts.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4);
}

async function loadData() {
  let cache = {};
  try { cache = JSON.parse(await readFile(CACHE, 'utf8')); } catch { /* first run */ }
  if (OFFLINE) return cache;
  for (const [key, fn] of Object.entries({ calendar: fetchCalendar, blog: fetchBlog })) {
    try { cache[key] = await fn(); } catch (e) { console.warn(`[${key}] kept cached value:`, e.message); }
  }
  delete cache.repos;
  await mkdir(path.dirname(CACHE), { recursive: true });
  await writeFile(CACHE, JSON.stringify(cache, null, 2) + '\n');
  return cache;
}

function stats(cal) {
  const days = cal?.days ?? [];
  let last = -1;
  for (let i = days.length - 1; i >= 0; i--) if (days[i].n > 0) { last = i; break; }
  const idle = last < 0 ? Infinity : days.length - 1 - last;
  let best = 0;
  let run = 0;
  for (const d of days) { run = d.n > 0 ? run + 1 : 0; best = Math.max(best, run); }
  const weeks = [];
  for (let end = days.length; end > 0 && weeks.length < 52; end -= 7) {
    const chunk = days.slice(Math.max(0, end - 7), end);
    weeks.unshift({ n: chunk.reduce((a, d) => a + d.n, 0), from: chunk[0].date, to: chunk.at(-1).date });
  }
  return { days, weeks, idle, best, total: cal?.total ?? 0 };
}

// ---------------------------------------------------------------- drawing kit

const FONT_FILES = {
  'Barlow Condensed': [[500, 'barlow-condensed-latin-500-normal.woff2'], [700, 'barlow-condensed-latin-700-normal.woff2']],
  Barlow: [[400, 'barlow-latin-400-normal.woff2'], [600, 'barlow-latin-600-normal.woff2']],
};

async function fontFaces() {
  let css = '';
  for (const [family, files] of Object.entries(FONT_FILES)) {
    for (const [weight, file] of files) {
      const b64 = (await readFile(path.join(ROOT, 'scripts', 'fonts', file))).toString('base64');
      css += `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/woff2;base64,${b64}) format('woff2')}`;
    }
  }
  return css;
}

// Rough advance widths (em) for Barlow, only used to size label tapes; the
// text is then fitted exactly with textLength so the tape always matches.
function textWidth(s, size, condensed) {
  let w = 0;
  for (const ch of s) {
    if (ch === ' ') w += condensed ? 0.2 : 0.23;
    else if (/[ilj'.,:;!|]/.test(ch)) w += 0.24;
    else if (/[frt]/.test(ch)) w += condensed ? 0.3 : 0.36;
    else if (/[mwMW]/.test(ch)) w += condensed ? 0.66 : 0.8;
    else if (/[A-Z&]/.test(ch)) w += condensed ? 0.5 : 0.62;
    else if (/[0-9]/.test(ch)) w += condensed ? 0.44 : 0.56;
    else w += condensed ? 0.44 : 0.52;
  }
  return w * size;
}

const COLORS = {
  metal: '#3a3d42', metalHi: '#4a4e54', metalLo: '#2a2c30',
  panel: '#26282c', panelHi: '#33363b', panelLo: '#1b1c1f',
  rail: '#1c1d20', hole: '#0c0c0d', port: '#0e0f11',
  silk: '#c9ccd1', silkDim: '#8a8f97',
  tape: '#f6f6f2', ink: '#1b1b1b',
  ledOff: '#3b3f3a', green: '#4fdc6c', amber: '#f4b23a', red: '#ef5b4c',
};
// Cat6 patch cord colours, one per activity band of a week.
const CORDS = [
  { min: 1, color: '#a7abb1', label: '1–4' },
  { min: 5, color: '#2f6fc0', label: '5–14' },
  { min: 15, color: '#3a9a5c', label: '15–39' },
  { min: 40, color: '#e3b632', label: '40+' },
];
const cordFor = (n) => [...CORDS].reverse().find((c) => n >= c.min);

function tape(x, y, text, { size = 14, condensed = false, weight = 600, padX = 7, h, tilt = 0 } = {}) {
  const tw = textWidth(text, size, condensed);
  const height = h ?? Math.round(size * 1.7);
  const w = tw + padX * 2;
  const family = condensed ? 'Barlow Condensed' : 'Barlow';
  return {
    w,
    svg: `<g transform="rotate(${tilt} ${r1(x + w / 2)} ${r1(y + height / 2)})">
      <rect x="${r1(x + 0.8)}" y="${r1(y + 1.2)}" width="${r1(w)}" height="${height}" fill="#000" opacity="0.35"/>
      <rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${height}" fill="${COLORS.tape}"/>
      <rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="1" fill="#fff" opacity="0.8"/>
      <text x="${r1(x + padX)}" y="${r1(y + height / 2 + size * 0.35)}" textLength="${r1(tw)}" lengthAdjust="spacing"
        font-family="${family}" font-weight="${weight}" font-size="${size}" fill="${COLORS.ink}">${esc(text)}</text>
    </g>`,
  };
}

function screw(cx, cy) {
  return `<circle cx="${cx}" cy="${cy}" r="5.2" fill="#9ea2a8"/><circle cx="${cx}" cy="${cy}" r="5.2" fill="none" stroke="#5d6167" stroke-width="1"/>
    <path d="M${cx - 3},${cy} h6 M${cx},${cy - 3} v6" stroke="#4a4d52" stroke-width="1.4"/>`;
}

// One rack unit faceplate with ears and screws.
function faceplate(y, units, kind = 'metal') {
  const h = units * U - 2;
  const [base, hi, lo] = kind === 'metal' ? [COLORS.metal, COLORS.metalHi, COLORS.metalLo] : [COLORS.panel, COLORS.panelHi, COLORS.panelLo];
  return `<g>
    <rect x="${EAR_L}" y="${y + 1}" width="${EAR_R - EAR_L}" height="${h}" fill="${base}"/>
    <rect x="${EAR_L}" y="${y + 1}" width="${EAR_R - EAR_L}" height="1.5" fill="${hi}"/>
    <rect x="${EAR_L}" y="${y + h - 0.5}" width="${EAR_R - EAR_L}" height="1.5" fill="${lo}"/>
    <rect x="${FACE_L}" y="${y + 1}" width="1" height="${h}" fill="${lo}"/>
    <rect x="${FACE_R - 1}" y="${y + 1}" width="1" height="${h}" fill="${lo}"/>
    ${screw((EAR_L + FACE_L) / 2, y + 1 + U / 2 - 1)}${screw((EAR_R + FACE_R) / 2, y + 1 + U / 2 - 1)}
    ${units > 1 ? screw((EAR_L + FACE_L) / 2, y + h - U / 2 + 1) + screw((EAR_R + FACE_R) / 2, y + h - U / 2 + 1) : ''}
  </g>`;
}

function silk(x, y, text, { size = 9.5, anchor = 'start', fill = COLORS.silk, weight = 500, spacing = 0.4 } = {}) {
  return `<text x="${r1(x)}" y="${r1(y)}" text-anchor="${anchor}" font-family="Barlow Condensed" font-weight="${weight}" font-size="${size}" letter-spacing="${spacing}" fill="${fill}">${esc(text)}</text>`;
}

function led(cx, cy, color, blink) {
  if (!color) return `<rect x="${r1(cx - 3)}" y="${r1(cy - 2)}" width="6" height="4" rx="1" fill="${COLORS.ledOff}"/>`;
  const anim = blink
    ? `<animate attributeName="opacity" dur="${blink.dur}s" begin="${blink.begin}s" repeatCount="indefinite" calcMode="discrete" keyTimes="${blink.keyTimes}" values="${blink.values}"/>`
    : '';
  return `<g><rect x="${r1(cx - 7)}" y="${r1(cy - 5)}" width="14" height="10" rx="5" fill="${color}" opacity="0.18">${anim}</rect>
    <rect x="${r1(cx - 3)}" y="${r1(cy - 2)}" width="6" height="4" rx="1" fill="${color}">${anim}</rect></g>`;
}

// Irregular disk-activity flicker: busier days flicker faster.
function flicker(n, seed) {
  const rnd = (k) => { const x = Math.sin(seed * 91.7 + k * 12.9) * 43758.5; return x - Math.floor(x); };
  const steps = 10;
  const keyTimes = [];
  const values = [];
  for (let k = 0; k < steps; k++) { keyTimes.push((k / steps).toFixed(2)); values.push(rnd(k) < 0.35 ? 0.15 : 1); }
  return { dur: r1(Math.max(0.9, 3.2 - Math.log2(n + 1) * 0.45)), begin: r1(rnd(99) * 2), keyTimes: keyTimes.join(';'), values: values.join(';') };
}

// ---------------------------------------------------------------- rack

const W = 900;
const U = 80;
const TOP = 16;
const EAR_L = 12;
const EAR_R = 888;
const FACE_L = 44;
const FACE_R = 856;
const DAYS = ['dim', 'lun', 'mar', 'mer', 'jeu', 'ven', 'sam'];
const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const shortDate = (iso) => { const [, m, d] = iso.split('-'); return `${+d} ${MONTHS[+m - 1]}`; };

function server(y, st) {
  let s = faceplate(y, 2, 'metal');
  const h = 2 * U - 2;

  // vent slots behind the label area
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 34; col++) {
      s += `<rect x="${60 + col * 9}" y="${y + 104 + row * 13}" width="4" height="8" rx="2" fill="${COLORS.metalLo}"/>`;
    }
  }
  s += silk(62, y + 22, cfg.hostname, { size: 10.5, weight: 700, spacing: 1.6, fill: COLORS.silkDim });

  const name = tape(58, y + 34, cfg.name, { size: 31, condensed: true, weight: 700, padX: 10, h: 44, tilt: -0.6 });
  s += name.svg;
  s += tape(62, y + 84, cfg.role, { size: 13, weight: 600, padX: 7, h: 22, tilt: 0.4 }).svg;

  // power button, its ring tells whether something was pushed lately
  const status = st.idle <= 2 ? COLORS.green : st.idle <= 6 ? COLORS.amber : COLORS.red;
  const px = 404;
  const py = y + 58;
  s += `<circle cx="${px}" cy="${py}" r="15" fill="${COLORS.metalLo}"/>
    <circle cx="${px}" cy="${py}" r="12" fill="none" stroke="${status}" stroke-width="2"/>
    <circle cx="${px}" cy="${py}" r="16" fill="none" stroke="${status}" stroke-width="5" opacity="0.12"/>
    <path d="M${px},${py - 6} v6 M${px - 4.5},${py - 3.5} a6,6 0 1,0 9,0" fill="none" stroke="${COLORS.silk}" stroke-width="1.6" stroke-linecap="round"/>`;
  s += `<rect x="${px - 13}" y="${y + 98}" width="26" height="40" rx="3" fill="${COLORS.metalLo}"/>
    <rect x="${px - 7}" y="${y + 104}" width="14" height="6" rx="1" fill="#111"/>
    <rect x="${px - 7}" y="${y + 116}" width="14" height="6" rx="1" fill="#111"/>
    <rect x="${px - 7}" y="${y + 128}" width="14" height="5" rx="1" fill="#111"/>`;

  // drive bays: the last seven days, one caddy each
  const last7 = st.days.slice(-7);
  const bayW = 58;
  const bx0 = 444;
  last7.forEach((d, i) => {
    const x = bx0 + i * (bayW + 1.5);
    const by = y + 10;
    const bh = h - 20;
    s += `<rect x="${x}" y="${by}" width="${bayW}" height="${bh}" rx="2" fill="${COLORS.metalLo}"/>
      <rect x="${x + 3}" y="${by + 3}" width="${bayW - 6}" height="${bh - 6}" rx="1.5" fill="#303338"/>`;
    for (let v = 0; v < 9; v++) {
      s += `<rect x="${x + 9}" y="${by + 34 + v * 7}" width="${bayW - 18}" height="3" rx="1.5" fill="${COLORS.metalLo}"/>`;
    }
    s += `<rect x="${x + 8}" y="${by + bh - 24}" width="${bayW - 16}" height="12" rx="2" fill="#4c5057"/>`;
    s += led(x + 15, by + 15, d.n > 0 ? COLORS.green : null, d.n > 0 ? flicker(d.n, i + 1) : null);
    s += led(x + bayW - 15, by + 15, COLORS.green, null).replace(/opacity="0.18"/, 'opacity="0"');
    const label = `${DAYS[new Date(d.date + 'T12:00:00Z').getUTCDay()]} ${+d.date.slice(8)}`;
    s += tape(x + 7, by + bh - 44, label, { size: 11, condensed: true, weight: 700, padX: 4, h: 15 }).svg;
  });
  return s;
}

function patchPanel(y, weeks, offset, current) {
  let s = faceplate(y, 1, 'panel');
  const first = weeks[0];
  const last = weeks.at(-1);
  if (first) s += tape(56, y + 27, `${shortDate(first.from)} – ${shortDate(last.to)}`, { size: 12, condensed: true, weight: 700, padX: 5, h: 18 }).svg;
  const x0 = 190;
  const pitch = 25.4;
  const cords = [];
  weeks.forEach((w, i) => {
    const cx = x0 + i * pitch;
    const py = y + 34;
    s += silk(cx, y + 20, String(offset + i + 1), { size: 8.5, anchor: 'middle', fill: COLORS.silkDim, spacing: 0 });
    s += `<path d="M${r1(cx - 8)},${py} h16 v13 h-5 v3 h-6 v-3 h-5 z" fill="${COLORS.port}"/>
      <rect x="${r1(cx - 5)}" y="${py + 2}" width="10" height="1.5" fill="#b08a3a" opacity="0.7"/>`;
    const cord = cordFor(w.n);
    const live = current && i === weeks.length - 1 && w.n > 0;
    s += led(cx + 6.5, py - 4, cord ? COLORS.green : null, live ? flicker(w.n, 77) : null).replace(/width="6" height="4"/g, 'width="4" height="3"');
    if (cord) cords.push({ cx, color: cord.color, y: py });
  });
  return { svg: s, cords };
}

function manager(y, cords) {
  let s = faceplate(y, 1, 'panel');
  const slotY = y + 24;
  s += `<rect x="${FACE_L + 14}" y="${slotY}" width="${FACE_R - FACE_L - 28}" height="34" rx="3" fill="#0d0e10"/>`;
  // brush strip
  for (let x = FACE_L + 16; x < FACE_R - 16; x += 3) {
    s += `<rect x="${x}" y="${slotY + 14}" width="1.2" height="6" fill="#2b2d31"/>`;
  }
  // D-rings the cords are dressed into
  const rings = [210, 360, 510, 660, 800];
  const nearest = (x) => rings.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a));
  const paths = cords.map((c) => {
    const ring = nearest(c.cx);
    const pull = (ring - c.cx) * 0.75;
    const yb = c.y + 20;
    return `<rect x="${r1(c.cx - 7)}" y="${r1(c.y + 2)}" width="14" height="19" rx="2" fill="${c.color}"/>
      <rect x="${r1(c.cx - 7)}" y="${r1(c.y + 2)}" width="14" height="3" fill="#fff" opacity="0.18"/>
      <rect x="${r1(c.cx - 2.5)}" y="${r1(c.y + 21)}" width="5" height="5" fill="${c.color}" opacity="0.85"/>
      <path d="M${r1(c.cx)},${r1(yb + 4)} C${r1(c.cx)},${r1(yb + 30)} ${r1(c.cx + pull)},${r1(slotY - 6)} ${r1(c.cx + pull)},${r1(slotY + 20)}"
        fill="none" stroke="#000" stroke-opacity="0.35" stroke-width="5.5" stroke-linecap="round"/>
      <path d="M${r1(c.cx)},${r1(yb + 4)} C${r1(c.cx)},${r1(yb + 30)} ${r1(c.cx + pull)},${r1(slotY - 6)} ${r1(c.cx + pull)},${r1(slotY + 20)}"
        fill="none" stroke="${c.color}" stroke-width="3.8" stroke-linecap="round"/>`;
  }).join('');
  s += paths;
  for (const rx of rings) {
    s += `<path d="M${rx - 16},${slotY + 30} v-14 a16,16 0 0,1 32,0 v14" fill="none" stroke="#5a5e64" stroke-width="5"/>
      <path d="M${rx - 16},${slotY + 30} v-14 a16,16 0 0,1 32,0 v14" fill="none" stroke="#7b8087" stroke-width="1.5"/>`;
  }
  return s;
}

// 1U blanking panel carrying the cord colour code and the year's totals.
function blank(y, st) {
  let s = faceplate(y, 1, 'metal');
  for (let col = 0; col < 88; col++) s += `<rect x="${FACE_L + 16 + col * 8.6}" y="${y + 10}" width="3.4" height="10" rx="1.7" fill="${COLORS.metalLo}"/>`;
  let lx = 62;
  const ly = y + 52;
  for (const c of CORDS) {
    s += `<rect x="${lx}" y="${ly - 9}" width="16" height="11" rx="2" fill="${c.color}"/>`;
    s += silk(lx + 22, ly + 1, c.label, { size: 13, weight: 700, spacing: 0.3 });
    lx += 22 + textWidth(c.label, 13, true) + 18;
  }
  s += silk(lx + 2, ly + 1, 'contributions par semaine', { size: 13, fill: COLORS.silkDim, spacing: 0.3 });
  const total = `${st.total.toLocaleString('fr-FR').replace(/\s/g, ' ')} contributions en un an`;
  const record = `record : ${st.best} jours d'affilée`;
  const opts = { size: 13, condensed: true, weight: 700, padX: 6, h: 20 };
  const recW = tape(0, 0, record, opts).w;
  const totW = tape(0, 0, total, opts).w;
  s += tape(FACE_R - 18 - recW - 12 - totW, ly - 15, total, { ...opts, tilt: 0.5 }).svg;
  s += tape(FACE_R - 18 - recW, ly - 15, record, { ...opts, tilt: -0.7 }).svg;
  return s;
}

async function rack(data) {
  const st = stats(data.calendar);
  const half = Math.ceil(st.weeks.length / 2);
  const units = 7;
  const H = TOP * 2 + units * U;

  let body = '';
  // rails with square cage-nut holes, three per unit
  for (const x of [0, W - 32]) {
    body += `<rect x="${x}" y="0" width="32" height="${H}" fill="${COLORS.rail}"/>`;
    for (let u = 0; u < units; u++) {
      for (const k of [0.18, 0.5, 0.82]) {
        body += `<rect x="${x + 12}" y="${r1(TOP + u * U + k * U - 4)}" width="8" height="8" fill="${COLORS.hole}"/>`;
      }
    }
  }
  body += `<rect x="0" y="0" width="${W}" height="${TOP}" fill="${COLORS.rail}"/><rect x="0" y="${H - TOP}" width="${W}" height="${TOP}" fill="${COLORS.rail}"/>`;
  body += `<rect x="32" y="${TOP}" width="${W - 64}" height="${H - TOP * 2}" fill="#111214"/>`;

  body += server(TOP, st);

  const a = patchPanel(TOP + 2 * U, st.weeks.slice(0, half), 0, false);
  const b = patchPanel(TOP + 4 * U, st.weeks.slice(half), half, true);
  body += a.svg;
  body += manager(TOP + 3 * U, a.cords);

  body += b.svg;
  body += manager(TOP + 5 * U, b.cords);
  body += blank(TOP + 6 * U, st);

  const fonts = await fontFaces();
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(cfg.name)}, ${esc(cfg.role)}">
  <title>${esc(cfg.name)}, ${esc(cfg.role)}. ${st.total} contributions sur les 52 dernières semaines.</title>
  <style>${fonts}</style>
  ${body}
</svg>
`;
}

// ---------------------------------------------------------------- README

function replaceBlock(md, name, content) {
  const re = new RegExp(`(<!-- ${name}:START -->)[\\s\\S]*?(<!-- ${name}:END -->)`);
  if (!re.test(md)) throw new Error(`marker ${name} missing in README.md`);
  return md.replace(re, `$1\n${content}\n$2`);
}

async function main() {
  const data = await loadData();
  await mkdir(path.join(ROOT, 'assets'), { recursive: true });
  await writeFile(path.join(ROOT, 'assets', 'rack.svg'), await rack(data));
  for (const old of ['header', 'supervision', 'stack', 'card-1', 'card-2', 'card-3', 'card-4']) {
    await rm(path.join(ROOT, 'assets', `${old}.svg`), { force: true });
  }

  const readmePath = path.join(ROOT, 'README.md');
  let md = await readFile(readmePath, 'utf8');
  const monthYear = (iso) => { const [y, m] = iso.split('-'); return `${MONTHS[+m - 1].replace('.', '')} ${y}`; };
  const posts = (data.blog ?? []).map((p) => `- [${p.title}](${p.url})${p.date ? `, ${monthYear(p.date)}` : ''}`);
  md = replaceBlock(md, 'BLOG', posts.length ? posts.join('\n') : `- [Le blog](${cfg.blog})`);
  await writeFile(readmePath, md);
  const st = stats(data.calendar);
  console.log(`ok: ${st.total} contributions, idle ${st.idle} d, ${posts.length} posts`);
}

await main();
