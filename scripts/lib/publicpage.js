'use strict';
// The public board as one static HTML file: styles, data and script inside, nothing loaded from elsewhere. Card text
// reaches the page only as JSON and is written with textContent, never as markup.

const TEXT = {
  en: { search: 'Search the cards', all: 'Show all', less: 'Show fewer', updated: 'Updated', stale: 'no news for a while', fresh: 'new', none: 'Nothing here', noMatch: 'No card matches', clear: 'Clear filters', cards: 'cards', filter: 'Filter by tag', about: 'A read-only board of work in columns, from what is planned to what is done. Search the cards, filter them by tag, and scroll the columns sideways on a phone. Also called: kanban board, roadmap, progress page.' },
  it: { search: 'Cerca nelle card', all: 'Mostra tutte', less: 'Mostra meno', updated: 'Aggiornata il', stale: 'ferma da un po\'', fresh: 'novità', none: 'Niente qui', noMatch: 'Nessuna card corrisponde', clear: 'Togli i filtri', cards: 'card', filter: 'Filtra per tag', about: 'Una board in sola lettura del lavoro in colonne, da quello previsto a quello fatto. Si cercano le card, si filtrano per tag e sul telefono le colonne scorrono di lato. Altri nomi: kanban, roadmap, pagina dei progressi.' },
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/&#60;/g, '&lt;').replace(/&#62;/g, '&gt;').replace(/&#38;/g, '&amp;');
const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

const CSS = `
:root{color-scheme:light dark;--bg:light-dark(#ffffff,#0d1416);--ink:light-dark(#14161a,#e9eeee);--soft:light-dark(#5a6268,#9fabad);--lane:light-dark(#eef2f1,#152023);--card:light-dark(#ffffff,#1d2b2e);--rule:light-dark(#d5dcdb,#2c3c40)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow-x:clip}
header{background:var(--accent);color:#fff;padding:clamp(20px,3vw,36px) max(16px,3vw) clamp(16px,2vw,24px)}
h1{margin:0;font-size:clamp(28px,4vw,44px);line-height:1.05;font-weight:700;overflow-wrap:anywhere}
header p{margin:8px 0 0;font-size:15px}
.tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:14px max(16px,3vw)}
input{font:inherit;color:inherit;background:var(--card);border:1px solid var(--soft);border-radius:8px;height:44px;padding:0 12px;flex:1 1 220px;max-width:360px}
button{font:inherit;color:inherit;background:none;border:1px solid var(--soft);border-radius:8px;min-height:44px;padding:0 14px;cursor:pointer}
button:hover{border-color:var(--ink)}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
#tags{display:flex;flex-wrap:wrap;gap:6px}
#tags button{font-size:14px;padding:0 10px}
#tags button[aria-pressed=true]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
#board{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(270px,1fr);gap:12px;align-items:start;overflow-x:auto;padding:4px max(16px,3vw) 32px}
section{background:var(--lane);border-radius:12px;padding:12px}
h2{display:flex;justify-content:space-between;gap:8px;margin:2px 4px 10px;font-size:17px;line-height:1.3;overflow-wrap:anywhere}
h2 span:last-child{color:var(--soft);font-weight:400}
ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}
li{background:var(--card);border:1px solid var(--rule);border-radius:8px;padding:10px 12px;overflow-wrap:anywhere}
li b{display:block;font-weight:600}
li p{margin:4px 0 0;font-size:15px;color:var(--soft)}
.meta{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;font-size:13px;align-items:center}
.meta:empty{display:none}
.meta time{color:var(--soft);margin-inline-end:2px}
.tag{border-radius:5px;padding:1px 7px;background:light-dark(#e4e9e8,#2c3c40);color:var(--ink)}
.waiting{background:light-dark(#ffe0b8,#5c3700);color:light-dark(#6b3a00,#ffd9a6)}
.blocked{background:light-dark(#ffd4d0,#6b1712);color:light-dark(#861a13,#ffd0cb)}
.needs{background:light-dark(#d3e4ff,#123a70);color:light-dark(#0d3f86,#cfe1ff)}
.fix{background:light-dark(#dcdfe3,#3b4349);color:light-dark(#3a4148,#dfe4e8)}
.prio{background:light-dark(#fff0a8,#574900);color:light-dark(#5c4a00,#ffeb99)}
.fresh{background:var(--accent);color:#fff;border-radius:5px;padding:1px 7px;font-weight:600}
.empty{margin:4px;color:var(--soft);font-size:15px}
.more{width:100%;margin-top:8px}
[hidden]{display:none!important}
@media(max-width:700px){#board{grid-auto-columns:min(84vw,340px);scroll-snap-type:x proximity;scroll-padding-inline:16px}section{scroll-snap-align:start}input{max-width:none;flex-basis:100%}#tags{flex-wrap:nowrap;overflow-x:auto;padding:4px 0}#tags button{flex:none}}`;

// Runs in the reader's browser.
const SCRIPT = `{
const D = JSON.parse(document.getElementById('data').textContent), T = D.text, $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const day = (s) => { const p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
let fmt; try { fmt = new Intl.DateTimeFormat(D.lang, { day: 'numeric', month: 'short', year: 'numeric' }); } catch { fmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); }
const FAMILY = ['waiting', 'blocked', 'needs', 'fix', 'prio'], picked = new Set(), open = new Set();
const chip = (g) => {
  const fam = g.toLowerCase().split('/')[0], e = el('span', 'tag' + (FAMILY.includes(fam) ? ' ' + fam : ''), g), own = Object.hasOwn(D.colors, g.toLowerCase()) && D.colors[g.toLowerCase()];
  if (own) { if (own.color) e.style.color = own.color; if (own.background) e.style.background = own.background; }
  return e;
};
const cardOf = (c, lane) => {
  const li = el('li'), m = el('div', 'meta');
  li.append(el('b', '', c.t)); if (c.s) li.append(el('p', '', c.s));
  if (c.n) m.append(el('span', 'fresh', T.fresh));
  if (c.d) { const t = el('time', '', fmt.format(day(c.d))); t.dateTime = c.d; m.append(t); }
  if (lane.progress && c.d && (Date.now() - day(c.d)) / 864e5 > D.staleDays) m.append(el('span', 'tag', T.stale));
  for (const g of c.g || []) m.append(chip(g));
  li.append(m); return li;
};
const draw = () => {
  const q = $('q').value.trim().toLowerCase(), filtering = q || picked.size;
  const hit = (c) => (!q || [c.t, c.s || '', ...(c.g || [])].join(' ').toLowerCase().includes(q)) && [...picked].every((g) => (c.g || []).some((x) => x.toLowerCase() === g));
  $('board').replaceChildren(...D.lanes.map((lane, i) => {
    const all = lane.cards.filter(hit), cut = lane.done && !filtering && !open.has(i) ? all.slice(0, D.doneMax) : all;
    const s = el('section'), h = el('h2'), ul = el('ul');
    h.append(el('span', '', lane.name), el('span', '', filtering ? all.length + ' / ' + lane.cards.length : String(all.length)));
    ul.append(...cut.map((c) => cardOf(c, lane))); s.append(h, ul); s.setAttribute('aria-label', lane.name);
    if (!all.length) s.append(el('p', 'empty', filtering ? T.noMatch : T.none));
    if (lane.done && !filtering && all.length > D.doneMax) {
      const b = el('button', 'more', open.has(i) ? T.less : T.all + ' (' + all.length + ')'); b.type = 'button'; b.id = 'more-' + i;
      b.onclick = () => { open.has(i) ? open.delete(i) : open.add(i); draw(); $('more-' + i).focus(); }; s.append(b);
    }
    return s;
  }));
  $('clear').hidden = !filtering;
  for (const b of $('tags').children) b.setAttribute('aria-pressed', picked.has(b.dataset.tag));
};
const count = new Map(); for (const l of D.lanes) for (const c of l.cards) for (const g of c.g || []) { const k = g.toLowerCase(), o = count.get(k) || { g, n: 0 }; o.n++; count.set(k, o); }
$('tags').append(...[...count].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).map(([k, o]) => {
  const b = el('button', '', o.g + ' ' + o.n); b.type = 'button'; b.dataset.tag = k; b.onclick = () => { picked.has(k) ? picked.delete(k) : picked.add(k); draw(); }; return b;
}));
$('info').textContent = D.lanes.reduce((n, l) => n + l.cards.length, 0) + ' ' + T.cards + ' · ' + T.updated + ' ' + fmt.format(day(D.updated));
$('q').oninput = draw; $('clear').onclick = () => { $('q').value = ''; picked.clear(); draw(); $('q').focus(); };
draw();
}`;

function render({ title, lang, accent, ...data }) {
  const t = TEXT[String(lang).toLowerCase().split('-')[0]] || TEXT.en;
  const { about, ...text } = t;
  return `<!DOCTYPE html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="claude:search" content="${esc(about)}">
<style>:root{--accent:${esc(accent)}}${CSS}
</style>
</head>
<body>
<header><h1>${esc(title)}</h1><p id="info"></p></header>
<div class="tools"><input id="q" type="search" placeholder="${esc(t.search)}" aria-label="${esc(t.search)}"><div id="tags" role="group" aria-label="${esc(t.filter)}"></div><button id="clear" type="button" hidden>${esc(t.clear)}</button></div>
<main id="board"></main>
<script type="application/json" id="data">${json({ lang, ...data, text })}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

module.exports = { render };
