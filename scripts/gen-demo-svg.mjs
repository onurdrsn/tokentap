#!/usr/bin/env node
// Renders docs/demo.svg: an animated dark terminal that plays `tokentap demo`,
// `tokentap demo --audit` and `tokentap demo --optimize` in a loop.
//
// It captures the real output of the local build (synthetic demo data only, fully offline)
// and animates it with pure CSS keyframes: no scripts, fonts or external URLs.
//
//   pnpm run build && node scripts/gen-demo-svg.mjs [output.svg]

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] ?? join(root, 'docs', 'demo.svg');
const cli = join(root, 'dist', 'index.js');

// --- Layout & timing ------------------------------------------------------------------------
const COLS = 108; // longer lines soft-wrap at word boundaries
const FONT = 13;
const CHAR_W = FONT * 0.6; // monospace advance
const LINE_H = 15;
const PAD_X = 20;
const BAR_H = 34;
const PAD_TOP = 16;
const PAD_BOTTOM = 18;
const TYPE_MS = 65; // per typed character
const ENTER_MS = 450; // pause between typing and output
const LINE_MS = 28; // stagger between output lines
const SCENES = [
  { args: [], hold: 5200 },
  { args: ['--audit'], hold: 6200 },
  { args: ['--optimize'], hold: 7500 },
];

// GitHub Dark palette (matches the HTML dashboard).
const BG = '#0d1117';
const FG = '#e6edf3';
const COLORS = { 31: '#ff7b72', 32: '#3fb950', 33: '#d29922', 34: '#58a6ff', 35: '#d2a8ff', 36: '#56d4dd', 37: '#e6edf3' };

// --- ANSI → styled cells ----------------------------------------------------------------------
function capture(args) {
  const env = { ...process.env, FORCE_COLOR: '1' };
  delete env.NO_COLOR;
  return execFileSync(process.execPath, [cli, 'demo', ...args], { env, encoding: 'utf8' }).replace(/\s+$/, '');
}

