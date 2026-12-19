// Generates the animated SVG panels of the profile README and refreshes its
// dynamic sections. No dependencies: Node 20+ (global fetch).
//
//   GITHUB_TOKEN / PROFILE_TOKEN  token used for the GitHub API (optional locally)
//   OFFLINE=1                     skip network, rebuild from data/cache.json

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(ROOT, 'assets');
const CACHE = path.join(ROOT, 'data', 'cache.json');
const cfg = JSON.parse(await readFile(path.join(ROOT, 'profile.config.json'), 'utf8'));
const TOKEN = process.env.PROFILE_TOKEN || process.env.GITHUB_TOKEN || '';
const OFFLINE = process.env.OFFLINE === '1';

// ---------------------------------------------------------------- palette
const C = {
  bg: '#0a0f1a', panel: '#0e1524', border: '#1c2a3f', grid: '#17233a',
  text: '#e6edf6', muted: '#8b9bb4', dim: '#4c5d78',
  ok: '#34d399', warn: '#fbbf24', bad: '#f87171', info: '#38bdf8', accent: '#a78bfa',
};
const SANS = "'Segoe UI', -apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif";
const MONO = "'JetBrains Mono', 'Cascadia Code', Consolas, 'DejaVu Sans Mono', monospace";
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r1 = (n) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------- data
async function gh(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      'User-Agent': 'profile-readme-builder',
      Accept: 'application/vnd.github+json',
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
      ...(init.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function fetchCalendar() {
  if (!TOKEN) throw new Error('no token, GraphQL needs one');
  const query = `query($login:String!){user(login:$login){contributionsCollection{
    contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}}}}`;
  const json = await gh('https://api.github.com/graphql', {
    method: 'POST',
    body: JSON.stringify({ query, variables: { login: cfg.login } }),
  });
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  const cal = json.data.user.contributionsCollection.contributionCalendar;
  return {
    total: cal.totalContributions,
    days: cal.weeks.flatMap((w) => w.contributionDays).map((d) => ({ date: d.date, n: d.contributionCount })),
  };
}

async function fetchRepos() {
  const repos = await gh(`https://api.github.com/users/${cfg.login}/repos?per_page=100&type=owner&sort=pushed`);
  return Object.fromEntries(
    repos.map((r) => [r.name, { stars: r.stargazers_count, pushed: r.pushed_at, lang: r.language, url: r.html_url }]),
  );
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'profile-readme-builder' } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.text();
}

const decode = (s) => s
  .replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').trim();
const meta = (html, key) => {
  const m = html.match(new RegExp(`<meta[^>]+(?:property|name)="${key}"[^>]+content="([^"]*)"`, 'i'))
    || html.match(new RegExp(`<meta[^>]+content="([^"]*)"[^>]+(?:property|name)="${key}"`, 'i'));
  return m ? decode(m[1]) : '';
};

async function fetchBlog() {
  const origin = new URL(cfg.blog).origin;
  const html = await fetchText(cfg.blog);
  const slugs = [...new Set([...html.matchAll(/href="(\/blog\/[a-z0-9-]+)"/gi)].map((m) => m[1]))].slice(0, 5);
  const posts = [];
  for (const slug of slugs) {
    try {
      const page = await fetchText(origin + slug);
      const title = (meta(page, 'og:title') || decode((page.match(/<title>([^<]*)<\/title>/i) || [])[1] || ''))
        .replace(/\s*[|–-]\s*(Blog|Louis Muller-Kuhnle).*$/i, '');
      const date = meta(page, 'article:published_time') || ((page.match(/datetime="([^"]+)"/i) || [])[1] ?? '');
      posts.push({ url: origin + slug, title, desc: meta(page, 'og:description') || meta(page, 'description'), date: date.slice(0, 10) });
    } catch (e) {
      console.warn('blog post skipped:', slug, e.message);
    }
  }
  if (!posts.length) throw new Error('no blog post found');
  posts.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return posts.slice(0, 3);
}

async function loadData() {
  let cache = {};
  try { cache = JSON.parse(await readFile(CACHE, 'utf8')); } catch { /* first run */ }
  if (OFFLINE) return cache;
  const tasks = { calendar: fetchCalendar, repos: fetchRepos, blog: fetchBlog };
  for (const [key, fn] of Object.entries(tasks)) {
    try { cache[key] = await fn(); } catch (e) { console.warn(`[${key}] kept cached value:`, e.message); }
  }
  await mkdir(path.dirname(CACHE), { recursive: true });
  await writeFile(CACHE, JSON.stringify(cache, null, 2) + '\n');
  return cache;
}

// ---------------------------------------------------------------- header
// Typed roles: each role gets a slot in one shared cycle, revealed and erased
// character by character with a discrete SMIL animation on a clip rect.
function typedRoles(roles, x, y, fs) {
  const cw = fs * 0.6; // textLength forces exactly this advance per glyph
  const tick = 0.07; // seconds per character
  const hold = 1.6;
  const slots = roles.map((r) => r.length * tick * 2 + hold + 0.4);
  const total = slots.reduce((a, b) => a + b, 0);
  let start = 0;
  let out = '';
  roles.forEach((role, i) => {
    const n = role.length;
    // frames: [time in s, clip width, cursor visible]; the cursor only shows during this role's slot
    const frames = [[0, 0, 0]];
    if (start === 0) frames[0][2] = 1; else frames.push([start, 0, 1]);
    for (let k = 1; k <= n; k++) frames.push([start + k * tick, k * cw, 1]);
    for (let k = n - 1; k >= 0; k--) frames.push([start + n * tick + hold + (n - k) * tick, k * cw, 1]);
    const end = start + slots[i];
    if (end < total - 1e-6) frames.push([end, 0, 0]);
    frames.push([total, 0, frames.at(-1)[2]]);
    const kt = frames.map(([t]) => (t / total).toFixed(4)).join(';');
    const vals = frames.map(([, w]) => r1(w)).join(';');
    const cx = frames.map(([, w]) => r1(x + w + 2)).join(';');
    const vis = frames.map(([, , v]) => v).join(';');
    out += `
    <clipPath id="role${i}"><rect x="${x}" y="${y - fs}" height="${fs * 1.4}" width="0">
      <animate attributeName="width" dur="${total}s" repeatCount="indefinite" calcMode="discrete" keyTimes="${kt}" values="${vals}"/>
    </rect></clipPath>
    <text x="${x}" y="${y}" clip-path="url(#role${i})" textLength="${r1(n * cw)}" lengthAdjust="spacingAndGlyphs"
      font-family="${MONO}" font-size="${fs}" fill="${C.info}">${esc(role)}</text>
    <rect y="${y - fs * 0.85}" width="${r1(fs * 0.55)}" height="${fs * 1.05}" fill="${C.info}" opacity="0">
      <animate attributeName="x" dur="${total}s" repeatCount="indefinite" calcMode="discrete" keyTimes="${kt}" values="${cx}"/>
      <animate attributeName="opacity" dur="${total}s" repeatCount="indefinite" calcMode="discrete" keyTimes="${kt}" values="${vis}"/>
    </rect>`;
    start += slots[i];
  });
  return out;
}

function topology(ox, oy) {
  // A small network map of the homelab, with packets travelling on the links.
  const N = {
    wan: [ox + 40, oy + 30, 'WAN', C.dim],
    gw: [ox + 40, oy + 105, 'UniFi GW', C.info],
    sw: [ox + 150, oy + 105, 'Switch · VLAN', C.info],
    pve: [ox + 270, oy + 105, 'Proxmox', C.accent],
    lxc: [ox + 360, oy + 40, 'LXC', C.ok],
    vm: [ox + 380, oy + 105, 'VM', C.ok],
    dk: [ox + 360, oy + 170, 'Docker', C.ok],
    cf: [ox + 150, oy + 30, 'CF Tunnel', C.warn],
    zbx: [ox + 150, oy + 180, 'Zabbix', C.warn],
  };
  const links = [['wan', 'gw'], ['gw', 'sw'], ['sw', 'pve'], ['pve', 'lxc'], ['pve', 'vm'], ['pve', 'dk'], ['cf', 'sw'], ['zbx', 'sw']];
  let s = '';
  links.forEach(([a, b], i) => {
    const [x1, y1] = N[a];
    const [x2, y2] = N[b];
    const d = `M${x1},${y1} L${x2},${y2}`;
    s += `<path d="${d}" stroke="${C.border}" stroke-width="1.5" fill="none"/>`;
    const dur = 1.6 + (i % 3) * 0.5;
    const color = N[b][3] === C.dim ? N[a][3] : N[b][3];
    s += `<circle r="2.6" fill="${color}"><animateMotion dur="${dur}s" begin="${(i * 0.37).toFixed(2)}s" repeatCount="indefinite" path="${d}"/>
      <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.15;0.85;1" dur="${dur}s" begin="${(i * 0.37).toFixed(2)}s" repeatCount="indefinite"/></circle>`;
  });
  for (const [key, [x, y, label, color]] of Object.entries(N)) {
    const delay = (x + y) % 7 / 3;
    s += `<g>
      <circle cx="${x}" cy="${y}" r="11" fill="${color}" opacity="0.12"><animate attributeName="r" values="9;14;9" dur="3s" begin="${delay.toFixed(2)}s" repeatCount="indefinite"/></circle>
      <circle cx="${x}" cy="${y}" r="6" fill="${C.panel}" stroke="${color}" stroke-width="2"/>
      <text x="${x}" y="${y + (key === 'wan' || key === 'cf' || key === 'lxc' ? -16 : 22)}" text-anchor="middle" font-family="${MONO}" font-size="10" fill="${C.muted}">${esc(label)}</text>
    </g>`;
  }
  return s;
}

function header(data) {
  const W = 900;
  const H = 250;
  const status = activityStatus(data.calendar);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(cfg.name)}">
  <title>${esc(cfg.name)} : ${esc(cfg.roles.join(', '))}</title>
  <defs>
    <linearGradient id="hbg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0d1526"/><stop offset="1" stop-color="${C.bg}"/></linearGradient>
    <pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="${C.grid}"/></pattern>
  </defs>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="14" fill="url(#hbg)" stroke="${C.border}"/>
  <rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="14" fill="url(#dots)" opacity="0.6"/>
  <g font-family="${MONO}" font-size="13">
    <text x="40" y="52" fill="${C.ok}">${esc(cfg.prompt.split('$')[0])}$<tspan fill="${C.muted}">${esc(cfg.prompt.split('$').slice(1).join('$'))}</tspan></text>
    <text x="40" y="74" fill="${C.dim}">up ${status.uptimeDays} jours · ${status.total} contributions · ${status.label.toLowerCase()}</text>
  </g>
  <text x="38" y="124" font-family="${SANS}" font-size="40" font-weight="700" fill="${C.text}">${esc(cfg.name)}</text>
  <g>${typedRoles(cfg.roles, 40, 162, 20)}</g>
  <g font-family="${SANS}" font-size="13" fill="${C.muted}">
    <circle cx="45" cy="205" r="4" fill="${status.color}"><animate attributeName="opacity" values="1;0.3;1" dur="2s" repeatCount="indefinite"/></circle>
    <text x="57" y="209">${esc(cfg.location)} · alternance Master Manager en Ingénierie Informatique</text>
    <text x="40" y="229" fill="${C.dim}">${esc(cfg.tagline)}</text>
  </g>
  <g>${topology(470, 25)}</g>
</svg>
`;
}

// ---------------------------------------------------------------- supervision panel
function activityStatus(cal) {
  const days = cal?.days ?? [];
  const today = days.at(-1)?.date;
  let last = -1;
  for (let i = days.length - 1; i >= 0; i--) if (days[i].n > 0) { last = i; break; }
  const idle = last < 0 ? 999 : days.length - 1 - last;
  // Streaks (today being empty does not break the current streak yet).
  let current = 0;
  for (let i = days.length - 1 - (days.at(-1)?.n ? 0 : 1); i >= 0 && days[i].n > 0; i--) current++;
  let best = 0;
  let run = 0;
  for (const d of days) { run = d.n > 0 ? run + 1 : 0; best = Math.max(best, run); }
  const peak = days.reduce((m, d) => (d.n > m.n ? d : m), { n: 0, date: '' });
  const first = days.find((d) => d.n > 0);
  const uptimeDays = first ? Math.round((Date.parse(today) - Date.parse(first.date)) / 864e5) : 0;
  const [label, color] = idle <= 2 ? ['OK', C.ok] : idle <= 6 ? ['WARNING', C.warn] : ['PROBLEM', C.bad];
  return { today, idle, current, best, peak, uptimeDays, label, color, total: cal?.total ?? 0 };
}

function smooth(points) {
  // Catmull-Rom to cubic Bezier, clamped so the curve never dips below its points' range.
  let d = `M${r1(points[0][0])},${r1(points[0][1])}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    const lo = Math.max(p1[1], p2[1]);
    c1[1] = Math.min(c1[1], lo);
    c2[1] = Math.min(c2[1], lo);
    d += ` C${r1(c1[0])},${r1(c1[1])} ${r1(c2[0])},${r1(c2[1])} ${r1(p2[0])},${r1(p2[1])}`;
  }
  return d;
}

