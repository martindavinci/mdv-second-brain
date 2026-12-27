'use strict';
// The graph as one HTML file to look things up in: search, filter by kind, and the neighbourhood of one node, never the
// whole graph at once. Nothing is loaded from elsewhere; the data reaches the page only as JSON, written as text.
const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const TEXT = {
  en: { search: 'Search a name, an id or a file', from: 'Comes from', to: 'Asked for by', none: 'nothing', pick: 'Pick a node to see what it depends on and what depends on it.', nodes: 'nodes', connections: 'connections', built: 'Read on', reach: 'reachable', doubt: 'reachable only by a guessed connection', hole: 'not reachable', off: 'off', guess: 'guessed', more: 'more: narrow the search', missing: 'named but not defined' },
  it: { search: 'Cerca un nome, un id o un file', from: 'Viene da', to: 'Serve a', none: 'niente', pick: 'Scegli un nodo per vedere da cosa dipende e cosa dipende da lui.', nodes: 'nodi', connections: 'connessioni', built: 'Letto il', reach: 'raggiungibile', doubt: 'raggiungibile solo con una connessione dedotta', hole: 'non raggiungibile', off: 'spenta', guess: 'dedotta', more: 'altri: restringi la ricerca', missing: 'nominato ma non definito' },
};

const CSS = `
:root{color-scheme:light dark;--bg:light-dark(#fff,#12161a);--ink:light-dark(#171b20,#e8ecef);--soft:light-dark(#59636c,#9ba7b0);--pane:light-dark(#f2f4f6,#1b2127);--rule:light-dark(#d3d9de,#313a42);--mark:light-dark(#0b5cad,#7db8f5);--bad:light-dark(#a4231a,#ff9d94)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{padding:20px 24px 12px}h1{margin:0;font-size:26px}header p{margin:4px 0 0;color:var(--soft)}
main{display:grid;grid-template-columns:minmax(240px,340px) 1fr;gap:20px;padding:0 24px 32px;align-items:start}
input{width:100%;height:44px;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--soft);border-radius:6px;padding:0 12px}
button{font:inherit;color:inherit;background:none;border:1px solid var(--rule);border-radius:6px;cursor:pointer;text-align:start}
:focus-visible{outline:3px solid var(--mark);outline-offset:1px}
#kinds{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}#kinds button{padding:3px 10px;font-size:14px}#kinds button[aria-pressed=true]{background:var(--ink);color:var(--bg)}
ul{list-style:none;margin:0;padding:0}li button{display:block;width:100%;padding:8px 10px;margin-bottom:4px;overflow-wrap:anywhere}li button:hover{border-color:var(--mark)}li button[aria-current=true]{border-color:var(--mark);border-width:2px}
small{display:block;color:var(--soft);font-size:13px;overflow-wrap:anywhere}
#node{background:var(--pane);border-radius:10px;padding:18px 20px;min-width:0}h2{margin:0;font-size:22px;overflow-wrap:anywhere}h3{margin:18px 0 8px;font-size:16px}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:20px}.bad{color:var(--bad)}dl{display:grid;grid-template-columns:auto 1fr;gap:2px 14px;margin:12px 0 0}dt{color:var(--soft)}dd{margin:0;overflow-wrap:anywhere}
#node li button{background:var(--bg)}@media(max-width:800px){main,.cols{grid-template-columns:1fr}main{padding:0 16px 24px}header{padding:16px}}`;

