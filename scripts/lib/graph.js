'use strict';
// The dependency graph of a project: what gives what, and what asks for it. The plugin knows nodes, connections and
// reachability only; what they mean is in a reader the project owns, a command set in the configuration (never taken
// from a note) that prints { nodes: [{ id, kind, name, file, line, … }], edges: [{ from, to, rel, … }] }.
// Builds are kept in <vault>/.brain/graphs/<project>/ (never in git), the latest ones only.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { writeWhole } = require('./files');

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

function runReader({ reader, dir }, ms = TIMEOUT_MS) {
  if (!fs.existsSync(dir)) throw fail('graph-reader', { why: `its folder is not there: ${dir}` });
  const r = spawnSync(process.execPath, [path.join(__dirname, 'graphreader.js'), String(ms), reader], { cwd: dir, encoding: 'utf8', timeout: ms + 15000, maxBuffer: MAX_OUTPUT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status === require('./graphreader').OVER || (r.error && r.error.code === 'ETIMEDOUT')) throw fail('graph-reader', { why: `no answer in ${ms / 1000} seconds` });
  if (r.error) throw fail('graph-reader', { why: r.error.message });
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

// The folder of a project's builds, whatever the case it was typed in, or null.
function buildsDir(vault, project) {
  try {
    const root = path.dirname(dirOf(vault, project));
    const name = fs.readdirSync(root).find((n) => lower(n) === lower(project));
    return name ? path.join(root, name) : null;
  } catch {
    return null;
  }
}

function load(vault, project, id) {
  try {
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dirOf(vault, project), `${id}.json.gz`))).toString('utf8'));
  } catch {
    throw fail('graph-lost', { project });
  }
}

// The builds that cards still open are compared with once they are done.
function awaited(vault) {
  const tasks = require('./tasks');
  return new Set(tasks.itemFiles(vault).map((f) => tasks.readNote(f).data).filter((d) => d.touches_since && !['completed', 'discarded'].includes(d.status)).map((d) => String(d.touches_since)));
}

// The same whatever the order the reader prints in.
const canon = (g) => JSON.stringify([g.nodes, g.edges].map((l) => l.map((x) => JSON.stringify(x)).sort()));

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
    let was = null;
    // one that cannot be read any more is replaced
    while (all.length && !was) {
      try {
        was = load(vault, project, all[0].id);
      } catch {
        fs.rmSync(path.join(dirOf(vault, project), `${all[0].id}.json.gz`), { force: true });
        all.shift();
      }
    }
    const [last] = all;
    const same = was && (JSON.stringify(was) === text || canon(was) === canon(graph));
    // a commit names a build only when the files were the ones of that commit
    const commits = commit && !dirty ? [commit] : [];
    if (same) Object.assign(last, { at: now.toISOString(), dirty, commits: [...new Set([...last.commits, ...commits])] });
    else {
      const base = now.toISOString().replace(/\D/g, '');
      let id = base;
      for (let n = 2; all.some((b) => b.id === id); n++) id = `${base}-${n}`;
      fs.mkdirSync(dirOf(vault, project), { recursive: true });
      writeWhole(path.join(dirOf(vault, project), `${id}.json.gz`), zlib.gzipSync(text));
      all.unshift({ id, at: now.toISOString(), commits, dirty, nodes: graph.nodes.filter((n) => !n.missing).length, edges: graph.edges.length });
    }
    const wait = all.length > KEEP ? awaited(vault) : new Set();
    const kept = all.filter((b, i) => i < KEEP || wait.has(b.id));
    writeWhole(indexOf(vault, project), JSON.stringify(kept, null, 2) + '\n');
    for (const b of all.filter((x) => !kept.includes(x))) fs.rmSync(path.join(dirOf(vault, project), `${b.id}.json.gz`), { force: true });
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
      if (!needsAll.has(id)) return true;
      // what it gives itself is no need
      const all = (ins.get(id) || []).filter((e) => e.from !== id);
      // nothing certain says what it needs
      if (!guess && !all.some((e) => e.sure !== false)) return false;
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
  const asked = (es) => new Map([...group(es, 'from')].map(([id, own]) => [id, own.map((e) => e.to)]));
  const asks = asked(graph.edges.filter(on));
  // a guess that something asks for a node is no proof that it is missed
  const needs = asked(graph.edges.filter((e) => on(e) && e.sure !== false));
  const end = (n) => listed(settings.end || [], n);
  const wanted = (n) => asks.has(n.id);
  return {
    unreachable: graph.nodes.filter((n) => !maybe.has(n.id) && needs.has(n.id)).map((n) => ({ ...n, asks: needs.get(n.id) })),
    ends: graph.nodes.filter((n) => !maybe.has(n.id) && !needs.has(n.id) && end(n)),
    guessed: graph.nodes.filter((n) => !maybe.has(n.id) && !needs.has(n.id) && !end(n) && wanted(n)).map((n) => ({ ...n, asks: asks.get(n.id) })),
    doubtful: graph.nodes.filter((n) => maybe.has(n.id) && !sure.has(n.id) && (wanted(n) || end(n))),
    useless: graph.nodes.filter((n) => maybe.has(n.id) && !wanted(n) && !end(n)),
  };
}

