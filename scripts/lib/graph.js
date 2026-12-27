'use strict';
// The dependency graph of a project: what gives what, and what asks for it. The plugin knows nodes, connections and
// reachability only; what they mean is in a reader the project owns, a command set in the configuration (never taken
// from a note) that prints { nodes: [{ id, kind, name, file, line, … }], edges: [{ from, to, rel, … }] }.
// Builds are kept in <vault>/.brain/graphs/<project>/ (never in git), the latest ones only.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const KEEP = 10;
const TIMEOUT_MS = 120000;
const MAX_OUTPUT = 256 * 1024 * 1024;
const fail = (code, extra) => Object.assign(new Error(code), extra);
const lower = (s) => String(s).normalize('NFC').toLowerCase();
const clip = (s, n = 300) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// --- reading ---

// Checks what the reader printed. A node only named by a connection is added as `missing`.
function normalize(raw) {
  if (!raw || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) throw fail('bad-graph', { graph: 'it needs "nodes" and "edges", two lists' });
  const bad = (why) => Object.assign(new Error(`bad-graph: ${why}`), { graph: why });
  const nodes = new Map();
  raw.nodes.forEach((n, i) => {
    if (!n || (typeof n.id !== 'string' && typeof n.id !== 'number') || n.id === '') throw bad(`node ${i + 1} has no id`);
    const id = String(n.id);
    if (nodes.has(id)) throw bad(`two nodes with id "${id}"`);
    nodes.set(id, { ...n, id, kind: String(n.kind || 'node') });
  });
  const edges = raw.edges.map((e, i) => {
    if (!e || e.from === undefined || e.to === undefined || e.from === '' || e.to === '') throw bad(`connection ${i + 1} needs "from" and "to"`);
    const out = { ...e, from: String(e.from), to: String(e.to), rel: String(e.rel || 'gives') };
    for (const id of [out.from, out.to]) if (!nodes.has(id)) nodes.set(id, { id, kind: '?', missing: true });
    return out;
  });
  return { nodes: [...nodes.values()], edges };
}

function runReader({ reader, dir }) {
  if (!fs.existsSync(dir)) throw fail('graph-reader', { why: `its folder is not there: ${dir}` });
  const r = spawnSync(reader, { shell: true, cwd: dir, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error) throw fail('graph-reader', { why: r.error.code === 'ETIMEDOUT' ? `no answer in ${TIMEOUT_MS / 1000} seconds` : r.error.message });
  if (r.status !== 0) throw fail('graph-reader', { why: `exit ${r.status}${r.stderr.trim() ? `: ${clip(r.stderr.trim())}` : ''}` });
  try {
    return normalize(JSON.parse(r.stdout.replace(/^\uFEFF/, '')));
  } catch (e) {
    throw fail('graph-format', { why: e.graph || 'not JSON; it must be { "nodes": [], "edges": [] }' });
  }
}

// --- builds ---

const dirOf = (vault, project) => path.join(vault, '.brain', 'graphs', project);
const indexOf = (vault, project) => path.join(dirOf(vault, project), 'index.json');

// The builds kept, the latest first: { id, at, commits, dirty, nodes, edges }.
function builds(vault, project) {
  try {
    const b = JSON.parse(fs.readFileSync(indexOf(vault, project), 'utf8'));
    return Array.isArray(b) ? b : [];
  } catch {
    return [];
  }
}

const load = (vault, project, id) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dirOf(vault, project), `${id}.json.gz`))).toString('utf8'));

function latest(vault, project) {
  const [b] = builds(vault, project);
  if (!b) throw fail('no-graph', { project });
  return { build: b, graph: load(vault, project, b.id) };
}