/** Split one line into cells: [{ ch, bold, dim, fg }]. Only SGR codes are expected. */
function cells(line, state) {
  const result = [];
  const re = /\x1b\[([0-9;]*)m|([^\x1b]+)/g;
  for (const m of line.matchAll(re)) {
    if (m[2] !== undefined) {
      for (const ch of m[2]) result.push({ ch, ...state });
      continue;
    }
    for (const code of (m[1] || '0').split(';').map(Number)) {
      if (code === 0) Object.assign(state, { bold: false, dim: false, fg: 0 });
      else if (code === 1) state.bold = true;
      else if (code === 2) state.dim = true;
      else if (code === 22) Object.assign(state, { bold: false, dim: false });
      else if (code === 39) state.fg = 0;
      else if (code in COLORS) state.fg = code;
    }
  }
  return result;
}

/** Soft-wrap a cell row at COLS, breaking on spaces and keeping the original indent. */
function wrap(row) {
  if (row.length <= COLS) return [row];
  const indent = row.findIndex((c) => c.ch !== ' ');
  const pad = Array.from({ length: Math.max(0, indent) }, () => ({ ch: ' ', bold: false, dim: false, fg: 0 }));
  const lines = [];
  let rest = row;
  while (rest.length > COLS) {
    let cut = COLS;
    while (cut > indent + 1 && rest[cut]?.ch !== ' ') cut--;
    if (cut <= indent + 1) cut = COLS;
    lines.push(rest.slice(0, cut));
    let next = cut;
    while (rest[next]?.ch === ' ') next++;
    rest = [...pad, ...rest.slice(next)];
  }
  lines.push(rest);
  return lines;
}

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Group equal-styled cells into <tspan>s. */
function spans(row) {
  let html = '';
  let i = 0;
  while (i < row.length) {
    const c = row[i];
    let j = i;
    let text = '';
    while (j < row.length && row[j].bold === c.bold && row[j].dim === c.dim && row[j].fg === c.fg) text += row[j++].ch;
    const cls = [c.bold && 'b', c.dim && 'd', c.fg && `c${c.fg}`].filter(Boolean).join(' ');
    html += cls ? `<tspan class="${cls}">${xml(text)}</tspan>` : xml(text);
    i = j;
  }
  return html;
}

// --- Build scenes -----------------------------------------------------------------------------
const scenes = SCENES.map(({ args, hold }) => {
  const state = { bold: false, dim: false, fg: 0 };
  const rows = capture(args).split('\n').flatMap((l) => wrap(cells(l, state)));
  const command = ['tokentap', 'demo', ...args].join(' ');
  const typing = 500 + command.length * TYPE_MS;
  const outputAt = typing + ENTER_MS;
  const duration = outputAt + rows.length * LINE_MS + hold;
  return { rows, command, typing, outputAt, duration };
});

const maxRows = Math.max(...scenes.map((s) => s.rows.length)) + 1; // + prompt line
const width = Math.ceil(PAD_X * 2 + COLS * CHAR_W);
const height = BAR_H + PAD_TOP + maxRows * LINE_H + PAD_BOTTOM;
const total = scenes.reduce((n, s) => n + s.duration, 0);
const pct = (ms) => `${((ms / total) * 100).toFixed(3)}%`;
const sec = (ms) => `${(ms / 1000).toFixed(3)}s`;

const css = [];
const body = [];
let start = 0;
scenes.forEach((s, k) => {
  const end = start + s.duration;
  // Scene visibility window (hard cut, like `clear`).
  css.push(
    `@keyframes s${k}{${start > 0 ? '0%{opacity:0}' : ''}${pct(start)}{opacity:1}${pct(end)},100%{opacity:0}}`,
    `.s${k}{animation:s${k} ${sec(total)} step-end infinite}`,
  );
  // Cursor: steps along the command while typing, then hides once output starts.
  const cx0 = PAD_X + 2 * CHAR_W;
  css.push(
    `@keyframes k${k}{0%,${pct(start + 500)}{transform:translateX(0);opacity:1}` +
      `${pct(start + s.typing)}{transform:translateX(${(s.command.length * CHAR_W).toFixed(1)}px);opacity:1}` +
      `${pct(start + s.outputAt)},100%{transform:translateX(${(s.command.length * CHAR_W).toFixed(1)}px);opacity:0}}`,
    `.k${k}{animation:k${k} ${sec(total)} infinite;animation-timing-function:steps(${s.command.length},end)}`,
  );

  const y0 = BAR_H + PAD_TOP + LINE_H - 4;
  const parts = [`<g class="s s${k}">`];
  parts.push(`<text y="${y0}"><tspan x="${PAD_X}" class="c32 b">$</tspan>`);
  [...s.command].forEach((ch, i) => {
    const t = start + 500 + (i + 1) * TYPE_MS;
    parts.push(`<tspan x="${(cx0 + i * CHAR_W).toFixed(1)}" class="r" style="animation-delay:${sec(t)}">${xml(ch)}</tspan>`);
  });
  parts.push('</text>');
  parts.push(`<rect class="cur k${k}" x="${cx0.toFixed(1)}" y="${y0 - FONT + 2}" width="${CHAR_W.toFixed(1)}" height="${FONT + 3}"/>`);
  s.rows.forEach((row, i) => {
    if (row.length === 0) return;
    const t = start + s.outputAt + i * LINE_MS;
    parts.push(`<text class="r" x="${PAD_X}" y="${y0 + (i + 1) * LINE_H}" style="animation-delay:${sec(t)}">${spans(row)}</text>`);
  });
  parts.push('</g>');
  body.push(parts.join(''));
  start = end;
});

const palette = Object.entries(COLORS)
  .map(([code, color]) => `.c${code}{fill:${color}}`)
  .join('');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="tokentap demo, demo --audit and demo --optimize running in a terminal">
<title>tokentap demo</title>
<style>
text{font:${FONT}px ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"DejaVu Sans Mono","Liberation Mono",monospace;fill:${FG};white-space:pre}
.b{font-weight:700}.d{fill-opacity:.55}${palette}
.cur{fill:${FG};fill-opacity:.75}
.s{opacity:0}.s0{opacity:1}
@keyframes r{0%{opacity:0}0.001%,99.999%{opacity:1}100%{opacity:0}}
.r{animation:r ${sec(total)} step-end infinite both}
${css.join('\n')}
@media (prefers-reduced-motion:reduce){.s,.r{animation:none!important}.cur{display:none}}
</style>
<rect width="${width}" height="${height}" rx="10" fill="${BG}"/>
<rect x=".5" y=".5" width="${width - 1}" height="${height - 1}" rx="10" fill="none" stroke="#30363d"/>
<circle cx="22" cy="17" r="6" fill="#ff5f57"/><circle cx="42" cy="17" r="6" fill="#febc2e"/><circle cx="62" cy="17" r="6" fill="#28c840"/>
<text x="${width / 2}" y="21" text-anchor="middle" style="fill:#8b949e;font-size:12px">tokentap — offline demo data</text>
<line x1="0" y1="${BAR_H}" x2="${width}" y2="${BAR_H}" stroke="#21262d"/>
${body.join('\n')}
</svg>
`;

writeFileSync(out, svg);
console.log(`Wrote ${out} (${(Buffer.byteLength(svg) / 1024).toFixed(1)} KB, ${(total / 1000).toFixed(1)}s loop, ${width}×${height})`);