// The connections of the shortest way from a to b, or null.
function shortest(graph, a, b) {
  const found = spread(graph.edges.filter(on), a);
  return found.has(b) ? wayTo(found, b) : null;
}

// Every node the connections lead to from one, nearest first: id → { e, far }, the last connection of a shortest way and
// how many it has.
function spread(edges, id) {
  const outs = group(edges, 'from');
  const found = new Map([[id, { e: null, far: 0 }]]);
  for (const [at, { far }] of found) for (const e of outs.get(at) || []) if (!found.has(e.to)) found.set(e.to, { e, far: far + 1 });
  return found;
}

function wayTo(found, id) {
  const way = [];
  for (let { e } = found.get(id); e; ({ e } = found.get(e.from))) way.unshift(e);
  return way;
}

// What a change to a node may reach, from what gives to what is given, within `depth` connections: `sure` by certain
// ones only (also when a guess is a shorter way), `guessed` the rest, `beyond` how many are further away.
function impact(graph, id, depth = 3) {
  const edges = graph.edges.filter(on);
  const certain = spread(edges.filter((e) => e.sure !== false), id);
  const any = spread(edges, id);
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = { sure: [], guessed: [], beyond: 0 };
  for (const [to, { far }] of any) {
    if (to === id) continue;
    const sure = certain.has(to);
    if (far > depth) out.beyond++;
    else out[sure ? 'sure' : 'guessed'].push({ ...nodes.get(to), path: wayTo(sure ? certain : any, to) });
  }
  for (const k of ['sure', 'guessed']) out[k].sort((a, b) => a.path.length - b.path.length);
  return out;
}

// What the notes tie to the nodes of a project: id → { rules, cards, questions }, the ones still open.
function tied(ctx, project, graph) {
  const tasks = require('./tasks');
  const rules = require('./registers').list(ctx, 'rules', { project }).filter((r) => r.link);
  const cards = tasks.listItems(ctx, { project }).filter((i) => !['completed', 'discarded'].includes(i.status)).map((i) => ({ name: i.name, touches: [].concat(tasks.readNote(i.file).data.touches || []).map(String) }));
  // "<id>.<value> = …": the longest id that fits, an id may hold dots itself
  const nodeOf = (about) => graph.nodes.map((n) => n.id).filter((id) => about.startsWith(`${id}.`)).sort((a, b) => b.length - a.length)[0];
  const questions = require('./questions').list(ctx).filter((q) => q.about && lower(q.project || '') === lower(project)).map((q) => ({ text: q.text, to: q.to, node: nodeOf(q.about) }));
  return (id) => ({
    rules: rules.filter((r) => r.link.startsWith(`${id} -> `) || r.link.endsWith(` -> ${id}`)).map((r) => ({ n: r.n, text: r.text })),
    cards: cards.filter((c) => c.touches.includes(id)).map((c) => c.name),
    questions: questions.filter((q) => q.node === id).map(({ text, to }) => ({ text, to })),
  });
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
// for a line of text: a value may be a whole page
const brief = (v) => clip(show(v).replace(/\s+/g, ' ').trim(), 120);

function changes(a, b, defaults = {}) {
  const out = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (NOT_VALUES.has(k)) continue;
    const [x, y] = [a, b].map((o) => (o[k] === undefined ? defaults[k] : o[k]));
    if (JSON.stringify(x) !== JSON.stringify(y)) out.push(`${k} ${brief(x)} → ${brief(y)}`);
  }
  return out;
}

// The connections of two graphs with the same from, to and rel, two by two: the equal ones first, so the order of
// repeated ones says nothing; then what is left. → [[old | undefined, new | undefined]]
function pairs(a, b) {
  const by = (edges) => {
    const out = new Map();
    for (const e of edges) {
      const k = JSON.stringify([e.from, e.to, e.rel]);
      if (!out.has(k)) out.set(k, []);
      out.get(k).push(e);
    }
    return out;
  };
  const [x, y] = [by(a), by(b)];
  return [...new Set([...y.keys(), ...x.keys()])].flatMap((k) => {
    let [p, q] = [x.get(k) || [], y.get(k) || []];
    if (p.length > 1 || q.length > 1) {
      const have = new Map();
      for (const e of p) have.set(JSON.stringify(e), (have.get(JSON.stringify(e)) || 0) + 1);
      const same = new Map();
      q = q.filter((e) => {
        const s = JSON.stringify(e);
        if (!have.get(s)) return true;
        have.set(s, have.get(s) - 1);
        same.set(s, (same.get(s) || 0) + 1);
        return false;
      });
      p = p.filter((e) => {
        const s = JSON.stringify(e);
        if (!same.get(s)) return true;
        same.set(s, same.get(s) - 1);
        return false;
      });
    }
    return Array.from({ length: Math.max(p.length, q.length) }, (_, i) => [p[i], q[i]]);
  });
}

