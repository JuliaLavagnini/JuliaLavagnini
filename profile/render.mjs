// Draws every card twice (light and dark) into cards/ and writes ../README.md.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const here = (p) => new URL(p, import.meta.url);
const FULL = 1280;
const HALF = 630;
const LINK = 295;
const DAY = 86400000;

const config = JSON.parse(await readFile(here('config.json'), 'utf8'));
const fetched = await readFile(here('data/github.json'), 'utf8').then(JSON.parse, (err) => {
  if (err.code === 'ENOENT') return null;
  throw err;
});
const isSample = !fetched;
const data = fetched ?? sampleData();

// ---------- helpers ----------

/** Seeded random numbers, so the same input always draws the same card. */
function seeded(seed) {
  let a = createHash('sha1').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v) => +v.toFixed(2);
const num = (v) => v.toLocaleString('en-GB');
const plural = (v, word) => `${num(v)} ${word}${v === 1 ? '' : 's'}`;

function mix(a, b, t) {
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [x, y] = [rgb(a), rgb(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

/** `count` colours spread evenly between the first and last colour of a ramp. */
function shades(ramp, count) {
  return Array.from({ length: count }, (_, i) => {
    const at = (i / (count - 1)) * (ramp.length - 1);
    const low = Math.min(Math.floor(at), ramp.length - 2);
    return mix(ramp[low], ramp[low + 1], at - low);
  });
}

function dateText(iso, withYear = true) {
  const options = { day: 'numeric', month: 'short', timeZone: 'UTC', ...(withYear && { year: 'numeric' }) };
  return new Date(iso).toLocaleDateString('en-GB', options);
}
function rangeText({ start, end }) {
  if (!start) return 'none yet';
  if (start === end) return dateText(start);
  return `${dateText(start, start.slice(0, 4) !== end.slice(0, 4))} - ${dateText(end)}`;
}

function sampleData() {
  const random = seeded('sample');
  const end = Date.UTC(2026, 11, 19);
  const days = Array.from({ length: 371 }, (_, i) => {
    const busy = (i > 200 && i < 219) || i > 364;
    const level = busy || random() > 0.62 ? 1 + Math.floor(random() * 4) : 0;
    return { date: new Date(end - (370 - i) * DAY).toISOString().slice(0, 10), count: level * 2, level };
  });
  return {
    commits: 480, pullRequests: 24, issues: 9, stars: 3, repos: 12, followers: 5,
    languages: { Python: 42, TypeScript: 27, JavaScript: 14, HTML: 9, CSS: 5, SQL: 3 },
    totalContributions: days.reduce((sum, d) => sum + d.count, 0),
    days,
  };
}

// ---------- animation ----------

const LOOP = 14; // seconds per build, hold, clear
const CLEAR = 12.7; // when a finished card starts to clear

// [hidden state, optional overshoot, build time in seconds]
const MOVES = {
  pop: ['opacity:0;transform:scale(0)', 'opacity:1;transform:scale(1.18)', 0.45],
  fade: ['opacity:0;transform:translateX(-10px)', null, 0.4],
  drop: ['opacity:0;transform:translateY(-70px)', 'opacity:1;transform:translateY(3px)', 0.4],
  flip: ['opacity:0;transform:scaleX(0)', 'opacity:1;transform:scaleX(1.05)', 0.55],
};

/** One card being drawn in one theme. Collects the text and keyframes it uses. */
class Card {
  constructor(width, height, theme) {
    Object.assign(this, { width, height, theme, body: [], defs: '', chars: { 400: new Set(), 700: new Set() }, css: new Map() });
  }

  add(...parts) {
    this.body.push(...parts);
  }

  /**
   * Attributes that make an element build after `delay` seconds.
   * Elements clear together: a later start gets keyframes with a shorter hold.
   */
  anim(move, delay) {
    const phase = Math.floor(delay * 2) / 2;
    const name = `${move}${phase * 10}`;
    if (!this.css.has(name)) {
      const [hidden, over, time] = MOVES[move];
      const pc = (s) => `${n((s / LOOP) * 100)}%`;
      const shown = 'opacity:1;transform:none';
      const out = CLEAR - phase;
      this.css.set(
        name,
        `@keyframes ${name}{0%{${hidden}}${over ? `${pc(time * 0.6)}{${over}}` : ''}${pc(time)},${pc(out)}{${shown}}${pc(out + 0.3)},to{${hidden}}}` +
          `.${name}{animation:${name} ${LOOP}s infinite backwards;transform-box:fill-box;transform-origin:center}`,
      );
    }
    return ` class="${name}" style="animation-delay:${n(delay)}s"`;
  }

  square(x, y, size, fill, attrs = '') {
    return `<rect x="${n(x)}" y="${n(y)}" width="${size}" height="${size}" rx="${n(size * 0.2)}" fill="${fill}"${attrs}/>`;
  }

  text(value, x, y, { size = 20, weight = 400, fill = this.theme.text, anchor = 'start', attrs = '' } = {}) {
    for (const c of String(value)) this.chars[weight].add(c);
    return `<text x="${n(x)}" y="${n(y)}" font-size="${size}"${weight === 700 ? ' font-weight="700"' : ''} fill="${fill}"${anchor === 'start' ? '' : ` text-anchor="${anchor}"`}${attrs}>${esc(value)}</text>`;
  }

  icon(key, x, y, size, fill) {
    const { path, line } = findIcon(key);
    const paint = line ? `fill="none" stroke="${fill}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"` : `fill="${fill}"`;
    return `<path transform="translate(${n(x)} ${n(y)}) scale(${n(size / 24)})" d="${path}" ${paint}/>`;
  }

  title(value, usesData = false) {
    this.add(this.square(32, 31, 14, this.theme.squares[3]), this.text(value, 58, 45, { size: 21, weight: 700 }));
    if (usesData && isSample) {
      const x = this.width - 32;
      this.add(
        `<rect x="${x - 128}" y="24" width="128" height="28" rx="5" fill="${this.theme.squares[0]}"/>`,
        this.text('Sample data', x - 64, 43, { size: 16, fill: this.theme.secondary, anchor: 'middle' }),
      );
    }
  }

  async toSvg(label) {
    const { width, height, theme } = this;
    let fonts = '';
    for (const weight of [400, 700]) {
      if (!this.chars[weight].size) continue;
      const font = await subsetFont(FONTS[weight], [...this.chars[weight]].sort().join(''), { targetFormat: 'woff2' });
      fonts += `@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")}`;
    }
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(label)}">` +
      `<style>${fonts}text{font-family:JBM,monospace;white-space:pre}@media (prefers-reduced-motion:no-preference){${[...this.css.values()].join('')}}</style>` +
      (this.defs && `<defs>${this.defs}</defs>`) +
      `<rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="14" fill="${theme.card}" stroke="${theme.border}" stroke-width="2"/>` +
      `${this.body.join('')}</svg>\n`
    );
  }
}

const fontFile = (weight) => readFile(here(`node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${weight}-normal.woff2`));
const FONTS = { 400: await fontFile(400), 700: await fontFile(700) };

// ---------- icons ----------

const LINE_ICONS = {
  azure: 'M9.5 3h5L21 20h-5.5L9 14.5M9.5 3L3 18.5h4.5L13 6.5M9 14.5h4.5',
  linkedin: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM7.5 10.5v6M7.5 7.3v.1M11.5 16.5v-6M11.5 13a2.5 2.5 0 0 1 5 0v3.5',
  fallback: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14',
};

function findIcon(key) {
  const icon = simpleIcons[`si${key[0].toUpperCase()}${key.slice(1)}`];
  return icon ? { path: icon.path } : { path: LINE_ICONS[key] ?? LINE_ICONS.fallback, line: true };
}

// ---------- photo ----------

const PHOTO = 40;

/** 40x40 brightness steps from 0 (dark) to 6 (bright), or null for background. */
async function readPhoto() {
  const { file, crop, backgroundBrightness } = config.photo;
  const small = await sharp(await readFile(here(file)))
    .rotate()
    .extract({ left: crop.left, top: crop.top, width: crop.size, height: crop.size })
    .resize(PHOTO, PHOTO)
    .toColourspace('srgb')
    .removeAlpha()
    .png()
    .toBuffer();
  const brightness = async (image) => {
    const px = await image.raw().toBuffer();
    return Array.from({ length: PHOTO * PHOTO }, (_, i) => 0.3 * px[i * 3] + 0.59 * px[i * 3 + 1] + 0.11 * px[i * 3 + 2]);
  };
  const light = await brightness(sharp(small));
  // Sharpened at 40x40, or the eyes and mouth blur into the skin.
  const sharpened = await brightness(sharp(small).sharpen({ sigma: 1, m1: 1.6, m2: 3 }));

  // Background: bright squares connected to the left, top or right edge.
  const background = new Set();
  const queue = [];
  for (let i = 0; i < PHOTO; i++) queue.push([0, i], [PHOTO - 1, i], [i, 0]);
  while (queue.length) {
    const [x, y] = queue.pop();
    const i = y * PHOTO + x;
    if (x < 0 || y < 0 || x >= PHOTO || y >= PHOTO || background.has(i) || light[i] < backgroundBrightness) continue;
    background.add(i);
    queue.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }

  // Keep only the largest shape, so specks of wall decoration do not float beside the head.
  const seen = new Set(background);
  let largest = [];
  for (let i = 0; i < PHOTO * PHOTO; i++) {
    const shape = [];
    const next = [i];
    while (next.length) {
      const j = next.pop();
      if (seen.has(j)) continue;
      seen.add(j);
      shape.push(j);
      const x = j % PHOTO;
      if (x > 0) next.push(j - 1);
      if (x < PHOTO - 1) next.push(j + 1);
      if (j >= PHOTO) next.push(j - PHOTO);
      if (j < PHOTO * (PHOTO - 1)) next.push(j + PHOTO);
    }
    if (shape.length > largest.length) largest = shape;
  }
  const head = new Set(largest);

  const sorted = sharpened.filter((_, i) => head.has(i)).sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.03)];
  const high = sorted[Math.floor(sorted.length * 0.985)];
  return sharpened.map((v, i) => {
    if (!head.has(i)) return null;
    const t = Math.min(1, Math.max(0, (v - low) / (high - low)));
    return Math.min(6, Math.floor(t ** 1.3 * 7));
  });
}
const photo = await readPhoto();