function headOf(dir) {
  const git = require('./git');
  try {
    return { commit: git.run(dir, ['rev-parse', 'HEAD']).trim(), dirty: !!git.run(dir, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no']).trim() };
  } catch {
    return { commit: null, dirty: false };
  }
}

// Reads the project again. The same graph as the last one only gets the new time and commit.
function build(vault, project, settings, now = new Date()) {
  const graph = runReader(settings);
  const { commit, dirty } = headOf(settings.dir);
  const text = JSON.stringify(graph);
  return require('./lock').withLock(vault, () => {
    const all = builds(vault, project);
    const [last] = all;
    const same = last && JSON.stringify(load(vault, project, last.id)) === text;
    // a commit names a build only when the files were the ones of that commit
    const commits = commit && !dirty ? [commit] : [];
    if (same) Object.assign(last, { at: now.toISOString(), dirty, commits: [...new Set([...last.commits, ...commits])] });
    else {
      const base = now.toISOString().replace(/\D/g, '');
      let id = base;
      for (let n = 2; all.some((b) => b.id === id); n++) id = `${base}-${n}`;
      fs.mkdirSync(dirOf(vault, project), { recursive: true });
      fs.writeFileSync(path.join(dirOf(vault, project), `${id}.json.gz`), zlib.gzipSync(text));
      all.unshift({ id, at: now.toISOString(), commits, dirty, nodes: graph.nodes.filter((n) => !n.missing).length, edges: graph.edges.length });
    }
    const kept = all.slice(0, KEEP);
    fs.writeFileSync(indexOf(vault, project), JSON.stringify(kept, null, 2) + '\n');
    for (const b of all.slice(KEEP)) fs.rmSync(path.join(dirOf(vault, project), `${b.id}.json.gz`), { force: true });
    return { build: kept[0], graph, same: !!same, commit };
  });
}

// The build to compare the latest with: the one before it, or the one made at a commit, or by id.
function earlier(vault, project, ref) {
  const all = builds(vault, project);
  if (!all.length) throw fail('no-graph', { project });
  const b = ref ? all.find((x) => x.id === ref || x.commits.some((c) => /^[0-9a-f]{4,40}$/i.test(ref) && c.startsWith(ref.toLowerCase()))) : all[1];
  if (!b) throw fail('no-earlier-graph', { ref, commits: all.flatMap((x) => x.commits.slice(-1)).map((c) => c.slice(0, 7)) });
  return { build: b, graph: load(vault, project, b.id) };
}

// --- questions ---

const label = (n) => String(n.name || n.id);
const place = (x) => (x.file ? `${x.file}${x.line ? `:${x.line}` : ''}` : '');
const on = (e) => e.on !== false;
// key → the edges with it
const group = (edges, key) => {
  const out = new Map();
  for (const e of edges) {
    if (!out.has(e[key])) out.set(e[key], []);
    out.get(e[key]).push(e);
  }
  return out;
};

// The node with this id, else this name, else the only one holding the text.
function find(graph, query) {
  const q = lower(query).trim();
  const exact = graph.nodes.find((n) => n.id === query) || graph.nodes.find((n) => lower(n.id) === q);
  if (exact) return exact;
  let hits = graph.nodes.filter((n) => n.name && lower(n.name) === q);
  if (!hits.length) hits = graph.nodes.filter((n) => lower(n.id).includes(q) || (n.name && lower(n.name).includes(q)));
  if (hits.length === 1) return hits[0];
  if (hits.length) throw fail('many-nodes', { query, nodes: hits.slice(0, 10).map((n) => `${n.id}${n.name ? ` (${n.name})` : ''}`), more: Math.max(0, hits.length - 10) });
  const near = require('./names').nearest(query, [...new Set(graph.nodes.flatMap((n) => [n.id, n.name]).filter(Boolean).map(String))]);
  throw fail('no-node', { query, near });
}

const listed = (list, n) => list.some((x) => x === n.id || x === n.kind || (n.name && lower(x) === lower(n.name)));

// What can be had from the start nodes: `sure`, following only the connections the reader is certain of, and `maybe`, the
// guessed ones too. A node needs one of its inputs, or all of them (`needs: "all"`, or a kind set so).
function reachable(graph, settings) {
  const start = graph.nodes.filter((n) => n.start === true || listed(settings.start || [], n));
  const needsAll = new Set(graph.nodes.filter((n) => n.needs === 'all' || (n.needs !== 'any' && (settings.all || []).includes(n.kind))).map((n) => n.id));
  const outs = group(graph.edges.filter(on), 'from');
  const ins = group(graph.edges.filter(on), 'to');
  const walk = (guess) => {
    const got = new Set(start.map((n) => n.id));
    const todo = [...got];
    const ready = (id) => {
      const all = ins.get(id) || [];
      if (!needsAll.has(id)) return true;
      // with guesses allowed, a guessed need does not hold a node back
      const must = guess && all.some((e) => e.sure !== false) ? all.filter((e) => e.sure !== false) : all;
      return must.every((e) => got.has(e.from));
    };
    while (todo.length) {
      for (const e of outs.get(todo.pop()) || []) {
        if (got.has(e.to) || (!guess && e.sure === false && !needsAll.has(e.to)) || !ready(e.to)) continue;
        got.add(e.to);
        todo.push(e.to);
      }
    }
    return got;
  };
  return { sure: walk(false), maybe: walk(true) };
}

function holes(graph, settings) {
  const { sure, maybe } = reachable(graph, settings);
  const asks = new Map([...group(graph.edges.filter(on), 'from')].map(([id, es]) => [id, es.map((e) => e.to)]));
  const end = (n) => listed(settings.end || [], n);
  const wanted = (n) => asks.has(n.id);
  return {
    unreachable: graph.nodes.filter((n) => !maybe.has(n.id) && wanted(n)).map((n) => ({ ...n, asks: asks.get(n.id) })),
    ends: graph.nodes.filter((n) => !maybe.has(n.id) && !wanted(n) && end(n)),
    doubtful: graph.nodes.filter((n) => maybe.has(n.id) && !sure.has(n.id) && (wanted(n) || end(n))),
    useless: graph.nodes.filter((n) => maybe.has(n.id) && !wanted(n) && !end(n)),
  };
}

// The connections of the shortest way from a to b, or null.
function shortest(graph, a, b) {
  const outs = group(graph.edges.filter(on), 'from');
  const came = new Map([[a, null]]);
  const queue = [a];
  for (let i = 0; i < queue.length && !came.has(b); i++) {
    for (const e of outs.get(queue[i]) || []) {
      if (came.has(e.to)) continue;
      came.set(e.to, e);
      queue.push(e.to);
    }
  }
  if (!came.has(b)) return null;
  const way = [];
  for (let e = came.get(b); e; e = came.get(e.from)) way.unshift(e);
  return way;
}

// The nodes within `depth` connections of one, in either direction, and the connections among them.
function near(graph, id, depth = 1) {
  const ids = new Set([id]);
  for (let d = 0; d < depth; d++) {
    const ring = [...ids];
    const at = new Set(ring);
    for (const e of graph.edges) {
      if (at.has(e.from)) ids.add(e.to);
      if (at.has(e.to)) ids.add(e.from);
    }
  }
  return { nodes: graph.nodes.filter((n) => ids.has(n.id)), edges: graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) };
}

// Mermaid reads quotes, brackets and pipes even inside a quoted label: written as its own entities.
const safe = (s) => String(s).replace(/"/g, '#quot;').replace(/[#<>[\]{}|`\\]/g, (c, i, all) => (c === '#' && all.startsWith('#quot;', i) ? c : `#${c.charCodeAt(0)};`)).replace(/\s+/g, ' ');

function mermaid(part, id) {
  const key = new Map(part.nodes.map((n, i) => [n.id, `n${i + 1}`]));
  return ['```mermaid', 'flowchart LR', ...part.nodes.map((n) => `  ${key.get(n.id)}["${safe(label(n))}"]`), ...part.edges.map((e) => `  ${key.get(e.from)} ${on(e) && e.sure !== false ? '-->' : '-.->'}|"${safe(e.rel)}"| ${key.get(e.to)}`), `  style ${key.get(id)} stroke-width:3px`, '```'].join('\n');
}

// --- changes ---

const NOT_VALUES = new Set(['id', 'file', 'line', 'from', 'to', 'rel', 'missing']);
const show = (v) => (v === undefined ? 'none' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function changes(a, b, defaults = {}) {
  const out = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (NOT_VALUES.has(k)) continue;
    const [x, y] = [a, b].map((o) => (o[k] === undefined ? defaults[k] : o[k]));
    if (JSON.stringify(x) !== JSON.stringify(y)) out.push(`${k} ${show(x)} → ${show(y)}`);
  }
  return out;
}

// Connections by from, to and rel; a repeated one also by its place among its equals.
function byKey(edges) {
  const out = new Map();
  for (const e of edges) {
    const k = JSON.stringify([e.from, e.to, e.rel]);
    let key = k;
    for (let n = 2; out.has(key); n++) key = `${k}#${n}`;
    out.set(key, e);
  }
  return out;
}

// `only`: ids of nodes; just what touches them.
function diff(a, b, settings, { only } = {}) {
  const [an, bn] = [a, b].map((g) => new Map(g.nodes.map((n) => [n.id, n])));
  const [ae, be] = [a, b].map((g) => byKey(g.edges));
  const nameOf = (id) => label(bn.get(id) || an.get(id) || { id });
  const keepN = (n) => !only || only.includes(n.id);
  const keepE = (e) => !only || only.includes(e.from) || only.includes(e.to);
  const edge = (e) => ({ ...e, text: `${nameOf(e.from)} → ${e.rel} → ${nameOf(e.to)}` });
  const before = reachable(a, settings).maybe;
  const after = reachable(b, settings).maybe;
  return {
    nodesAdded: b.nodes.filter((n) => !an.has(n.id) && keepN(n)).map((n) => ({ id: n.id, text: label(n) })),
    nodesGone: a.nodes.filter((n) => !bn.has(n.id) && keepN(n)).map((n) => ({ id: n.id, text: label(n) })),
    nodesChanged: b.nodes.filter((n) => an.has(n.id) && keepN(n)).map((n) => ({ id: n.id, text: label(n), changes: changes(an.get(n.id), n) })).filter((n) => n.changes.length),
    added: [...be].filter(([k, e]) => !ae.has(k) && keepE(e)).map(([, e]) => edge(e)),
    gone: [...ae].filter(([k, e]) => !be.has(k) && keepE(e)).map(([, e]) => edge(e)),
    changed: [...be].filter(([k, e]) => ae.has(k) && keepE(e)).map(([k, e]) => ({ ...edge(e), changes: changes(ae.get(k), e, { on: true, sure: true }) })).filter((e) => e.changes.length),
    lost: b.nodes.filter((n) => before.has(n.id) && !after.has(n.id) && keepN(n)).map((n) => ({ id: n.id, text: label(n) })),
    found: b.nodes.filter((n) => an.has(n.id) && !before.has(n.id) && after.has(n.id) && keepN(n)).map((n) => ({ id: n.id, text: label(n) })),
  };
}

function diffLines(d) {
  return [
    ...d.nodesAdded.map((n) => `+ ${n.text}`),
    ...d.nodesGone.map((n) => `- ${n.text}`),
    ...d.nodesChanged.map((n) => `~ ${n.text}: ${n.changes.join(', ')}`),
    ...d.added.map((e) => `+ ${e.text}`),
    ...d.gone.map((e) => `- ${e.text}`),
    ...d.changed.map((e) => `~ ${e.text}: ${e.changes.join(', ')}`),
    ...(d.lost.length ? [`no longer reachable: ${d.lost.map((n) => n.text).join(', ')}`] : []),
    ...(d.found.length ? [`now reachable: ${d.found.map((n) => n.text).join(', ')}`] : []),
  ];
}

// --- what notes keep about the graph ---

// "<a> -> <b>" → the two ids, checked in the graph.
function parseLink(graph, text) {
  const m = /^(.+?)\s*(?:->|→)\s*(.+)$/.exec(String(text).trim());
  if (!m) throw fail('bad-link', { text });
  return `${find(graph, m[1]).id} -> ${find(graph, m[2]).id}`;
}

function holds(graph, link) {
  const [a, b] = link.split(' -> ');
  return graph.edges.some((e) => e.from === a && e.to === b && on(e));
}

// The rules of the project whose connection is gone.
const brokenRules = (ctx, project, graph) => require('./registers').list(ctx, 'rules', { project }).filter((r) => r.link && !holds(graph, r.link));

// "<id>.<value>" → its value now; the id may hold dots itself. undefined when the node or the value is not there.
function valueOf(graph, about) {
  for (let k = about.lastIndexOf('.'); k > 0; k = about.lastIndexOf('.', k - 1)) {
    const n = graph.nodes.find((x) => x.id === about.slice(0, k));
    if (n) return n[about.slice(k + 1)] === undefined ? undefined : show(n[about.slice(k + 1)]);
  }
  return undefined;
}

module.exports = { KEEP, normalize, builds, build, latest, earlier, load, find, label, place, on, reachable, holes, shortest, near, mermaid, diff, diffLines, parseLink, brokenRules, valueOf };