const MONTHS = ['janv', 'févr', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'sept', 'oct', 'nov', 'déc'];
const frDate = (iso) => { const [y, m, d] = iso.split('-'); return `${+d} ${MONTHS[+m - 1]} ${y}`; };

function supervision(data) {
  const W = 900;
  const H = 400;
  const cal = data.calendar ?? { days: [], total: 0 };
  const st = activityStatus(cal);
  const days = cal.days;

  // weekly buckets, last 52 weeks ending today
  const weeks = [];
  for (let end = days.length; end > 0 && weeks.length < 52; end -= 7) {
    const chunk = days.slice(Math.max(0, end - 7), end);
    weeks.unshift({ n: chunk.reduce((a, d) => a + d.n, 0), active: chunk.filter((d) => d.n > 0).length, from: chunk[0].date });
  }
  const max = Math.max(1, ...weeks.map((w) => w.n));
  const gx = 40;
  const gy = 150;
  const gw = 560;
  const gh = 150;
  const scale = (n) => Math.sqrt(n) / Math.sqrt(max); // sqrt: quiet weeks stay visible next to big ones
  const step = gw / Math.max(1, weeks.length - 1);
  const pts = weeks.map((w, i) => [gx + i * step, gy + gh - scale(w.n) * gh]);
  const line = pts.length > 1 ? smooth(pts) : '';
  const area = line ? `${line} L${gx + gw},${gy + gh} L${gx},${gy + gh} Z` : '';

  let grid = '';
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    const y = r1(gy + gh - f * gh);
    const v = Math.round(f * f * max);
    grid += `<line x1="${gx}" x2="${gx + gw}" y1="${y}" y2="${y}" stroke="${C.grid}"/>
      <text x="${gx - 8}" y="${y + 4}" text-anchor="end" font-family="${MONO}" font-size="10" fill="${C.dim}">${v}</text>`;
  }
  let lastMonth = '';
  weeks.forEach((w, i) => {
    const m = w.from.slice(5, 7);
    if (m !== lastMonth && i > 0 && i % 1 === 0) {
      lastMonth = m;
      if (i < weeks.length - 2) {
        grid += `<text x="${r1(gx + i * step)}" y="${gy + gh + 16}" text-anchor="middle" font-family="${MONO}" font-size="10" fill="${C.dim}">${MONTHS[+m - 1]}</text>`;
      }
    } else if (i === 0) lastMonth = m;
  });

  // availability strip: one cell per week, coloured by how many days had activity
  const cellW = gw / 52;
  const avail = weeks.map((w, i) => {
    const color = w.n === 0 ? C.bad : w.active >= 3 ? C.ok : C.warn;
    const op = w.n === 0 ? 0.35 : 0.9;
    return `<rect x="${r1(gx + i * cellW + 0.8)}" y="${gy + gh + 30}" width="${r1(cellW - 1.6)}" height="16" rx="2" fill="${color}" opacity="0">
      <animate attributeName="opacity" from="0" to="${op}" dur="0.3s" begin="${(0.6 + i * 0.025).toFixed(3)}s" fill="freeze"/></rect>`;
  }).join('');
  const upWeeks = weeks.filter((w) => w.n > 0).length;
  const availability = weeks.length ? (100 * upWeeks / weeks.length).toFixed(1) : '0.0';

  // stat tiles
  const tiles = [
    ['Contributions 12 mois', st.total.toLocaleString('fr-FR').replace(/\u202f|\u00a0/g, ' '), C.text],
    ['Série en cours', `${st.current} j`, st.current > 0 ? C.ok : C.muted],
    ['Record de série', `${st.best} j`, C.text],
    ['Jour le plus actif', `${st.peak.n}`, C.text, st.peak.date ? frDate(st.peak.date) : ''],
  ];
  const tilesSvg = tiles.map(([label, value, color, sub], i) => {
    const x = 640;
    const y = 84 + i * 52;
    return `<g>
      <text x="${x}" y="${y}" font-family="${SANS}" font-size="10.5" letter-spacing="0.6" fill="${C.dim}">${esc(label.toUpperCase())}</text>
      <text x="${x}" y="${y + 24}" font-family="${MONO}" font-size="21" font-weight="700" fill="${color}">${esc(value)}</text>
      ${sub ? `<text x="${x + 228}" y="${y + 22}" text-anchor="end" font-family="${MONO}" font-size="10.5" fill="${C.dim}">${esc(sub)}</text>` : ''}
    </g>`;
  }).join('');

  // event log, Zabbix style
  const events = days.filter((d) => d.n > 0).slice(-4).reverse();
  const sev = (n) => (n >= 10 ? ['HIGH', C.accent] : n >= 4 ? ['AVG', C.info] : ['INFO', C.muted]);
  const log = events.map((d, i) => {
    const [s, c] = sev(d.n);
    const y = 326 + i * 18;
    return `<g font-family="${MONO}" font-size="11">
      <text x="640" y="${y}" fill="${C.dim}">${d.date.slice(5)}</text>
      <rect x="682" y="${y - 10}" width="38" height="13" rx="3" fill="${c}" opacity="0.15"/>
      <text x="701" y="${y}" text-anchor="middle" font-size="9" fill="${c}">${s}</text>
      <text x="728" y="${y}" fill="${C.muted}">${d.n} contribution${d.n > 1 ? 's' : ''}</text>
    </g>`;
  }).join('');

  const statusText = st.idle === 0 ? 'actif aujourd\'hui' : st.idle === 1 ? 'dernier commit hier' : st.idle > 365 ? 'aucune activité' : `aucun commit depuis ${st.idle} j`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Supervision de l'activité GitHub">
  <title>Supervision : ${st.total} contributions sur 12 mois, statut ${st.label}</title>
  <defs>
    <linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.ok}" stop-opacity="0.35"/><stop offset="1" stop-color="${C.ok}" stop-opacity="0"/></linearGradient>
    <clipPath id="reveal"><rect x="${gx - 4}" y="${gy - 10}" height="${gh + 20}" width="0"><animate attributeName="width" from="0" to="${gw + 8}" dur="1.6s" begin="0.2s" fill="freeze" calcMode="spline" keySplines="0.4 0 0.2 1" keyTimes="0;1"/></rect></clipPath>
  </defs>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="14" fill="${C.bg}" stroke="${C.border}"/>

  <text x="40" y="44" font-family="${MONO}" font-size="16" font-weight="700" fill="${C.text}">host: <tspan fill="${C.info}">${esc(cfg.login)}</tspan></text>
  <text x="40" y="66" font-family="${SANS}" font-size="12" fill="${C.muted}">Contributions hebdomadaires · 52 semaines · échelle racine</text>
  <g>
    <rect x="40" y="82" width="${st.label.length * 9 + 26}" height="24" rx="12" fill="${st.color}" opacity="0.14"/>
    <circle cx="54" cy="94" r="4" fill="${st.color}"><animate attributeName="opacity" values="1;0.25;1" dur="1.6s" repeatCount="indefinite"/></circle>
    <text x="64" y="98.5" font-family="${MONO}" font-size="12" font-weight="700" fill="${st.color}">${st.label}</text>
    <text x="${st.label.length * 9 + 78}" y="98.5" font-family="${SANS}" font-size="12" fill="${C.muted}">${esc(statusText)}</text>
  </g>
  <text x="${gx + gw}" y="98.5" text-anchor="end" font-family="${MONO}" font-size="11" fill="${C.dim}">disponibilité <tspan fill="${C.text}" font-weight="700">${availability}%</tspan></text>

  ${grid}
  <g clip-path="url(#reveal)">
    <path d="${area}" fill="url(#fill)"/>
    <path d="${line}" fill="none" stroke="${C.ok}" stroke-width="2" stroke-linejoin="round"/>
    ${pts.length ? `<circle cx="${r1(pts.at(-1)[0])}" cy="${r1(pts.at(-1)[1])}" r="4" fill="${C.ok}"/>` : ''}
  </g>
  ${pts.length ? `<circle cx="${r1(pts.at(-1)[0])}" cy="${r1(pts.at(-1)[1])}" r="4" fill="none" stroke="${C.ok}"><animate attributeName="r" values="4;12" dur="1.8s" begin="1.8s" repeatCount="indefinite"/><animate attributeName="opacity" values="0.9;0" dur="1.8s" begin="1.8s" repeatCount="indefinite"/></circle>` : ''}
  ${avail}
  <text x="${gx}" y="${gy + gh + 64}" font-family="${SANS}" font-size="10.5" fill="${C.dim}">
    <tspan fill="${C.ok}">■</tspan> 3+ jours actifs   <tspan fill="${C.warn}">■</tspan> 1-2 jours   <tspan fill="${C.bad}" opacity="0.6">■</tspan> semaine sans commit</text>

  <line x1="620" x2="620" y1="30" y2="${H - 30}" stroke="${C.border}"/>
  <text x="640" y="44" font-family="${SANS}" font-size="10.5" letter-spacing="0.6" fill="${C.dim}">TABLEAU DE BORD</text>
  ${tilesSvg}
  <text x="640" y="302" font-family="${SANS}" font-size="10.5" letter-spacing="0.6" fill="${C.dim}">DERNIERS ÉVÉNEMENTS</text>
  ${log}