// ---------- 5x7 pixel font ----------

// Each letter is 7 rows; each row is a 5-bit number, leftmost square first.
const PIXELS = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 14], H: [17, 17, 17, 31, 17, 17, 17],
  I: [31, 4, 4, 4, 4, 4, 31], J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 25, 21, 19, 17, 17, 17], O: [14, 17, 17, 17, 17, 17, 14], P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 27, 17], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31], ' ': [0, 0, 0, 0, 0, 0, 0],
};

// ---------- cards ----------

function header(theme) {
  const card = new Card(FULL, 420, theme);
  const { squares } = theme;
  const isDark = theme === config.colours.dark;

  // Photo: dark areas get the strongest shade in light mode and the dimmest in dark mode.
  const ramp = shades(squares.slice(1), 7);
  const pitch = 9;
  const groups = new Map();
  const random = seeded('photo');
  photo.forEach((step, i) => {
    const [x, y] = [i % PHOTO, Math.floor(i / PHOTO)];
    const at = [30 + x * pitch, 30 + y * pitch, 7.6];
    if (step === null) return card.add(card.square(...at, squares[0]));
    const bucket = Math.round(((x + y) / 78) * 36 + random() * 8);
    if (!groups.has(bucket)) groups.set(bucket, []);
    groups.get(bucket).push(card.square(...at, ramp[isDark ? step : 6 - step]));
  });
  // 1,600 separate animations would be heavy, so the photo builds in 45 scattered groups.
  for (const [bucket, items] of groups) card.add(`<g${card.anim('fade', bucket * 0.05)}>${items.join('')}</g>`);

  // Name
  const name = config.headerName.toUpperCase();
  if (name.length > 8 || [...name].some((c) => !PIXELS[c])) throw new Error('headerName must be up to 8 letters, A to Z');
  const nameCols = name.length * 6 - 1;
  const step = Math.min(21, Math.floor(820 / (nameCols + 4)));
  const cols = Math.floor(820 / step);
  const rows = 11;
  const size = n(step * 0.84);
  const left = 430;
  const top = 34 + (231 - rows * step) / 2;
  const firstCol = Math.floor((cols - nameCols) / 2);
  const graph = seeded(config.username);
  const clip = [];
  for (let c = 0; c < cols; c++) {
    const noise = [];
    for (let r = 0; r < rows; r++) {
      const [x, y] = [left + c * step, top + r * step];
      const letterCol = c - firstCol;
      const bits = letterCol >= 0 && letterCol < nameCols && letterCol % 6 < 5 ? PIXELS[name[Math.floor(letterCol / 6)]][r - 2] ?? 0 : 0;
      const lit = (bits >> (4 - (letterCol % 6))) & 1;
      const level = graph() > 0.4 ? 1 + Math.floor(graph() * 4) : 0;
      const quiet = r === 0 || r === rows - 1 || letterCol < -1 || letterCol > nameCols;
      card.add(card.square(x, y, size, squares[quiet && graph() > 0.72 ? 1 : 0]));
      if (level) noise.push(card.square(x, y, size, squares[level]));
      if (lit) clip.push([c, x, y]);
    }
    card.add(`<g class="noise" opacity="0" style="animation-delay:${n(c * 0.05)}s">${noise.join('')}</g>`);
  }
  for (const [c, x, y] of clip) card.add(card.square(x, y, size, squares[3], card.anim('pop', 1.5 + c * 0.05)));

  card.css.set('noise', `@keyframes noise{0%{opacity:0}3%,10%{opacity:1}14%,to{opacity:0}}.noise{animation:noise ${LOOP}s infinite backwards}`);
  card.css.set('sweep', `@keyframes sweep{0%,29%{transform:none;opacity:1}43%{transform:translateX(${cols * step + 200}px);opacity:1}43.1%,to{transform:none;opacity:0}}.sweep{animation:sweep ${LOOP}s infinite linear}`);
  card.defs =
    `<clipPath id="name">${clip.map(([, x, y]) => card.square(x, y, size, '#000')).join('')}</clipPath>` +
    `<linearGradient id="light"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`;
  card.add(`<g clip-path="url(#name)"><rect class="sweep" opacity="0" x="${left - 200}" y="${n(top)}" width="200" height="${rows * step}" fill="url(#light)"/></g>`);

  // Role shrinks if it is too long for the space.
  const roleSize = Math.min(28, Math.floor(810 / (config.role.length * 0.6)));
  card.add(
    card.text(config.role, left, 326, { size: roleSize, weight: 700, attrs: card.anim('fade', 0.8) }),
    card.square(left, 355, 14, squares[3], card.anim('pop', 1.1)),
    card.text(config.location, left + 26, 369, { size: 21, fill: theme.secondary, attrs: card.anim('fade', 1.1) }),
  );
  return card;
}