// Runs in the reader's browser.
const SCRIPT = `{
const D = JSON.parse(document.getElementById('data').textContent), T = D.text, $ = (id) => document.getElementById(id), MAX = 100;
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
const nodes = new Map(D.nodes.map((n) => [n.id, n])), ins = new Map(), outs = new Map(), kinds = new Set();
for (const e of D.edges) { (ins.get(e.to) || ins.set(e.to, []).get(e.to)).push(e); (outs.get(e.from) || outs.set(e.from, []).get(e.from)).push(e); }
const name = (n) => String(n.name || n.id), at = (x) => (x.file ? x.file + (x.line ? ':' + x.line : '') : '');
let current = null;
const item = (n, extra, go) => { const li = el('li'), b = el('button', name(n)); b.append(el('small', [n.missing ? T.missing : n.kind, ...extra].filter(Boolean).join(' · '))); b.onclick = go; if (n.id === current) b.setAttribute('aria-current', 'true'); li.append(b); return li; };
const list = () => {
  const q = $('q').value.trim().toLowerCase(), hit = D.nodes.filter((n) => (!kinds.size || kinds.has(n.kind)) && (!q || (n.id + ' ' + name(n) + ' ' + (n.file || '')).toLowerCase().includes(q)));
  $('list').replaceChildren(...hit.slice(0, MAX).map((n) => item(n, [n.name ? n.id : ''], () => pick(n.id))));
  $('more').textContent = hit.length > MAX ? '+' + (hit.length - MAX) + ' ' + T.more : '';
};
const side = (title, edges, end) => { const box = el('div'), ul = el('ul'); box.append(el('h3', title + ' (' + edges.length + ')')); if (!edges.length) box.append(el('p', T.none)); ul.append(...edges.map((e) => item(nodes.get(e[end]), [e.rel, e.chance !== undefined ? String(e.chance) : '', e.count !== undefined ? '× ' + e.count : '', e.on === false ? T.off : '', e.sure === false ? T.guess : '', at(e)], () => pick(e[end])))); box.append(ul); return box; };
const pick = (id) => {
  current = id; const n = nodes.get(id), box = $('node'), dl = el('dl'), cols = el('div', undefined, 'cols');
  for (const [k, v] of Object.entries(n)) if (!['name', 'missing', 'reach'].includes(k)) dl.append(el('dt', k), el('dd', typeof v === 'object' ? JSON.stringify(v) : String(v)));
  cols.append(side(T.from, ins.get(id) || [], 'from'), side(T.to, outs.get(id) || [], 'to'));
  box.replaceChildren(el('h2', name(n)), el('small', n.reach === 2 ? T.reach : n.reach ? T.doubt : T.hole, n.reach ? '' : 'bad'), dl, cols);
  history.replaceState(null, '', '#' + encodeURIComponent(id)); list();
};
for (const k of [...new Set(D.nodes.map((n) => n.kind))].sort()) { const b = el('button', k); b.setAttribute('aria-pressed', 'false'); b.onclick = () => { kinds.has(k) ? kinds.delete(k) : kinds.add(k); b.setAttribute('aria-pressed', String(kinds.has(k))); list(); }; $('kinds').append(b); }
$('q').oninput = list;
let first = ''; try { first = decodeURIComponent(location.hash.slice(1)); } catch {}
if (nodes.has(first)) pick(first); else list();
}`;

function page({ project, graph, reach, built, lang }) {
  const t = TEXT[lang] || TEXT.en;
  const nodes = graph.nodes.map((n) => ({ ...n, reach: reach.sure.has(n.id) ? 2 : reach.maybe.has(n.id) ? 1 : 0 }));
  return `<!DOCTYPE html>
<html lang="${esc(TEXT[lang] ? lang : 'en')}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(project)}</title><style>${CSS}</style></head>
<body><header><h1>${esc(project)}</h1><p>${graph.nodes.length} ${t.nodes}, ${graph.edges.length} ${t.connections}. ${t.built} ${esc(built)}</p></header>
<main><div><input id="q" type="search" placeholder="${esc(t.search)}" aria-label="${esc(t.search)}"><div id="kinds"></div><ul id="list"></ul><p id="more"></p></div><div id="node" aria-live="polite">${esc(t.pick)}</div></main>
<script id="data" type="application/json">${json({ text: t, nodes, edges: graph.edges })}</script>
<script>${SCRIPT}</script></body></html>
`;
}

module.exports = { page };