</svg>
`;
}

// ---------------------------------------------------------------- project cards
function wrap(text, max) {
  const lines = [];
  let cur = '';
  for (const word of text.split(/\s+/)) {
    if ((cur + ' ' + word).trim().length > max) { lines.push(cur); cur = word; } else cur = (cur + ' ' + word).trim();
  }
  if (cur) lines.push(cur);
  return lines;
}

const LANG_COLORS = { Shell: '#89e051', TypeScript: '#3178c6', Python: '#3572A5', Svelte: '#ff3e00', 'Next.js': '#e6edf6', Zabbix: '#d40000', Blog: C.accent };

function card({ title, tag, desc, lang, foot }, i) {
  const W = 440;
  const H = 140;
  const lines = wrap(desc, 58).slice(0, 2);
  if (wrap(desc, 58).length > 2) lines[1] = lines[1].replace(/\s*\S*$/, '') + ' …';
  const tagW = tag.length * 6.6 + 20;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">
  <title>${esc(title)} : ${esc(desc)}</title>
  <style>.c{animation:in .6s ease-out ${(i * 0.12).toFixed(2)}s both}@keyframes in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}</style>
  <g class="c">
    <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="12" fill="${C.bg}" stroke="${C.border}"/>
    <rect x="0.5" y="18" width="3" height="28" rx="1.5" fill="${LANG_COLORS[lang] || C.info}"/>
    <text x="22" y="38" font-family="${SANS}" font-size="17" font-weight="700" fill="${C.info}">${esc(title)}</text>
    <rect x="${W - 20 - tagW}" y="22" width="${tagW}" height="22" rx="11" fill="none" stroke="${C.border}"/>
    <text x="${W - 20 - tagW / 2}" y="37" text-anchor="middle" font-family="${MONO}" font-size="11" fill="${C.muted}">${esc(tag)}</text>
    ${lines.map((l, k) => `<text x="22" y="${68 + k * 19}" font-family="${SANS}" font-size="13" fill="${C.muted}">${esc(l)}</text>`).join('')}
    <circle cx="28" cy="${H - 24}" r="5" fill="${LANG_COLORS[lang] || C.info}"/>
    <text x="40" y="${H - 20}" font-family="${SANS}" font-size="12" fill="${C.text}">${esc(lang)}</text>
    <text x="${W - 22}" y="${H - 20}" text-anchor="end" font-family="${MONO}" font-size="11" fill="${C.dim}">${esc(foot)}</text>
  </g>
</svg>
`;
}