function about(theme) {
  const row = 56;
  const { squares } = theme;
  const accent = squares[4];
  const card = new Card(FULL, 92 + config.about.length * row, theme);
  card.title('git log --graph');
  config.about.forEach(({ message, date }, i) => {
    const y = 104 + i * row;
    const delay = 0.2 + i * 0.6;
    const hash = createHash('sha1').update(message).digest('hex').slice(0, 7);
    card.add(card.square(47, y - 9, 18, i ? squares[2] : squares[3], card.anim('pop', delay)));
    if (i < config.about.length - 1) {
      for (let s = 0; s < 4; s++) card.add(card.square(53, y + 13 + s * 8.5, 6, squares[2], card.anim('pop', delay + 0.15 + s * 0.1)));
    }
    let x = 92;
    const parts = [card.text(hash, x, y + 7, { size: 21, fill: accent })];
    x += 8 * 12.6;
    if (i === 0) {
      parts.push(card.text('(HEAD -> main)', x, y + 7, { size: 21, weight: 700, fill: accent }));
      x += 15 * 12.6;
    }
    parts.push(card.text(message, x, y + 7, { size: 21 }), card.text(date, FULL - 40, y + 7, { size: 19, fill: theme.secondary, anchor: 'end' }));
    card.add(`<g${card.anim('fade', delay + 0.1)}>${parts.join('')}</g>`);
  });
  return card;
}