// `only`: ids of nodes; just what touches them.
function diff(a, b, settings, { only } = {}) {
  const keepE = (e) => !only || only.includes(e.from) || only.includes(e.to);
  const [an, bn] = [a, b].map((g) => new Map(g.nodes.map((n) => [n.id, n])));
  const both = pairs(a.edges, b.edges).filter(([x, y]) => keepE(y || x));
  const nameOf = (id) => brief(label(bn.get(id) || an.get(id) || { id }));
  const keepN = (n) => !only || only.includes(n.id);
  const edge = (e) => ({ ...e, text: `${nameOf(e.from)} → ${brief(e.rel)} → ${nameOf(e.to)}` });
  const before = reachable(a, settings).maybe;
  const after = reachable(b, settings).maybe;
  return {
    nodesAdded: b.nodes.filter((n) => !an.has(n.id) && keepN(n)).map((n) => ({ id: n.id, text: label(n) })),
    nodesGone: a.nodes.filter((n) => !bn.has(n.id) && keepN(n)).map((n) => ({ id: n.id, text: label(n) })),
    nodesChanged: b.nodes.filter((n) => an.has(n.id) && keepN(n)).map((n) => ({ id: n.id, text: label(n), changes: changes(an.get(n.id), n) })).filter((n) => n.changes.length),
    added: both.filter(([x]) => !x).map(([, y]) => edge(y)),
    gone: both.filter(([, y]) => !y).map(([x]) => edge(x)),
    changed: both.filter(([x, y]) => x && y).map(([x, y]) => ({ ...edge(y), changes: changes(x, y, { on: true, sure: true }) })).filter((e) => e.changes.length),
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

// "<a> -> <b>" → the two ids, checked in the graph. An id may hold an arrow itself: every arrow is tried.
function parseLink(graph, text) {
  const t = String(text).trim();
  const ways = [...t.matchAll(/->|→/g)].map((m) => [t.slice(0, m.index).trim(), t.slice(m.index + m[0].length).trim()]).filter(([a, b]) => a && b);
  if (!ways.length) throw fail('bad-link', { text });
  const ids = new Set(graph.nodes.map((n) => n.id));
  const exact = ways.find(([a, b]) => ids.has(a) && ids.has(b));
  if (exact) return exact.join(' -> ');
  let first = null;
  for (const [a, b] of ways) {
    try {
      return `${find(graph, a).id} -> ${find(graph, b).id}`;
    } catch (e) {
      first = first || e;
    }
  }
  throw first;
}

const holds = (graph, link) => graph.edges.some((e) => `${e.from} -> ${e.to}` === link && on(e));

// The rules of the project whose connection is gone.
const brokenRules = (ctx, project, graph) => require('./registers').list(ctx, 'rules', { project }).filter((r) => r.link && !holds(graph, r.link));

// "<id>.<value>" → its value now; the id may hold dots itself. undefined when the node or the value is not there.
function valueOf(graph, about) {
  for (let k = about.lastIndexOf('.'); k > 0; k = about.lastIndexOf('.', k - 1)) {
    const n = graph.nodes.find((x) => x.id === about.slice(0, k));
    const key = about.slice(k + 1);
    if (n) return Object.hasOwn(n, key) ? show(n[key]).replace(/\s+/g, ' ').trim().replace(/ · /g, ' - ') : undefined;
  }
  return undefined;
}

// "<id>.<value> = <what it was>", as a question keeps it → { key, was, now }; now undefined when it is not there.
function compared(graph, about) {
  const cuts = [...about.matchAll(/ = /g)].map((m) => [about.slice(0, m.index), about.slice(m.index + 3)]);
  const [key, was] = cuts.find(([k]) => valueOf(graph, k) !== undefined) || cuts[0] || [about, ''];
  return { key, was, now: valueOf(graph, key) };
}

module.exports = { buildsDir, dirOf, KEEP, runReader, compared, normalize, builds, build, latest, earlier, load, find, label, place, on, reachable, holes, shortest, impact, tied, near, mermaid, diff, diffLines, parseLink, brokenRules, valueOf };