function featured(data) {
  return cfg.featured.map((f) => {
    if (f.blog) {
      const p = data.blog?.[0];
      return {
        title: 'Dernier article', tag: 'blog', lang: 'Blog', link: p?.url || cfg.blog,
        desc: p ? [p.title, p.desc].filter(Boolean).join('. ').replace(/[.?!]\. /, (m) => m[0] + ' ') : 'Notes sur l\'infra, le homelab et l\'IA.',
        foot: p?.date ? `publié le ${frDate(p.date)}` : 'louis-mullerkuhnle.fr',
      };
    }
    const repo = f.repo && data.repos?.[f.repo];
    const foot = repo ? `★ ${repo.stars} · push ${repo.pushed.slice(0, 10)}` : 'en production';
    return { ...f, lang: repo?.lang || f.lang, link: repo?.url || f.link, foot };
  });
}

// ---------------------------------------------------------------- stack
function stack() {
  const W = 900;
  const rowH = 38;
  const H = 30 + cfg.stack.length * rowH;
  const colors = [C.info, C.ok, C.accent, C.bad, C.warn];
  let rows = '';
  cfg.stack.forEach((g, i) => {
    const y = 22 + i * rowH;
    const col = colors[i % colors.length];
    let x = 170;
    const chips = g.items.map((it, k) => {
      const w = it.length * 7.2 + 24;
      const chip = `<g style="animation:pop .4s ease-out ${(0.1 + i * 0.12 + k * 0.05).toFixed(2)}s both">
        <rect x="${r1(x)}" y="${y}" width="${r1(w)}" height="26" rx="6" fill="${col}" fill-opacity="0.08" stroke="${col}" stroke-opacity="0.35"/>
        <text x="${r1(x + w / 2)}" y="${y + 17.5}" text-anchor="middle" font-family="${SANS}" font-size="12.5" fill="${C.text}">${esc(it)}</text></g>`;
      x += w + 8;
      return chip;
    }).join('');
    rows += `<text x="30" y="${y + 18}" font-family="${MONO}" font-size="12.5" fill="${col}">${esc(g.group.toLowerCase())}/</text>${chips}`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Stack technique">
  <title>Stack : ${esc(cfg.stack.map((g) => g.items.join(', ')).join(' ; '))}</title>
  <style>@keyframes pop{from{opacity:0}to{opacity:1}}</style>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="14" fill="${C.bg}" stroke="${C.border}"/>
  ${rows}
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
  await mkdir(ASSETS, { recursive: true });
  await writeFile(path.join(ASSETS, 'header.svg'), header(data));
  await writeFile(path.join(ASSETS, 'supervision.svg'), supervision(data));
  await writeFile(path.join(ASSETS, 'stack.svg'), stack());
  const cards = featured(data);
  for (const [i, c] of cards.entries()) await writeFile(path.join(ASSETS, `card-${i + 1}.svg`), card(c, i));

  const readmePath = path.join(ROOT, 'README.md');
  let md = await readFile(readmePath, 'utf8');
  const cell = (c, i) => `<a href="${c.link}"><img src="assets/card-${i + 1}.svg" width="100%" alt="${esc(c.title)}"/></a>`;
  const rows = [];
  for (let i = 0; i < cards.length; i += 2) {
    rows.push(`<tr>\n<td width="50%">${cell(cards[i], i)}</td>\n<td width="50%">${cards[i + 1] ? cell(cards[i + 1], i + 1) : ''}</td>\n</tr>`);
  }
  md = replaceBlock(md, 'PROJECTS', `<table>\n${rows.join('\n')}\n</table>`);
  const posts = (data.blog ?? []).map((p) => `- [${p.title}](${p.url})${p.date ? ` · <sub>${frDate(p.date)}</sub>` : ''}`);
  md = replaceBlock(md, 'BLOG', posts.length ? posts.join('\n') : `- [Voir le blog](${cfg.blog})`);
  const st = activityStatus(data.calendar);
  md = replaceBlock(md, 'UPDATED', `<sub>Sonde exécutée le ${frDate(st.today || new Date().toISOString().slice(0, 10))} par GitHub Actions · tout ce README se régénère seul chaque jour.</sub>`);
  await writeFile(readmePath, md);
  console.log(`ok: ${st.total} contributions, status ${st.label}, ${cards.length} cards, ${posts.length} posts`);
}

await main();