function stack(theme) {
  const tile = 132;
  const pitch = 150;
  const card = new Card(FULL, 82 + Math.ceil(config.stack.length / 8) * pitch + 8, theme);
  card.title('Stack');
  config.stack.forEach(({ name, icon }, i) => {
    const x = 49 + (i % 8) * pitch;
    const y = 76 + Math.floor(i / 8) * pitch;
    card.add(
      `<g${card.anim('flip', 0.1 + i * 0.13)}><rect x="${x}" y="${y}" width="${tile}" height="${tile}" rx="10" fill="${theme.squares[0]}"/>` +
        card.icon(icon, x + 42, y + 26, 48, theme.squares[theme === config.colours.dark ? 4 : 3]) +
        card.text(name, x + tile / 2, y + 110, { size: 17, anchor: 'middle' }) +
        '</g>',
    );
  });
  return card;
}

const STATS = [
  ['Commits', data.commits], ['PRs', data.pullRequests], ['Issues', data.issues], ['Stars', data.stars], ['Repos', data.repos],
];

function stats(theme) {
  const card = new Card(HALF, 390, theme);
  card.title('Stats', true);
  const max = Math.max(1, ...STATS.map(([, v]) => v));
  const base = 322;
  STATS.forEach(([label, value], i) => {
    const centre = 83 + i * 116;
    const rows = value ? Math.max(1, Math.round((9 * Math.log1p(value)) / Math.log1p(max))) : 0;
    const colour = shades(theme.squares.slice(1), 9);
    for (let r = 0; r < Math.max(rows, 1); r++) {
      for (let c = 0; c < 3; c++) {
        const fill = rows ? colour[r] : theme.squares[0];
        card.add(card.square(centre - 34 + c * 23.5, base - 21 - r * 23.5, 21, fill, card.anim('drop', i * 0.2 + r * 0.14 + c * 0.04)));
      }
    }
    card.add(
      card.text(num(value), centre, base - 14 - Math.max(rows, 1) * 23.5, { size: 23, weight: 700, anchor: 'middle', attrs: card.anim('fade', i * 0.2 + rows * 0.14 + 0.2) }),
      card.text(label, centre, base + 27, { size: 18, fill: theme.secondary, anchor: 'middle' }),
    );
  });
  card.add(card.text('Tower height uses a log scale', HALF / 2, 374, { size: 15, fill: theme.secondary, anchor: 'middle' }));
  return card;
}

/** Top five languages plus "Other", with whole squares that add up to 100. */
const languages = (() => {
  const all = Object.entries(data.languages).sort((a, b) => b[1] - a[1]);
  const total = all.reduce((sum, [, v]) => sum + v, 0);
  if (!total) return [];
  const top = all.slice(0, 5);
  const rest = all.slice(5).reduce((sum, [, v]) => sum + v, 0);
  if (rest) top.push(['Other', rest]);
  const list = top.map(([name, v]) => ({ name, share: (v / total) * 100, squares: Math.floor((v / total) * 100) }));
  const missing = 100 - list.reduce((sum, l) => sum + l.squares, 0);
  [...list].sort((a, b) => (b.share % 1) - (a.share % 1)).slice(0, missing).forEach((l) => l.squares++);
  return list;
})();
const shareText = (v) => (v < 0.1 ? '<0.1%' : `${v.toFixed(1)}%`);

function languagesCard(theme) {
  const card = new Card(HALF, 390, theme);
  card.title('Languages', true);
  const ramp = [...shades([...theme.squares.slice(1)].reverse(), 5), theme.secondary];
  const cells = languages.flatMap((l, i) => Array(l.squares).fill(ramp[i]));
  for (let i = 0; i < 100; i++) {
    const at = [36 + (i % 10) * 28.5, 80 + Math.floor(i / 10) * 28.5, 24.5];
    card.add(card.square(...at, theme.squares[0]));
    if (cells[i]) card.add(card.square(...at, cells[i], card.anim('pop', 0.1 + i * 0.028)));
  }
  languages.forEach(({ name, share }, i) => {
    const y = 108 + i * 46;
    const label = name.length > 12 ? `${name.slice(0, 11)}.` : name;
    card.add(
      `<g${card.anim('fade', 0.3 + i * 0.4)}>${card.square(350, y - 15, 18, ramp[i])}${card.text(label, 380, y, { size: 19 })}` +
        `${card.text(shareText(share), HALF - 34, y, { size: 19, fill: theme.secondary, anchor: 'end' })}</g>`,
    );
  });
  if (!languages.length) card.add(card.text('No languages yet', 350, 108, { size: 19, fill: theme.secondary }));
  return card;
}

const streaks = (() => {
  const { days } = data;
  const describe = (from, length) => ({ from, length, start: length ? days[from].date : null, end: length ? days[from + length - 1].date : null });
  let longest = describe(0, 0);
  let run = 0;
  days.forEach((d, i) => {
    run = d.count ? run + 1 : 0;
    if (run > longest.length) longest = describe(i - run + 1, run);
  });
  // Today may still be empty, and that does not break the streak yet.
  let end = days.length - 1;
  if (end >= 0 && !days[end].count) end--;
  let length = 0;
  while (end - length >= 0 && days[end - length].count) length++;
  return { longest, current: describe(end - length + 1, length) };
})();

function streak(theme) {
  const card = new Card(FULL, 310, theme);
  const { squares } = theme;
  const { days } = data;
  const { longest, current } = streaks;
  card.title('Contributions in the last year', true);
  const pitch = 17;
  const [left, top] = [36, 112];
  const offset = new Date(days[0].date).getUTCDay();
  const place = (i) => [Math.floor((i + offset) / 7), (i + offset) % 7];
  let lastLabel = -9;
  days.forEach((d, i) => {
    const [c, r] = place(i);
    card.add(card.square(left + c * pitch, top + r * pitch, 14, squares[d.level], card.anim('pop', c * 0.026 + r * 0.03)));
    if (d.date.endsWith('-01') && c - lastLabel > 2 && c < 51) {
      lastLabel = c;
      const month = new Date(d.date).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }).slice(0, 3);
      card.add(card.text(month, left + c * pitch, top - 12, { size: 16, fill: theme.secondary }));
    }
  });
  const gap = Math.min(0.14, 2.6 / Math.max(1, longest.length));
  for (let k = 0; k < longest.length; k++) {
    const [c, r] = place(longest.from + k);
    const [x, y] = [left + c * pitch - 0.5, top + r * pitch - 0.5];
    card.add(`<rect x="${x}" y="${y}" width="15" height="15" rx="3" fill="${squares[days[longest.from + k].level]}" stroke="${theme.text}" stroke-width="2.4"${card.anim('pop', 2 + k * gap)}/>`);
  }

  const legend = 272;
  card.add(card.text('Less', left, legend, { size: 16, fill: theme.secondary }));
  squares.forEach((s, i) => card.add(card.square(left + 48 + i * pitch, legend - 12, 14, s)));
  card.add(card.text('More', left + 48 + 5 * pitch + 6, legend, { size: 16, fill: theme.secondary }));
  card.add(
    `<rect x="${left + 220.5}" y="${legend - 12.5}" width="15" height="15" rx="3" fill="none" stroke="${theme.text}" stroke-width="2.4"/>`,
    card.text('Longest streak', left + 245, legend, { size: 16, fill: theme.secondary }),
  );

  const period = { start: days[0].date, end: days.at(-1).date };
  [
    [num(data.totalContributions), 'contributions', period],
    [plural(current.length, 'day'), 'current streak', current],
    [plural(longest.length, 'day'), 'longest streak', longest],
  ].forEach(([value, label, range], i) => {
    const y = 102 + i * 76;
    card.add(
      `<g${card.anim('fade', 0.4 + i * 0.4)}>${card.text(value, 985, y, { size: 27, weight: 700, fill: squares[4] })}` +
        `${card.text(label, 985 + value.length * 16.2 + 12, y, { size: 16 })}` +
        `${card.text(rangeText(range), 985, y + 25, { size: 16, fill: theme.secondary })}</g>`,
    );
  });
  return card;
}

/** A row of squares used as decoration on the heading and project cards. */
function strip(card, seed, right, y, count) {
  const random = seeded(seed);
  for (let i = 0; i < count; i++) {
    card.add(card.square(right - (count - i) * 19, y, 15, card.theme.squares[Math.floor(random() * 5)], card.anim('pop', 0.1 + i * 0.05)));
  }
}

function projectsHeading(theme) {
  const card = new Card(FULL, 76, theme);
  card.title('Projects');
  strip(card, 'projects', FULL - 32, 31, 50);
  return card;
}

function wrap(value, max) {
  const lines = [''];
  for (const word of value.split(' ')) {
    const last = lines.at(-1);
    if (last && last.length + word.length + 1 > max) lines.push(word);
    else lines[lines.length - 1] = last ? `${last} ${word}` : word;
  }
  return lines;
}

function project(theme, { name, description, language, tags }) {
  const card = new Card(HALF, 244, theme);
  strip(card, name, HALF - 32, 34, 7);
  card.add(card.text(name, 32, 52, { size: 25, weight: 700, attrs: card.anim('fade', 0.1) }));
  const lines = wrap(description, 51);
  if (lines.length > 3) throw new Error(`The description of ${name} is too long: it needs to fit on 3 lines of 51 characters`);
  lines.forEach((line, i) => card.add(card.text(line, 32, 94 + i * 28, { size: 18.5, fill: theme.secondary, attrs: card.anim('fade', 0.3 + i * 0.2) })));
  card.add(`<g${card.anim('fade', 0.9)}>${card.square(32, 194, 16, theme.squares[3])}${card.text(language, 57, 208, { size: 17 })}</g>`);
  let x = 57 + language.length * 10.2 + 20;
  tags.forEach((tag, i) => {
    const width = tag.length * 9.6 + 22;
    card.add(
      `<g${card.anim('flip', 1.1 + i * 0.2)}><rect x="${n(x)}" y="187" width="${n(width)}" height="30" rx="5" fill="${theme.squares[0]}"/>` +
        `${card.text(tag, x + width / 2, 207.5, { size: 16, anchor: 'middle' })}</g>`,
    );
    x += width + 9;
  });
  if (x > HALF - 20) throw new Error(`The tags of ${name} do not fit on one line`);
  return card;
}

function link(theme, { name, icon }) {
  const card = new Card(LINK, 84, theme);
  const start = (LINK - (30 + 14 + name.length * 12.6)) / 2;
  card.add(
    `<g${card.anim('pop', 0.2)}>${card.icon(icon, start, 27, 30, theme.squares[theme === config.colours.dark ? 4 : 3])}</g>`,
    card.text(name, start + 44, 49, { size: 21, weight: 700, attrs: card.anim('fade', 0.4) }),
  );
  return card;
}

function footer(theme) {
  const card = new Card(FULL, 158, theme);
  const count = 60;
  card.add(
    card.text('$', 36, 48, { size: 21, weight: 700, fill: theme.squares[4] }),
    card.text('git push origin main', 62, 48, { size: 21, attrs: card.anim('fade', 0.1) }),
  );
  const ramp = shades(theme.squares.slice(1), count);
  for (let i = 0; i < count; i++) {
    const at = [36 + i * 20.2, 70, 16.5];
    card.add(card.square(...at, theme.squares[0]), card.square(...at, ramp[i], card.anim('pop', 0.5 + i * 0.04)));
  }
  card.add(card.text('Everything up-to-date', 36, 126, { size: 21, fill: theme.secondary, attrs: card.anim('fade', 3) }));
  return card;
}

// ---------- write cards and README ----------

await rm(here('cards/'), { recursive: true, force: true });
await mkdir(here('cards/'), { recursive: true });

let written = 0;
async function save(file, width, alt, draw, href) {
  for (const mode of ['light', 'dark']) {
    const svg = await draw(config.colours[mode]).toSvg(alt);
    await sharp(Buffer.from(svg)).png().toBuffer(); // throws if the SVG is not valid
    await writeFile(here(`cards/${file}-${mode}.svg`), svg);
    written++;
  }
  const src = `profile/cards/${file}`;
  const picture =
    `<picture><source media="(prefers-color-scheme: dark)" srcset="${src}-dark.svg">` +
    `<source media="(prefers-color-scheme: light)" srcset="${src}-light.svg">` +
    `<img src="${src}-light.svg" width="${width}" alt="${esc(alt)}"></picture>`;
  return href ? `<a href="${esc(href)}">${picture}</a>` : picture;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const list = (items) => items.join(', ');
const sampleNote = isSample ? ' (sample data)' : '';
const { projects } = config;
const links = config.links.filter((l) => {
  if (!l.url) console.log(`Skipped the ${l.name} button: it has no url in config.json.`);
  return l.url;
});

const blocks = [
  await save('header', '100%', `${config.headerName}. ${config.role}. ${config.location}.`, header),
  await save('about', '100%', `About me, as a git log. ${config.about.map((a) => `${a.message} (${a.date})`).join('. ')}.`, about),
  await save('stack', '100%', `Stack: ${list(config.stack.map((s) => s.name))}.`, stack),
  [
    await save('stats', '49%', `GitHub stats${sampleNote}: ${list(STATS.map(([label, v]) => `${label} ${num(v)}`))}.`, stats),
    await save('languages', '49%', `Languages${sampleNote}: ${list(languages.map((l) => `${l.name} ${shareText(l.share)}`))}.`, languagesCard),
  ].join('\n'),
  await save(
    'streak',
    '100%',
    `Contributions in the last year${sampleNote}: ${num(data.totalContributions)}. Current streak: ${plural(streaks.current.length, 'day')}. Longest streak: ${plural(streaks.longest.length, 'day')}.`,
    streak,
  ),
  await save('projects', '100%', 'Projects', projectsHeading),
];
for (let i = 0; i < projects.length; i += 2) {
  const pair = [];
  for (const p of projects.slice(i, i + 2)) {
    pair.push(await save(`project-${slug(p.name)}`, '49%', `${p.name}: ${p.description} ${p.language}, ${list(p.tags)}.`, (t) => project(t, p), p.url));
  }
  blocks.push(pair.join('\n'));
}
const buttons = [];
for (const l of links) buttons.push(await save(`link-${slug(l.name)}`, '23%', l.name, (t) => link(t, l), l.url));
if (buttons.length) blocks.push(buttons.join('\n'));
blocks.push(await save('footer', '100%', 'git push origin main. Everything up-to-date.', footer));

await writeFile(
  here('../README.md'),
  `<!-- Written by profile/render.mjs. Edit profile/config.json instead. -->\n\n${blocks.map((b) => `<p align="center">\n${b}\n</p>`).join('\n\n')}\n`,
);
console.log(`Wrote ${written} valid cards and README.md using ${isSample ? 'sample' : 'fetched'} data.`);
