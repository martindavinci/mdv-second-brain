#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const config = require('./lib/config');
const vault = require('./lib/vault');
const tasks = require('./lib/tasks');
const state = require('./lib/state');
const git = require('./lib/git');
const writes = require('./lib/writes');
const { isInside } = require('./lib/paths');
const { resolveWorkspace, projectFor, projectDirs, projectCandidate } = require('./lib/resolve');
const { projectName, parseYmd } = require('./lib/names');
const { locate, folderConfigFile, LOCAL_VAULT } = require('./lib/locate');
const { writeWhole, lostOnes, sweep } = require('./lib/files');

const usage = require('./lib/usage');

const BOOL = new Set(['help', 'json', 'yes', 'blocked', 'open', 'quick', 'apply', 'archive', 'plan', 'here', 'config-here', 'remove', 'dry-run', 'fix', 'day', 'week', 'month', 'refresh', 'remote', 'quiet', 'no-feed', 'all', 'force', 'off', 'forget', 'undistilled', 'reports', 'by-session', 'urgent', 'placeholder', 'placeholders', 'due', 'explain', 'receipt', 'visibility', 'workspaces', 'allow-words']);
// commands that only read: nothing to put on the session's list of files
const READS = new Set(['list', 'show', 'get', 'export', 'lint', 'claims', 'next']);
const GIT_MODES = ['per-workspace', 'single', 'none', 'host'];

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  const set = (k, v) => {
    flags[k] = k in flags ? [].concat(flags[k], v) : v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) set(key, a.slice(eq + 1));
      else if ((BOOL.has(key) && !usage.takesText(pos[0], pos[1], key)) || i + 1 >= argv.length) set(key, true);
      else set(key, argv[++i]);
    } else if (a === '-m' && i + 1 < argv.length) set('m', argv[++i]);
    else if (a === '-h') set('help', true);
    else pos.push(a);
  }
  return { flags, pos };
}

class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const str = (v) => (typeof v === 'string' && v !== '' ? v : Array.isArray(v) ? str(v[v.length - 1]) : undefined);
const list = (v) => (v === undefined || v === true ? [] : [].concat(v).filter((x) => typeof x === 'string'));
const stateDirOf = (env) => path.join(path.dirname(env.cfgFile), 'state');

// A real session id, or `literal` when the skill could not substitute ${CLAUDE_SESSION_ID}.
function sessionOf(flags) {
  const s = str(flags.session);
  if (!s) return {};
  return s.includes('${') ? { literal: true } : { sid: s };
}

// The language of the system, for the setup that asks nothing.
function systemLanguage(env) {
  const m = /^[a-z]{2,3}(?![a-z])/i.exec(env.locale || Intl.DateTimeFormat().resolvedOptions().locale || '');
  return m ? m[0].toLowerCase() : 'en';
}

// Known before anything is written: a setup that stops half way leaves the folder mapped to a brain that answers nothing.
function initLanguage(env, name) {
  const { flags, cfg } = env;
  if (str(flags.language) || vault.languageFor(cfg, name)) return str(flags.language);
  if (!flags.quick) throw languageError(env, name);
  return systemLanguage(env);
}

const languageNote = (env, name, language) => (language && !str(env.flags.language) ? ` (language: ${language}, the system's; another one for the notes made from now on: brain workspace add ${name} --language <code>)` : '');

// The command to give again is the one that stopped, with its options.
function languageError(env, name) {
  const flags = env.asked || env.flags;
  const said = ['here', 'config-here'].filter((f) => flags[f]).map((f) => ` --${f}`);
  for (const f of ['path', 'vault', 'git-mode', 'identity']) if (str(flags[f])) said.push(` --${f} ${/[^\w.:\\/~-]/.test(flags[f]) ? `"${flags[f]}"` : flags[f]}`);
  return new CliError(4, `language-required: run: brain init ${name}${said.join('')} --language <code>`);
}

function ensure(env, name, language, repair = false) {
  try {
    return vault.ensureVault(env.cfg, name, { language, cfgFile: env.cfgFile, repair });
  } catch (e) {
    if (e.message === 'language-required') throw languageError(env, name);
    const v = config.vaultPathFor(env.cfg, name);
    // a volume that is not mounted may also say EACCES: the sandbox's advice comes after
    if (e.code && e.path && !fs.existsSync(v) && isInside(e.path, v)) throw new CliError(8, `vault not reachable: ${v} (${e.code}) — connect its drive, or give the workspace another folder: brain workspace add ${name} --vault <folder>${notWritable(e) ? `; otherwise: ${notWritable(e).message}` : ''}`);
    throw e;
  }
}

function chosen(env) {
  const { cfg, flags, cwd } = env;
  const c = require('./lib/where').choose(cfg, { cwd, name: str(flags.workspace), sid: sessionOf(flags).sid, stateDir: stateDirOf(env) });
  if (c.name && !cfg.workspaces[c.name]) throw new CliError(2, `unknown workspace: ${c.name}`);
  return c;
}

function workspaceCtx(env) {
  const { cfg, flags } = env;
  const { name } = chosen(env);
  if (!name) throw new CliError(2, 'not in a workspace: run brain init');
  const v = config.vaultPathFor(cfg, name);
  if (!env.readOnly) ensure(env, name);
  else if (!fs.existsSync(path.join(v, '.brain', 'initialized'))) throw new CliError(2, 'this workspace has no vault yet: nothing to look at');
  return {
    name,
    ctx: { ws: name, ...(env.now ? { now: env.now } : {}), vault: v, boardFile: path.join(v, config.boardPathFor(cfg, name)), lang: vault.languageFor(cfg, name) || 'en', sid: sessionOf(flags).sid, budgets: cfg.budgets, agent: str(flags.agent), publicCards: !!cfg.workspaces[name].publicBoard && !cfg.workspaces[name].publicBoard.off },
  };
}

function out(env, value, human) {
  env.stdout.write(env.flags.json ? JSON.stringify(value, null, 2) + '\n' : human + '\n');
}

const rel = (ctx, f) => path.relative(ctx.vault, f).replace(/\\/g, '/');

function requireArg(v, what) {
  if (v === undefined || v === true || v === '') throw new CliError(2, `missing ${what}`);
  return v;
}

// The cwd's project, whatever --project says.
function cwdProjectRaw(env, ws) {
  const raw = projectFor(env.cfg, ws, env.cwd);
  return raw ? projectName(raw) : undefined;
}

function cwdProject(env, ws) {
  const explicit = str(env.flags.project);
  if (explicit) return explicit;
  const raw = projectFor(env.cfg, ws, env.cwd);
  return raw ? projectName(raw) : undefined;
}

// The line `add` prints when the cwd's folder was not taken as a project.
function routingWarning(env, ws) {
  if (str(env.flags.project) || projectFor(env.cfg, ws, env.cwd)) return null;
  const seg = projectCandidate(env.cfg, ws, env.cwd);
  return seg ? `cwd folder "${seg}" is not a project (no hub, not a repo): added to the workspace root; pass --project <p> to choose` : null;
}

// What a move did: the lane, a card moved alone, the checkbox ticked (or why none was) in the linked note section.
const someOf = (all, n = 3) => `${all.slice(0, n).join('; ')}${all.length > n ? `; +${all.length - n} more` : ''}`;

function moveReport(r, status) {
  const lines = [`${r.already ? `${r.name}: already ${status}${r.since ? ` (${r.since})` : ''}` : `${r.name} → ${status}`}${r.unproven ? ` (stage ${r.unproven}: nothing says it was tried; brain task stage "${r.name}" tested --proof "<proof>")` : ''}${r.notLive ? ` (not live: ${r.notLive.map((d) => `${tasks.destinationName(d)} (${d.stage || 'no proof'})`).join(', ')})` : ''}${r.cardOnly ? ` (card only: ${r.cardOnly} note)` : ''}`];
  if (r.left) lines.push(`left to prove: ${r.left.length} (${someOf(r.left)}) — in attention until ticked: brain note tick "${r.name}" "<text>"`);
  if (r.open) lines.push(`${r.open.length} ${r.open.length === 1 ? 'box' : 'boxes'} still open in it: ${someOf(r.open)}`);
  if (r.ticked) lines.push(`ticked in ${r.ticked.note}#${r.ticked.heading}: ${r.ticked.line}`);
  if (r.todoOpen) {
    const t = r.todoOpen;
    lines.push(`nothing ticked in ${t.note}#${t.heading} (${t.error ? t.error : 'no single match'}); open: ${t.open.join('; ') || 'none'} — brain note tick "${t.note}" "<text>"`);
  }
  return lines.join('\n');
}

// --touches: the nodes of the project's graph a card changes, with the build they are compared with once it is done.
function touchesOf(ctx, project, queries) {
  if (!queries.length) return undefined;
  if (!project) throw new CliError(2, '--touches needs a project (--project <p>)');
  const graph = require('./lib/graph');
  const { build, graph: g } = graph.latest(ctx.vault, projectName(project));
  return { ids: queries.map((q) => graph.find(g, q).id), since: build.id };
}

// When a card that touches nodes is done: what changed in them since it was made goes in its Log.
function touchedLog(env, ctx, file) {
  const note = tasks.readNote(file);
  const ids = [].concat(note.data.touches || []).map(String).filter(Boolean);
  const project = tasks.projectOfNote(file, note.data);
  const settings = ids.length && project && graphSettings(env, ctx.ws, projectName(project));
  if (!settings) return null;
  const graph = require('./lib/graph');
  const p = projectName(project);
  try {
    const { build, graph: now } = graph.latest(ctx.vault, p);
    if (build.id === String(note.data.touches_since)) return `graph: nothing read since this card was made; brain graph build --project ${p}, then brain graph diff`;
    const base = graph.builds(ctx.vault, p).find((b) => b.id === String(note.data.touches_since));
    if (!base) return `graph: not compared, the build this card was made on is no longer kept; brain graph diff <commit> compares with another`;
    const lines = graph.diffLines(graph.diff(graph.load(ctx.vault, p, base.id), now, settings, { only: ids }));
    const text = lines.length ? `${lines.slice(0, 10).join('; ')}${lines.length > 10 ? `; +${lines.length - 10} more` : ''}` : `no change to ${ids.join(', ')}`;
    require('./lib/notes').append(ctx, rel(ctx, file), { section: 'Log', text: `- ${tasks.today(ctx)} — graph: ${text}` });
    return `graph: ${text}`;
  } catch (e) {
    // the card is done all the same
    return `graph: not compared (${e.message})`;
  }
}

// The entries of --file, never next to one on the command line.
function fileLines(env, args) {
  if (args.length) throw new CliError(2, 'one on the command line or many with --file, not both');
  const file = path.resolve(env.cwd, requireArg(str(env.flags.file), '--file <path>'));
  const found = require('./lib/bulk').lines(readTextFile(file));
  if (!found.length) throw new CliError(2, `nothing to add in ${file}: a line each (headings, empty lines and ticked boxes are left out)`);
  return found;
}

// A card per line of a file: every name is looked at before the first is written.
// Many at once: a write that fails takes back the ones before it.
function allOrNone(ctx, fn) {
  try {
    return writes.undoable(ctx.vault, fn);
  } catch (e) {
    if (!ERRORS[e.message]) e.message = e.left ? `not all of it could be taken back, look at ${e.left.join(', ')}: ${e.message}` : `nothing added: ${e.message}`;
    throw e;
  }
}

function addTasks(env, kind, args) {
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  const project = cwdProject(env, ws);
  const seen = new Map();
  const bad = [];
  const plans = fileLines(env, args).map((title) => {
    try {
      const p = tasks.planItem(ctx, kind, { title, project });
      const key = p.name.normalize('NFC').toLowerCase();
      if (seen.has(key)) bad.push(`${title}: twice in the file`);
      seen.set(key, title);
      return p;
    } catch (e) {
      if (!ERRORS[e.message]) throw e;
      bad.push(`${title}: ${ERRORS[e.message](e, env.now).message}`);
      return null;
    }
  });
  if (bad.length) throw new CliError(2, [`nothing added, ${bad.length} of ${plans.length} cannot be:`, ...bad.map((b) => `- ${b}`)].join('\n'));
  if (str(flags.todo)) tasks.todoLink(ctx, str(flags.todo));
  const show = (p) => `- ${p.title} → ${rel(ctx, p.file)}`;
  if (flags['dry-run']) return out(env, { dryRun: true, items: plans }, [`would add ${plural(plans.length, kind)}:`, ...plans.map(show)].join('\n'));
  const made = allOrNone(ctx, () => plans.map((p) => tasks.addItem(ctx, kind, { title: p.title, project, feature: str(flags.feature), status: str(flags.status) || 'todo', todo: str(flags.todo), template: str(flags.template), touches: touchesOf(ctx, project, list(flags.touches)), destinations: list(flags.destination) })));
  const warning = routingWarning(env, ws);
  return out(env, { items: made.map((r) => ({ name: r.name, title: r.title, file: r.file, ...(r.similar && r.similar.length ? { similar: r.similar } : {}) })), ...(warning ? { warning } : {}) }, [
    `${plural(made.length, kind)} added:`,
    ...made.map((r) => `${show(r)}${r.similar && r.similar.length ? ` (similar: ${r.similar.map((s) => `"${s.name}"`).join(', ')})` : ''}`),
    ...(warning ? [warning] : []),
  ].join('\n'));
}

// Lines of a file added one after the other with `one`; what is already there (or twice in the file) is said, not an error.
function addLines(env, ctx, what, entries, one, isTwin) {
  if (env.flags['dry-run']) return out(env, { dryRun: true, entries }, [`would add ${plural(entries.length, what)}:`, ...entries.map((e) => `- ${e.text}${Object.entries(e).filter(([k, v]) => k !== 'text' && v).map(([k, v]) => ` [${v === true ? k : `${k}: ${v}`}]`).join('')}`)].join('\n'));
  const added = [];
  const there = [];
  allOrNone(ctx, () => entries.forEach((e) => {
    try {
      added.push(one(e));
    } catch (err) {
      if (err.message !== isTwin) throw err;
      there.push(e.text);
    }
  }));
  return out(env, { added, there }, [
    added.length ? `${plural(added.length, what, what === 'switch' ? 'switches' : undefined)} added: ${added.map((r) => `#${r.n}`).join(', ')}` : 'nothing new',
    ...(there.length ? [`already there: ${there.length}`, ...there.map((t) => `- ${t}`)] : []),
  ].join('\n'));
}

function cmdItems(env, kind, sub, args) {
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  const itemName = () => requireArg(args[0], 'name');
  switch (sub) {
    case 'add': {
      if ('file' in flags) return addTasks(env, kind, args);
      const title = requireArg(args.join(' '), 'title');
      const project = cwdProject(env, ws);
      if (flags['dry-run']) {
        const p = tasks.planItem(ctx, kind, { title, project });
        if (str(flags.todo)) tasks.todoLink(ctx, str(flags.todo));
        const warning = routingWarning(env, ws);
        const lines = [`would add ${kind} "${p.title}" → ${rel(ctx, p.file)} (${project ? `project ${project}` : 'workspace root'})`];
        if (p.title !== p.name) lines.push(`name: ${p.name} (title kept: ${p.title})`);
        if (warning) lines.push(warning);
        return out(env, { dryRun: true, ...p, project: project || null, ...(warning ? { warning } : {}) }, lines.join('\n'));
      }
      const r = kind === 'feature'
        ? tasks.addFeature(ctx, { title, project, lifecycle: str(flags.lifecycle) })
        : tasks.addItem(ctx, kind, { title, project, feature: str(flags.feature), status: str(flags.status) || 'todo', todo: str(flags.todo), template: str(flags.template), touches: touchesOf(ctx, project, list(flags.touches)), destinations: list(flags.destination) });
      const kept = r.title && r.title !== r.name ? `\nname: ${r.name} (${r.shortened ? 'shortened to fit a file name; ' : ''}title kept: ${r.title})` : '';
      const similar = r.similar && r.similar.length ? `\nsimilar: ${r.similar.map((s) => `"${s.name}" [${s.status}]`).join(', ')} — if it is the same work, keep one: brain ${kind} discard "${r.name}" --reason "double"` : '';
      const warning = routingWarning(env, ws);
      return out(env, { name: r.name, title: r.title, file: r.file, ...(similar ? { similar: r.similar } : {}), ...(warning ? { warning } : {}) }, `${kind} added: ${r.name} → ${rel(ctx, r.file)}${kept}${similar}${warning ? `\n${warning}` : ''}`);
    }
    case 'list': {
      if (kind === 'feature') throw new CliError(2, 'use: brain search <text> --type feature');
      const items = tasks.listItems(ctx, { kind, status: str(flags.status), project: str(flags.project), blocked: flags.blocked ? true : undefined });
      return out(env, items, items.length ? items.map((i) => `- ${i.name} [${i.status}${tasks.stageText(i) ? ` · ${tasks.stageText(i)}` : ''}]${i.blocked ? ' 🔒' : ''}${i.project ? ` (${i.project})` : ''}`).join('\n') : 'nothing');
    }
    case 'show': {
      const max = Number(str(flags['max-chars']) || 4000);
      const text = tasks.showItem(ctx, itemName(), { section: str(flags.section), maxChars: max > 0 ? max : 4000 });
      return out(env, { text }, text);
    }
    case 'move':
    case 'done':
    case 'discard': {
      const status = sub === 'move' ? requireArg(args[1], 'status') : sub === 'done' ? 'completed' : 'discarded';
      if ([].concat(flags.commit === undefined ? [] : flags.commit).some((c) => typeof c !== 'string' || !c)) throw new CliError(2, '--commit needs a sha');
      if (flags.reason === true) throw new CliError(2, '--reason needs a text');
      const left = [].concat(flags.left === undefined ? [] : flags.left);
      if (left.some((l) => typeof l !== 'string' || !l.trim())) throw new CliError(2, '--left needs a text: what is still to prove');
      const r = tasks.moveItem(ctx, itemName(), status, { commits: list(flags.commit), reason: str(flags.reason), left });
      const graphLog = status === 'completed' && !r.already ? touchedLog(env, ctx, r.file) : null;
      const held = status === 'in-progress' ? null : require('./lib/taken').drop(ctx.vault, r.file, env.now || new Date());
      const other = held && held.live && held.session !== ctx.sid ? require('./lib/daily').shortId(held.session) : null;
      return out(env, { ...r, ...(other ? { takenBy: other } : {}) }, `${moveReport(r, status)}${graphLog ? `\n${graphLog}` : ''}${other ? `\nit was taken by session ${other}: tell the user, that session may still be on it` : ''}`);
    }
    case 'take': {
      if (!ctx.sid) throw new CliError(2, `${kind} take needs --session <id>`);
      const now = env.now || new Date();
      const { shortId } = require('./lib/daily');
      const { old, ...r } = require('./lib/taken').start(ctx, itemName(), ctx.sid, { now, force: !!flags.force });
      const said = !old ? '' : old.live ? ` (it was session ${shortId(old.session)}'s: tell that session)` : ` (it was session ${shortId(old.session)}'s, silent since ${old.seen ? hhmmOf(old.seen, now) : 'long ago'})`;
      return out(env, { name: r.name, file: r.file, session: ctx.sid, ...(old ? { from: old.session } : {}) }, `taken: ${r.name}${said}`);
    }
    case 'stage': {
      for (const f of ['component', 'env', 'revision']) if (f in flags) requireArg(str(flags[f]), `--${f} <name>`);
      const r = tasks.setStage(ctx, itemName(), requireArg(args[1], 'stage'), { proof: str(flags.proof), component: str(flags.component), env: str(flags.env), revision: str(flags.revision) });
      return out(env, r, `${r.name}: ${r.at ? `${r.at} ` : ''}${r.stage}${r.revision ? ` (revision ${r.revision})` : ''}`);
    }
    case 'destinations': {
      const r = args.length > 1 ? tasks.setDestinations(ctx, itemName(), args.slice(1)) : tasks.getDestinations(ctx, itemName());
      return out(env, r, [r.name, ...(r.destinations.length ? r.destinations.map((d) => `- ${tasks.destinationLine(d)}`) : ['no destinations: one stage for the whole card'])].join('\n'));
    }
    case 'block':
    case 'unblock': {
      const r = tasks.setBlocked(ctx, itemName(), sub === 'block');
      return out(env, r, `${r.name} ${sub === 'block' ? 'blocked' : 'unblocked'}`);
    }
    case 'delete': {
      if (!flags.yes) throw new CliError(3, 'refusing to delete without --yes');
      const dest = tasks.deleteItem(ctx, itemName());
      return out(env, { archived: dest }, `archived: ${rel(ctx, dest)}`);
    }
    case 'sync': {
      if (flags['dry-run']) {
        const p = tasks.planSync(ctx);
        if ('project' in flags) requireArg(str(flags.project), '--project <p>');
        const want = str(flags.project) && projectName(str(flags.project)).toLowerCase();
        const mine = (x) => !want || (x.project || '').toLowerCase() === want;
        const { featureCards, conflicts, ...counts } = p.res;
        const plan = { dryRun: true, id: tasks.planId(ctx, p), ...counts, changes: p.changes.filter(mine), elsewhere: p.changes.filter((c) => !mine(c)).length, ambiguous: p.ambiguous.filter(mine), conflicts: conflicts.filter((c) => mine(c) || (want && c.board.toLowerCase() === `${want} plan`)), files: p.writes.map((w) => rel(ctx, w.file)) };
        return out(env, plan, syncPlanLines(plan).join('\n'));
      }
      if ('project' in flags) throw new CliError(2, '--project goes with --dry-run: a sync takes every board');
      let r;
      if ('expect' in flags) {
        // the plan that is compared is the one that is written
        const p = tasks.planSync(ctx);
        if (requireArg(str(flags.expect), '--expect <id>') !== tasks.planId(ctx, p)) throw new CliError(7, 'nothing written: the boards or the notes changed since that preview, look at it again (brain task sync --dry-run)');
        r = tasks.applySync(ctx, p);
      } else r = tasks.syncFromBoard(ctx);
      require('./lib/indexes').rebuildIndexes(ctx);
      state.markCliWrite(ctx.vault, ctx.sid);
      return out(env, r, `synced: ${r.statusChanged} status, ${r.notesCreated} notes, ${r.cardsAdded} cards, ${r.cardsRouted} routed${r.featureCards.length ? `; cards on features (turn them into tasks): ${r.featureCards.join(', ')}` : ''}${r.conflicts.map((c) => `\n${tasks.conflictLine(c)}`).join('')}`);
    }
    default:
      throw new CliError(2, `unknown ${kind} command: ${sub || '(none)'}`);
  }
}

const SAID = {
  'new-note': (c) => `new note, ${c.to}`,
  status: (c) => `${c.from || 'no status'} → ${c.to}`,
  'other-board': (c) => `to ${c.toBoard}`,
  'new-card': (c) => `its note has no card: one in ${c.to}`,
};
function syncPlanLines(p) {
  const at = (c) => `${c.board}${c.line ? `:${c.line}` : ''}`;
  return [
    p.changes.length ? `would change (nothing written; the same with --expect ${p.id}):` : p.elsewhere ? `nothing to change for this project; ${p.elsewhere} for others` : p.files.length ? `no card changes; written again in the usual form: ${p.files.join(', ')}` : 'nothing to change',
    ...p.changes.map((c) => `- ${at(c)} ${c.card}${c.project ? ` (${c.project})` : ''}: ${SAID[c.action](c)}`),
    ...p.ambiguous.map((a) => `two answers for ${a.note}, the last one counts: ${a.cards.map((c) => `${at(c)} ${c.status}`).join(', ')}`),
    ...p.conflicts.map(tasks.conflictLine),
  ];
}

function defaultName(dir) {
  const n = path.basename(dir).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z0-9]+/, '').replace(/-+$/, '');
  return n || 'brain';
}

function initPlan(env, dir) {
  const { cfg } = env;
  const r = resolveWorkspace(cfg, dir);
  const name = defaultName(dir);
  const parentDir = path.dirname(dir);
  let parentHasRepos = false;
  try {
    parentHasRepos = fs.readdirSync(parentDir, { withFileTypes: true }).some((e) => e.isDirectory() && fs.existsSync(path.join(parentDir, e.name, '.git')));
  } catch {}
  const defaultVault = path.join(cfg.root, name);
  const id = git.detectIdentity(dir, { vaultDir: defaultVault });
  return {
    cwd: dir,
    folderName: path.basename(dir),
    parentDir,
    parentHasRepos,
    mapped: r.status === 'mapped' ? r.name : null,
    workspaces: Object.keys(cfg.workspaces),
    defaultName: name,
    defaultVault,
    insideVault: path.join(dir, 'SecondBrain'),
    identity: id ? { name: id.name, email: id.email, source: id.source } : null,
    gitAvailable: git.available(),
  };
}

function bind(env, name, attached) {
  const { sid, literal } = sessionOf(env.flags);
  if (sid) state.bindSession(stateDirOf(env), sid, name, { attached, contextSent: false });
  else if (literal) state.writePending(stateDirOf(env), env.cwd, name);
  return !!(sid || literal);
}

function gitSettings(flags, dir, vaultDir) {
  const mode = str(flags['git-mode']) || 'per-workspace';
  if (!GIT_MODES.includes(mode)) throw new CliError(2, `bad --git-mode: use ${GIT_MODES.join(' | ')}`);
  const g = { mode };
  const identity = str(flags.identity) || 'detected';
  if (mode !== 'none' && identity === 'detected') {
    // remembered per workspace and passed to each commit (`git -c`): shared repos never accumulate identities
    const id = git.detectIdentity(dir, { vaultDir });
    if (id && id.source !== 'global') {
      g.identity = { name: id.name, email: id.email, ...(id.file ? { file: id.file } : {}) };
      // the vault's own repo also gets it in its config, so manual commits there match
      if (mode === 'per-workspace') g.config = id.source === 'gitconfig-file' ? { 'include.path': id.includePath } : { 'user.name': id.name, 'user.email': id.email };
    }
  }
  return g;
}

function excludeFromRepo(dir, target) {
  try {
    if (!git.available()) return;
    const top = git.toplevel(dir);
    if (top) git.excludeInParent(top, target);
  } catch {}
}

// Project mode: config, session state and vault all live in <dir>/SecondBrain; nothing is written elsewhere.
function cmdInitHere(env, dir, args) {
  const { flags } = env;
  const file = config.localConfigFile(dir);
  const cfg = fs.existsSync(file) ? config.loadConfig(file) : { ...config.defaults(), local: true };
  const name = args[0] || Object.keys(cfg.workspaces)[0] || defaultName(dir);
  config.assertWorkspaceName(name);
  const language = initLanguage({ ...env, cfg }, name);
  if (!cfg.workspaces[name]) {
    if (Object.keys(cfg.workspaces).length) throw new CliError(2, `project mode: this folder already has a brain (${Object.keys(cfg.workspaces)[0]})`);
    cfg.workspaces[name] = { git: gitSettings(flags, dir, path.join(dir, LOCAL_VAULT)) };
  }
  const ws = cfg.workspaces[name];
  if (language && (!ws.language || ws.language === 'auto')) ws.language = language;
  config.saveConfig(cfg, file);
  const here = { ...env, cfg: config.loadConfig(file), cfgFile: file };
  const v = ensure(here, name, language, true);
  bind(here, name, false);
  return out(env, { workspace: name, vault: v.vault, project: true }, `brain active (project mode): ${name} → ${v.vault}${language && !str(flags.language) ? ` (language: ${language}, the system's)` : ''}`);
}

function cmdInit(env, args) {
  const { cfg, flags } = env;
  const dir = path.resolve(env.cwd, str(flags.path) || '.');
  if (flags.plan) {
    const p = initPlan(env, dir);
    return out(env, p, JSON.stringify(p, null, 2));
  }
  if (flags.here) return cmdInitHere(env, dir, args);
  if (flags['config-here']) {
    // only on request (the sandbox cannot write the global config): the readable global settings come along
    const file = folderConfigFile(dir);
    const r = cmdInit({ ...env, cfgFile: file, asked: flags, flags: { ...flags, 'config-here': false } }, args);
    excludeFromRepo(dir, path.dirname(file));
    return r;
  }
  const r = resolveWorkspace(cfg, dir);
  // without an explicit name a new folder gets a new workspace: never merge it into a same-named one
  let name = args[0] || (r.status === 'mapped' ? r.name : defaultName(dir));
  if (!args[0] && r.status !== 'mapped') for (let n = 2; cfg.workspaces[name]; n++) name = `${defaultName(dir)}-${n}`;
  config.assertWorkspaceName(name);
  const language = initLanguage(env, name);
  let ws = cfg.workspaces[name];
  if (!ws) {
    const vaultDir = str(flags.vault) ? path.resolve(env.cwd, str(flags.vault)) : null;
    vault.assertNoOverlap(cfg, name, vaultDir || path.join(cfg.root, name));
    ws = { paths: [dir], git: gitSettings(flags, dir, vaultDir || path.join(cfg.root, name)) };
    if (vaultDir) ws.vault = vaultDir;
    cfg.workspaces[name] = ws;
  } else if (!(ws.paths || []).some((p) => isInside(dir, p)) && !isInside(dir, config.vaultPathFor(cfg, name))) {
    ws.paths = [...(ws.paths || []), dir];
  }
  if (language && (!ws.language || ws.language === 'auto')) ws.language = language;
  config.saveConfig(cfg, env.cfgFile);
  const v = ensure(env, name, language, true);
  bind(env, name, false);
  return out(env, { workspace: name, vault: v.vault }, `brain active: ${name} → ${v.vault}${languageNote(env, name, language)}`);
}

function cmdAttach(env, args) {
  const name = requireArg(args[0], 'workspace name');
  if (!env.cfg.workspaces[name]) throw new CliError(2, `unknown workspace: ${name}`);
  const v = ensure(env, name);
  if (!sessionOf(env.flags).sid && !sessionOf(env.flags).literal) throw new CliError(2, 'attach needs --session <id>');
  bind(env, name, true);
  return out(env, { workspace: name, vault: v.vault }, `brain active for this chat: ${name} → ${v.vault}`);
}

function cmdDetach(env) {
  const { sid } = sessionOf(env.flags);
  if (!sid) throw new CliError(2, 'detach needs --session <id>');
  state.detachSession(stateDirOf(env), sid);
  return out(env, { detached: true }, 'brain off for this chat');
}

function cmdWorkspace(env, sub, args) {
  const { cfg, flags } = env;
  const save = () => config.saveConfig(cfg, env.cfgFile);
  switch (sub) {
    case 'add': {
      const name = requireArg(args[0], 'workspace name');
      config.assertWorkspaceName(name);
      const ws = cfg.workspaces[name] || { paths: [] };
      for (const p of list(flags.path)) if (!ws.paths.includes(path.resolve(env.cwd, p))) ws.paths.push(path.resolve(env.cwd, p));
      if (str(flags.vault)) ws.vault = path.resolve(env.cwd, str(flags.vault));
      vault.assertNoOverlap(cfg, name, ws.vault || path.join(cfg.root, name));
      if (str(flags.language)) ws.language = str(flags.language);
      if (str(flags.board)) ws.board = str(flags.board);
      cfg.workspaces[name] = ws;
      save();
      return out(env, { workspace: name }, `workspace ${name}: ${ws.paths.length} path(s)`);
    }
    case 'list': {
      const rows = Object.keys(cfg.workspaces).map((n) => ({ name: n, vault: config.vaultPathFor(cfg, n), there: fs.existsSync(config.vaultPathFor(cfg, n)) }));
      return out(env, rows, rows.length ? rows.map((r) => `- ${r.name} → ${r.vault}${r.there ? '' : ' (not there now)'}`).join('\n') : 'no workspaces');
    }
    case 'map': {
      const p = path.resolve(env.cwd, requireArg(args[0], 'path'));
      const name = requireArg(args[1], 'workspace name');
      config.assertWorkspaceName(name);
      const ws = cfg.workspaces[name] || { paths: [] };
      if (!ws.paths.includes(p)) ws.paths.push(p);
      cfg.workspaces[name] = ws;
      save();
      return out(env, { workspace: name, path: p }, `mapped ${p} → ${name}`);
    }
    case 'ignore': {
      const p = path.resolve(env.cwd, requireArg(args[0], 'path'));
      if (!cfg.ignore.includes(p)) cfg.ignore.push(p);
      save();
      return out(env, { ignored: p }, `ignored ${p}`);
    }
    case 'notices': {
      const name = requireArg(args[0], 'workspace');
      if (!cfg.workspaces[name]) throw new CliError(2, `unknown workspace: ${name}`);
      const skip = list(flags['skip-orphans']);
      const repos = str(flags.repos);
      if (flags['skip-orphans'] === true || flags.repos === true || (repos && !['on', 'off'].includes(repos))) throw new CliError(2, 'usage: brain workspace notices <name> [--skip-orphans <folder>|none] [--repos on|off]');
      const next = noticesOf(cfg, name);
      if (skip.length) {
        const v = config.vaultPathFor(cfg, name);
        next.skipOrphans = skip.length === 1 && skip[0].toLowerCase() === 'none' ? [] : skip.map((d) => {
          const abs = path.resolve(v, d);
          const inVault = path.relative(v, abs).replace(/\\/g, '/');
          if (!inVault || inVault.startsWith('..') || path.isAbsolute(inVault) || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new CliError(2, `no folder ${d} in the vault`);
          return inVault;
        });
      }
      if (repos) next.repos = repos === 'on';
      if (skip.length || repos) {
        const own = { ...(next.skipOrphans.length ? { skipOrphans: next.skipOrphans } : {}), ...(next.repos ? {} : { repos: false }) };
        if (Object.keys(own).length) cfg.workspaces[name].notices = own;
        else delete cfg.workspaces[name].notices;
        save();
      }
      return out(env, { workspace: name, ...next }, `${name}: folders left out of the orphans: ${next.skipOrphans.join(', ') || 'none'}; line about repos without a hub and hubs without a repo: ${next.repos ? 'on' : 'off'}`);
    }
    // where the attention feed is written (a folder the user made: the plugin never creates it) and how often the
    // network part runs; with no option, what is set now
    case 'attention': {
      const name = requireArg(args[0], 'workspace');
      if (!cfg.workspaces[name]) throw new CliError(2, `unknown workspace: ${name}`);
      const ws = cfg.workspaces[name];
      const next = { ...(ws.attention || {}) };
      const dir = str(env.flags['feed-dir']);
      const ttl = str(env.flags['remote-ttl']);
      if (env.flags['no-feed']) next.outputs = [];
      if (dir) {
        const abs = path.resolve(env.cwd, dir);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new CliError(2, `no folder ${abs}: make it first`);
        next.outputs = [{ type: 'feed', dir: abs }];
      }
      if (ttl) {
        if (!/^\d+(\.\d+)?$/.test(ttl)) throw new CliError(2, '--remote-ttl takes a number of hours (0 or more)');
        next.remoteTtlHours = Number(ttl);
      }
      const changed = !!(dir || ttl || env.flags['no-feed']);
      if (changed) ws.attention = next;
      const a = config.attentionFor(cfg, name);
      if (changed) save();
      const feed = a.outputs.length ? a.outputs.map((o) => o.dir).join(', ') : 'none';
      return out(env, { workspace: name, ...a }, `${name}: feed folder ${feed}; network part every ${a.remoteTtlHours} h`);
    }
    default:
      throw new CliError(2, `unknown workspace command: ${sub || '(none)'}`);
  }
}

function cmdSecret(env, sub, args) {
  const secrets = require('./lib/secrets');
  const { ctx } = workspaceCtx(env);
  switch (sub) {
    case 'set': {
      const key = requireArg(args[0], 'KEY');
      secrets.setSecret(ctx.vault, key, requireArg(args.slice(1).join(' '), 'value'));
      return out(env, { key }, `secret set: ${key} — reference it as ${secrets.placeholder(key)}`);
    }
    case 'get': {
      const key = requireArg(args[0], 'KEY');
      const all = secrets.readSecrets(ctx.vault);
      if (!(key in all)) throw new CliError(2, `no secret ${key}`);
      return out(env, { key, value: all[key] }, all[key]);
    }
    case 'list': {
      const keys = Object.keys(secrets.readSecrets(ctx.vault));
      return out(env, keys, keys.length ? keys.join('\n') : 'no secrets');
    }
    default:
      throw new CliError(2, `unknown secret command: ${sub || '(none)'}`);
  }
}

function cmdIdea(env, sub, args) {
  const ideas = require('./lib/ideas');
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  switch (sub) {
    case 'add': {
      const r = ideas.addIdea(ctx, requireArg(args.join(' '), 'idea text'), { project: cwdProject(env, ws) });
      state.markCliWrite(ctx.vault, ctx.sid);
      return out(env, r, `idea added: ${r.id}`);
    }
    case 'list': {
      const items = ideas.listIdeas(ctx, { project: str(flags.project), open: !!flags.open, limit: Number(str(flags.limit) || 20) });
      return out(env, items, items.length ? items.map((i) => `- ${i.id} [${i.state}] ${i.text}${i.project ? ` (${i.project})` : ''}`).join('\n') : 'no ideas');
    }
    case 'promote': {
      const r = ideas.promoteIdea(ctx, requireArg(args[0], 'idea id'), requireArg(str(flags.to), '--to <name>'));
      state.markCliWrite(ctx.vault, ctx.sid);
      return out(env, r, `idea ${args[0]} → [[${flags.to}]]`);
    }
    case 'discard': {
      const r = ideas.discardIdea(ctx, requireArg(args[0], 'idea id'));
      state.markCliWrite(ctx.vault, ctx.sid);
      return out(env, r, `idea ${args[0]} discarded`);
    }
    default:
      throw new CliError(2, `unknown idea command: ${sub || '(none)'}`);
  }
}

function cmdProject(env, sub, args) {
  const boards = require('./lib/boards');
  const home = require('./lib/home');
  const { ctx } = workspaceCtx(env);
  switch (sub) {
    case 'add': {
      const r = tasks.addProjectHub(ctx, requireArg(args.join(' '), 'project'), { summary: str(env.flags.summary) });
      return out(env, r, `project hub added: ${rel(ctx, r.file)}`);
    }
    case 'list': {
      const names = new Set([...home.hubs(ctx.vault), ...tasks.listItems(ctx, {}).map((i) => i.project).filter(Boolean)]);
      for (const b of boards.listBoards(ctx)) if (b.project) names.add(b.project);
      const rows = [...names].sort().map((n) => ({ name: n, split: boards.isSplit(ctx, n), hub: home.hubs(ctx.vault).includes(n) }));
      return out(env, rows, rows.length ? rows.map((r) => `- ${r.name} — split: ${r.split ? 'yes' : 'no'}, hub: ${r.hub ? 'yes' : 'no'}`).join('\n') : 'no projects');
    }
    case 'relate': {
      const projects = require('./lib/projects');
      const flagOf = (k) => k.replace('_', '-');
      const given = Object.keys(projects.RELATIONS).filter((k) => str(env.flags[flagOf(k)]));
      if (given.length !== 1) throw new CliError(2, 'usage: brain project relate <a> --depends-on|--used-by|--source-of|--built-from|--related <b> [--remove]');
      const rel = given[0];
      const r = projects.relate(ctx.vault, requireArg(args.join(' '), 'project'), rel, str(env.flags[flagOf(rel)]), { remove: !!env.flags.remove });
      state.markCliWrite(ctx.vault, ctx.sid);
      const side = `${r.a} ${rel} ${r.b}, ${r.b} ${projects.RELATIONS[rel]} ${r.a}`;
      return out(env, r, r.changed ? `${r.removed ? 'removed' : 'related'}: ${side}` : `unchanged: ${side}`);
    }
    case 'playbook':
    case 'waive': {
      const pb = require('./lib/playbooks');
      if (args.length < 2) throw new CliError(2, sub === 'playbook' ? 'usage: brain project playbook <project> "<playbook>" [--remove]' : 'usage: brain project waive <project> <id|id@unit|"[[Playbook]]"> [--remove]');
      const opts = { remove: !!env.flags.remove };
      const r = sub === 'playbook' ? pb.link(ctx.vault, args[0], args.slice(1).join(' '), opts) : pb.setWaive(ctx.vault, args[0], args.slice(1).join(' '), opts);
      if (r.changed) state.markCliWrite(ctx.vault, ctx.sid);
      const what = sub === 'playbook' ? `[[${r.playbook}]]` : r.entry;
      return out(env, r, `${r.changed ? (opts.remove ? 'removed' : sub === 'playbook' ? 'linked' : 'waived') : 'unchanged'}: ${r.project} → ${what}`);
    }
    case 'rename': {
      const rename = require('./lib/rename');
      const p = rename.planRename(ctx, requireArg(args[0], 'project'), requireArg(args[1], 'new name'));
      const graph = graphMove(env, ctx, p);
      if (env.flags['dry-run']) return out(env, p, [`rename ${p.from} → ${p.to} (dry run):`, ...p.moves.map((m) => `- ${m.from} → ${m.to}`), ...(graph ? [`- the graph of ${p.from}: its settings and builds`] : []), 'then links, project fields, idea headings, questions, switches and rules follow'].join('\n'));
      const r = graph ? graph(() => rename.applyRename(ctx, p)) : rename.applyRename(ctx, p);
      runIndex(env, ctx);
      state.markCliWrite(ctx.vault, ctx.sid);
      return out(env, r, `renamed ${r.from} → ${r.to}: ${r.moved} files moved, links updated in ${r.linksRewritten} notes`);
    }
    case 'split':
    case 'merge': {
      const p = requireArg(args[0], 'project');
      const r = sub === 'split' ? boards.splitProject(ctx, p) : boards.mergeProject(ctx, p);
      state.markCliWrite(ctx.vault, ctx.sid);
      return out(env, r, `${sub} ${p}: ${r.cardsMoved} cards, ${r.ideasMoved} ideas moved`);
    }
    default:
      throw new CliError(2, `unknown project command: ${sub || '(none)'}`);
  }
}

// `--out --all` would take the next flag as a file name, `--facts --status` as the facts.
function noSwallowedFlag(flags) {
  for (const [k, v] of Object.entries(flags)) if ([].concat(v).some((x) => typeof x === 'string' && /^--[a-z][a-z-]*$/.test(x))) throw new CliError(2, `missing --${k} value`);
}

// The board as a page for people without the vault. The CLI makes the file; the agent publishes it with its own tool
// and tells the CLI where it went, so a later session publishes on the same page.
function cmdBoard(env, sub) {
  const pub = require('./lib/publicboard');
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  const now = env.now || new Date();
  noSwallowedFlag(flags);
  if (sub === 'setup') return boardSetup(env, ws, pub);
  if (flags.all && str(flags.project)) throw new CliError(2, 'use --project <p> or --all, not both');
  if ('project' in flags) requireArg(str(flags.project), '--project <p>');
  const project = flags.all ? null : cwdProject(env, ws) || null;
  if (!project && !flags.all && !env.cfg.local) throw new CliError(2, 'this folder is no project: say --project <p>, or --all for the cards of every project');
  const s = { ...pub.settings(env.cfg, ws), keepOut: keepWords(env, ctx) };
  if (project && sub !== 'published') knownProject(ctx, project);
  const scope = project ? `project ${project}` : 'every project';
  const flag = pub.scopeFlag(project);
  for (const k of ['target', 'url', 'out', 'title']) if (k in flags) requireArg(str(flags[k]), `--${k} value`);
  const fix = (list) => [`${pub.toFix(list.length)} before publishing (${scope}):`, ...list.map((c) => `- ${c.card} (${c.column}) — ${c.problems.map((p) => `${p.rule}: ${p.detail}`).join('; ')}`)];
  switch (sub) {
    case 'html': {
      const file = str(flags.out);
      // a trailing slash says folder, also for one that is not there yet
      if (file && /[\\/]$/.test(file)) fs.mkdirSync(path.resolve(env.cwd, file), { recursive: true });
      const r = pub.writePage(ctx, { project, settings: s, title: str(flags.title), file: file && path.resolve(env.cwd, file), now });
      const counts = Object.entries(r.counts).map(([k, n]) => `${k} ${n}`).join(', ');
      const lines = [
        `page written (${scope}): ${r.file}`,
        `${counts || 'no columns'}${r.hidden ? `; ${plural(r.hidden, 'card')} left out` : ''}`,
        ...(r.published.length
          ? r.published.map((p) => `publish it on ${p.target} ${p.slug}${p.version ? `, base version ${p.version}` : ''}${p.url ? ` (${p.url})` : ''}; then brain board published ${flag}${p.target === 'artifact' ? '' : ` --target ${p.target}`} --slug ${p.slug}${p.version ? ' --version <new version>' : ''}`)
          : [`not published yet: after publishing, brain board published ${flag} --slug <slug> --version <version>`]),
        ...(r.lint.length ? fix(r.lint) : []),
      ];
      return out(env, r, lines.join('\n'));
    }
    case 'lint': {
      const found = pub.lint(pub.collect(ctx, { project, settings: s }).lanes, s);
      return out(env, found, found.length ? fix(found).join('\n') : `nothing to fix (${scope})`);
    }
    case 'diff': {
      const d = pub.diff(ctx, { project, settings: s, target: str(flags.target) });
      const none = !d.added.length && !d.moved.length && !d.changed.length && !d.removed && !d.columns.added.length && !d.columns.removed;
      const head = d.published ? `against ${d.target}, published ${hhmmOf(d.published.at, now)} (${scope}, nothing written)` : `never published on ${d.target}${none ? '' : ': every card is new'} (${scope}, nothing written)`;
      return out(env, d, [
        head,
        ...(none ? [!d.published ? 'no cards to show' : d.same ? 'nothing changed' : 'only the order of the cards or of the columns changed'] : []),
        ...d.added.map((c) => `+ ${c.card} (${c.column})`),
        ...d.moved.map((c) => `> ${c.card}: ${c.from} → ${c.to}${c.changed ? ', text changed' : ''}`),
        ...d.changed.map((c) => `~ ${c.card} (${c.column})`),
        ...d.columns.added.map((c) => `+ column ${c}`),
        ...(d.columns.removed ? [`columns no longer there: ${d.columns.removed}`] : []),
        ...(d.removed ? [`no longer there: ${d.removed}`] : []),
        ...(d.certain ? [] : ['published before moves were kept: a card that moved or changed counts as one new and one gone']),
        ...(d.lint.length ? fix(d.lint) : []),
      ].join('\n'));
    }
    case 'published': {
      if (flags.forget) {
        const had = pub.forget(ctx.vault, project, str(flags.target));
        return out(env, { forgotten: had }, had.length ? `forgotten: the next publish makes a new page (${scope})` : `nothing published (${scope})`);
      }
      const slug = requireArg(str(flags.slug), '--slug <slug>');
      const target = str(flags.target) || 'artifact';
      const version = target === 'artifact' ? requireArg(str(flags.version), '--version <version>') : str(flags.version);
      const r = pub.markPublished(ctx.vault, project, { target, slug, version, url: str(flags.url), now });
      return out(env, r, `published on ${r.target}: ${r.slug}${r.version ? ` version ${r.version}` : ''} (${scope})`);
    }
    default:
      throw new CliError(2, `unknown board command: ${sub || '(none)'}`);
  }
}

// A mistyped project would make an empty page.
function knownProject(ctx, project) {
  const want = projectName(project).toLowerCase();
  const names = [...require('./lib/home').hubs(ctx.vault), ...tasks.listItems(ctx, {}).map((i) => i.project), ...require('./lib/boards').listBoards(ctx).map((b) => b.project)];
  if (!names.some((n) => n && n.toLowerCase() === want)) throw new CliError(2, `no hub, card or board for project ${project}: brain project list; --all takes every project`);
}

function boardSetup(env, ws, pub) {
  const { cfg, flags } = env;
  const w = cfg.workspaces[ws];
  if (flags.off) {
    // the lists of what must not go out stay: a page made by hand later still leaves it out
    w.publicBoard = { ...(w.publicBoard || {}), off: true };
    config.saveConfig(cfg, env.cfgFile);
    return out(env, { on: false }, 'public board off: new cards are plain again, no reminders; what never goes out is kept');
  }
  const { off, ...next } = w.publicBoard || {};
  for (const [flag, key] of [['title', 'title'], ['lang', 'lang'], ['accent', 'accent']]) if (flag in flags) next[key] = requireArg(str(flags[flag]), `--${flag} value`);
  for (const [flag, key] of [['done-max', 'doneMax'], ['stale-days', 'staleDays']]) if (flag in flags) next[key] = Number(requireArg(str(flags[flag]), `--${flag} value`));
  for (const [flag, key] of [['skip-column', 'skipColumns'], ['skip-tag', 'skipTags'], ['lint-word', 'lintWords']]) {
    if (!(flag in flags)) continue;
    const given = list(flags[flag]).map((x) => (key === 'skipTags' ? x.replace(/^#/, '') : x).trim()).filter(Boolean);
    if (!given.length) throw new CliError(2, `missing --${flag} value (none empties the list)`);
    // `none` drops what is there by default (the Discarded column)
    const named = given.filter((x) => x.toLowerCase() !== 'none');
    const base = key === 'skipColumns' && named.length === given.length ? pub.DEFAULTS.skipColumns.filter((c) => c === 'Discarded' && !named.some((x) => x.toLowerCase() === 'discarded')) : [];
    next[key] = [...base, ...named];
  }
  // checked before it is saved
  const s = pub.settings({ workspaces: { [ws]: { publicBoard: next } } }, ws);
  w.publicBoard = next;
  config.saveConfig(cfg, env.cfgFile);
  return out(env, s, [`public board on: new and moved cards carry a title for others and a date`, `never published: columns ${s.skipColumns.join(', ') || 'none'}; tags ${s.skipTags.map((t) => `#${t}`).join(', ') || 'none'}`, `lint words: ${s.lintWords.join(', ') || 'none'}`].join('\n'));
}

// The repos under the workspace's folders become project hubs; re-runnable, never touches a hub's prose.
function cmdBootstrap(env) {
  if (env.cfg.local) throw new CliError(2, 'project mode: this folder is one project; bootstrap maps the repos of a workspace');
  const repos = require('./lib/repos');
  const { name, ctx } = workspaceCtx(env);
  const dryRun = !!env.flags['dry-run'];
  const p = repos.plan(env.cfg, name, ctx);
  const done = dryRun ? { created: [], refreshed: [] } : repos.apply(ctx, p);
  if (!dryRun) {
    runIndex(env, ctx);
    state.markCliWrite(ctx.vault, ctx.sid);
  }
  const created = new Set(done.created || []);
  const playbookSuggestions = dryRun ? [] : playbookReport(env, ctx).filter((x) => created.has(x.project) && x.suggestions.length).map((x) => ({ project: x.project, playbooks: x.suggestions }));
  const value = { dryRun, ...done, repos: p.repos.map(({ dir, base, ...r }) => r), renames: p.renames, orphans: p.orphans, candidates: p.candidates, broken: p.broken, decisions: p.decisions, playbookSuggestions };
  return out(env, value, repos.describe(p, { dryRun }));
}

// Obsidian community plugins for the vault: the ones its notes need by default, or the ids given.
async function cmdPlugins(env, args) {
  const plugins = require('./lib/plugins');
  const { ctx } = workspaceCtx(env);
  const ids = args.length ? args : plugins.DEFAULTS;
  const say = (label, ids) => ids.length && `${label}: ${ids.join(', ')}`;
  if (env.flags['dry-run']) {
    const p = plugins.plan(ctx.vault, ids);
    const lines = [say('would install', p.download), say('would enable', p.enable), say('already there', p.present), say('invalid ids', p.invalid)].filter(Boolean);
    return out(env, { dryRun: true, ...p }, lines.join('\n') || 'nothing to do');
  }
  const r = await plugins.install(ctx.vault, ids, { fetch: env.fetch, lock: (fn) => require('./lib/lock').withLock(ctx.vault, fn) });
  const changed = r.installed.length || r.enabled.length;
  if (changed) state.markCliWrite(ctx.vault, ctx.sid);
  const lines = [say('installed', r.installed), say('enabled', r.enabled), say('already there', r.present)].filter(Boolean);
  if (changed) lines.push('Obsidian asks whether to trust the vault\'s plugins the first time it opens it: choose "Trust author and enable plugins".');
  if (r.failed.length) throw new CliError(9, [...lines, `failed: ${r.failed.map((f) => `${f.id} (${f.reason})`).join(', ')}`].join('\n'));
  return out(env, r, lines.join('\n') || 'nothing to do');
}

// Broken links, orphans, stale in-progress items, missing frontmatter, duplicate names, empty folders.
// Hubs the repo has outgrown, for every project of the workspace or only `project`.
function staleHubs(env, ctx, project) {
  if (env.cfg.local || !ctx.ws) return [];
  const stale = require('./lib/stale');
  const all = require('./lib/repos').discover(env.cfg, ctx.ws, ctx.vault).filter((r) => !r.reason && (!project || r.project === project));
  return all.map((r) => stale.check(ctx.vault, r)).filter(Boolean);
}

// Playbook results for the projects with a hub and a repo folder (or only `project`), and suggestions for the rest.
function playbookReport(env, ctx, project) {
  if (env.cfg.local || !ctx.ws) return [];
  const pb = require('./lib/playbooks');
  const pbs = pb.loadPlaybooks(ctx.vault);
  if (!pbs.size) return [];
  // the project we are in is checked in the checkout we are in, which may be a git worktree
  const raw = projectFor(env.cfg, ctx.ws, env.cwd);
  const here = raw && { project: projectName(raw), ...projectDirs(env.cfg, ctx.ws, env.cwd, raw) };
  const all = require('./lib/repos').discover(env.cfg, ctx.ws, ctx.vault).filter((r) => !r.reason && (!project || r.project === project));
  return all
    .map((r) => (here && r.project === here.project ? { ...r, dir: here.dir } : r))
    .map((r) => {
      const hub = pb.hubData(ctx.vault, r.project);
      if (!hub) return null;
      return { project: r.project, results: pb.run(ctx.vault, hub, r.dir, pbs), suggestions: pb.suggest(ctx.vault, hub, r.dir, pbs) };
    })
    .filter((x) => x && (x.results.length || x.suggestions.length));
}

// Playbook checks of one project (an argument, --project, or the folder we are in) or of every project.
function cmdCheck(env, args) {
  if (env.cfg.local) throw new CliError(2, 'project mode: playbook checks need a workspace (the vault outside the project)');
  const { name: ws, ctx } = workspaceCtx(env);
  const want = args.join(' ') || cwdProject(env, ws);
  const pb = require('./lib/playbooks');
  let projects = playbookReport(env, ctx, want ? projectName(want) : undefined);
  if (want && !projects.length) {
    // a project folder that is not a repo directly under the workspace folders: check it when we are in it
    const raw = projectFor(env.cfg, ws, env.cwd);
    const r = resolveWorkspace(env.cfg, env.cwd);
    const hub = pb.hubData(ctx.vault, projectName(want));
    if (hub && raw && projectName(raw) === projectName(want) && r.mappedDir) {
      const { dir } = projectDirs(env.cfg, ws, env.cwd, raw);
      projects = [{ project: projectName(want), results: pb.run(ctx.vault, hub, dir), suggestions: pb.suggest(ctx.vault, hub, dir) }].filter((x) => x.results.length || x.suggestions.length);
    }
  }
  const lines = [];
  for (const p of projects) {
    lines.push(`${p.project}:`);
    for (const r of p.results) {
      if (r.missing) {
        lines.push(`- [[${r.playbook}]]: not found in ${pb.NOTES}/`);
        continue;
      }
      const said = new Set([...r.failed, ...r.unchecked].map((x) => x.id));
      lines.push(`- [[${r.playbook}]]: ${r.total - said.size - r.waived.length} ok, ${r.failed.length} failing, ${r.waived.length} waived${r.unchecked.length ? `, ${r.unchecked.length} not checked` : ''}`);
      for (const x of r.failed) lines.push(`  ✗ ${x.id} — ${x.units.map((u) => (u === '.' ? 'repo' : u)).join(', ')}`);
      for (const x of r.unchecked) lines.push(`  ? ${x.id} — ${x.units.map((u) => (u === '.' ? 'repo' : u)).join(', ')}: a file over 1 MB is read only at its start, look for the text yourself`);
      for (const w of r.waived) lines.push(`  · ${w} — waived`);
      for (const b of r.broken) lines.push(`  ! broken line${b.id ? ` ${b.id}` : ''}: ${b.reason}`);
    }
    if (p.suggestions.length) lines.push(`- suggested: ${p.suggestions.map((n) => `[[${n}]]`).join(', ')} (ask the user, then brain project playbook ${p.project} "<playbook>")`);
  }
  const reg = require('./lib/registers');
  const placeholders = reg.list(ctx, 'switches', { project: want ? projectName(want) : undefined, placeholders: true });
  if (placeholders.length) lines.push(`placeholders still open: ${placeholders.length} — ${placeholders.map((e) => e.text).join('; ')} (before a release: brain switch done <n>, once the real value is in)`);
  // rules tied to a connection of the graph, as it was read last. What could not be looked at is said: no failure is not
  // the same as all well.
  const broken = [];
  const unchecked = projects.flatMap((p) => p.results.flatMap((r) => r.unchecked.map((x) => ({ project: p.project, playbook: r.playbook, check: x.id, units: x.units, why: 'read-in-part' }))));
  const tied = reg.list(ctx, 'rules', { project: want ? projectName(want) : undefined }).filter((r) => r.link);
  const graphs = Object.keys(env.cfg.workspaces[ws].graphs || {}).filter((k) => !want || k.toLowerCase() === projectName(want).toLowerCase());
  for (const low of new Set([...graphs, ...tied.map((r) => r.project || '')].map((p) => p.toLowerCase()))) {
    const own = tied.filter((r) => (r.project || '').toLowerCase() === low);
    const p = graphs.find((k) => k.toLowerCase() === low) || own[0].project || '';
    try {
      const graph = require('./lib/graph');
      const { build, graph: g } = graph.latest(ctx.vault, p);
      for (const r of graph.brokenRules(ctx, p, g)) {
        broken.push({ project: p, ...r });
        lines.push(`✗ rule: ${r.text} — no connection ${r.link} (${p}, read ${build.at.slice(0, 10)})`);
      }
    } catch (e) {
      if (!['graph-lost', 'no-graph'].includes(e.message)) throw e;
      unchecked.push(...own.map((r) => ({ project: p, rule: r.text, link: r.link, why: e.message })));
      if (e.message === 'graph-lost') lines.push(`graph of ${p}: the last build cannot be read — brain graph build --project ${p}`);
      if (own.length) lines.push(`not checked: ${own.length} ${own.length === 1 ? 'rule' : 'rules'} of ${p || 'no project'}${e.message === 'no-graph' ? `, no graph was built — brain graph build --project ${p || '<p>'}` : ''}`);
    }
  }
  // what would get out with the next push of the repo this command runs in
  const words = keepWords(env, ctx);
  let out0 = null;
  try {
    if (words.length && git.available() && git.toplevel(env.cwd) && !isInside(env.cwd, ctx.vault)) out0 = require('./lib/keepout').inRepo(env.cwd, words, { quick: true });
    if (out0 && out0.skipped) {
      unchecked.push({ rule: 'keep-out', why: `not looked into: ${out0.skipped.join(', ')}` });
      lines.push(notRead(out0.skipped));
    }
  } catch (e) {
    unchecked.push({ rule: 'keep-out', why: e.message });
    lines.push(`keep-out: not checked (${e.message.split('\n')[0]})`);
  }
  if (out0 && out0.hits.length) lines.push(`✗ keep-out: ${plural(out0.hits.length, 'place')} in what is not pushed yet (brain keep-out check)`);
  const value = { complete: !unchecked.length, unchecked, ...(out0 ? { keepOut: out0.hits.length } : {}), placeholders, broken, projects, failed: broken.length + projects.reduce((n, p) => n + p.results.reduce((m, r) => m + r.failed.length + (r.missing ? 1 : 0), 0), 0) };
  return out(env, value, lines.join('\n') || (want ? `no playbooks linked or suggested for ${projectName(want)}` : 'no project links a playbook — a playbook is a note in 10_Notes/ (type: playbook) with check lines that are read on the files of a project (TOOLS.md of the vault has their form); to start: write one, then brain project playbook <project> "<playbook>"'));
}

// Words that must not get out. The list is the machine's; `check` looks at a repo and exits 5 when something is there.
function cmdKeepOut(env, sub, args) {
  const keep = require('./lib/keepout');
  const { ctx } = workspaceCtx(env);
  const { flags } = env;
  const workspaces = !!flags.workspaces;
  const show = (m) => [...m.words.map((w) => `- ${w}`), ...(m.workspaces ? ['- the names of the other workspaces'] : [])].join('\n') || 'no words kept out (brain keep-out add "<words>")';
  switch (sub) {
    case 'add':
    case 'remove': {
      if (!args.length && !workspaces) throw new CliError(2, `missing words: brain keep-out ${sub} "<words>"`);
      const m = keep[sub](env.globalFile, ctx.vault, args, { workspaces });
      return out(env, m, `kept out:\n${show(m)}`);
    }
    case 'list': {
      const m = keep.own(env.globalFile, ctx.vault);
      const lost = keep.lost(env.globalFile, ctx.vault);
      return out(env, { ...m, ...(lost.length ? { lost } : {}) }, [show(m), ...lost.map((v) => `a list is kept for a vault that is not there any more: ${v} (if it is this one, add its words again)`)].join('\n'));
    }
    default: {
      if (!git.available()) throw new CliError(2, 'git unavailable');
      if ('since' in flags) requireArg(str(flags.since), '--since <ref>');
      const words = keepWords(env, ctx);
      const r = keep.inRepo(path.resolve(env.cwd, args[0] || '.'), [...words, keep.homeMatcher(env.home || require('node:os').homedir())].filter(Boolean), { since: str(flags.since), everything: !!flags.all });
      const looked = `${plural(r.commits, 'commit')}${flags.all ? ' (all)' : str(flags.since) ? ` after ${str(flags.since)}` : ` not pushed yet${r.remote ? ` to ${r.remote}` : ''}`} and what is not committed`;
      const max = 40;
      out(env, r, [
        r.hits.length ? `${r.repo}: found ${plural(r.hits.length, 'place')} in ${looked}:` : `${r.repo}: nothing in ${looked}`,
        ...r.hits.slice(0, max).map((h) => `- "${h.word}" — ${h.where}${keep.placeOf(h) === h.where ? '' : ` ${keep.placeOf(h)}`}: ${h.text}`),
        ...(r.hits.length > max ? [`+${r.hits.length - max} more (--json)`] : []),
        ...(r.tagsUnsure ? ['the remote did not say which tags it has: some of these may be there already'] : []),
        ...(r.skipped ? [notRead(r.skipped)] : []),
        ...(r.otherBranches ? [`not looked at: ${plural(r.otherBranches, 'commit')} of other local branches or tags (--all takes them, with the whole history)`] : []),
        ...(words.length ? [] : ['no words in the list: only the home folder of this machine was looked for (brain keep-out add "<words>")']),
      ].join('\n'));
      return r.hits.length ? 5 : 0;
    }
  }
}

function cmdLive(env, sub, args) {
  const live = require('./lib/live');
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  noSwallowedFlag(flags);
  if (sub === 'off') {
    const gone = live.off(ctx, requireArg(args.join(' '), 'component'), { on: str(flags.on), note: str(flags.note), project: str(flags.project) || cwdProject(env, ws) });
    return out(env, gone, `not live any more: ${[...new Set(gone.map((e) => `${e.component}${e.on ? ` on ${e.on}` : ''}${e.project ? ` (${e.project})` : ''}`))].join(', ')} (its lines stay in the note)`);
  }
  if (sub === 'add') {
    for (const f of ['commit', 'cards', 'on', 'note']) if (f in flags) requireArg(str(flags[f]), `--${f} value`);
    const r = live.add(ctx, requireArg(args.join(' '), '<component>@<version>'), { commits: list(flags.commit), cards: list(flags.cards), on: str(flags.on), note: str(flags.note), project: cwdProject(env, ws) });
    return out(env, r, `live: ${r.line.replace(/^- /, '')} → ${rel(ctx, r.file)}`);
  }
  const all = (sub === 'list' ? live.list : live.now)(ctx, { project: str(flags.project), all: sub === 'list' });
  return out(env, all, all.map(live.text).join('\n') || 'nothing recorded as live: brain live add <component>@<version> --commit <sha>');
}

function cmdNumber(env, sub, args) {
  const numbers = require('./lib/numbers');
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  noSwallowedFlag(flags);
  const series = () => requireArg(args[0], 'series');
  switch (sub) {
    case 'next': {
      const s = numbers.known(ctx, args.join(' ') || series());
      const last = s.entries.find((e) => e.to === s.next - 1);
      return out(env, { series: s.series, next: s.next, gaps: s.gaps }, [`${s.series}: ${s.next} (last taken ${numbers.rangeOf(last.from, last.to)}, for ${last.for || '?'})`, numbers.gapsLine(s)].filter(Boolean).join('\n'));
    }
    case 'take': {
      const use = requireArg(str(flags.for), '--for "<card or what>"');
      if (args.length > 2) throw new CliError(2, `too many words: brain number take "${args.slice(0, -1).join(' ')}" ${args[args.length - 1]} --for …`);
      const count = 'count' in flags ? Number(str(flags.count)) : 1;
      if (!(Number.isSafeInteger(count) && count > 0)) throw new CliError(2, 'bad --count: a number from 1');
      if ('count' in flags && args[1] !== undefined) throw new CliError(2, 'a range or --count, not both');
      const r = numbers.take(ctx, series(), { range: args[1], count, use, project: cwdProject(env, ws) });
      return out(env, r, `taken: ${r.series} ${numbers.rangeOf(r.from, r.to)}${r.created ? ' (a new series)' : ''}`);
    }
    case 'free': {
      const r = numbers.free(ctx, series(), requireArg(args[1], '<n>|<from>-<to>'), str(flags.note));
      const other = r.session && !(ctx.sid && require('./lib/daily').shortId(ctx.sid) === r.session);
      return out(env, r, `free again: ${r.series} ${numbers.rangeOf(r.from, r.to)}${other ? ` (session ${r.session} had taken it)` : ''}`);
    }
    default: {
      if (args.length) {
        const s = numbers.known(ctx, args.join(' '));
        return out(env, s.entries, [`${s.series}: next ${s.next}`, ...s.entries.map(numbers.text), numbers.gapsLine(s)].filter(Boolean).join('\n'));
      }
      const all = [...new Set(numbers.entries(ctx).map((e) => e.series.toLowerCase()))].map((n) => numbers.look(ctx, n));
      return out(env, all.map(({ known, ...s }) => s), all.map((s) => `${s.series}: next ${s.next}, ${plural(s.entries.length, 'entry', 'entries')}`).join('\n') || 'no series yet: brain number take <series> <from>-<to> --for "already in use"');
    }
  }
}

function cmdWrap(env, args) {
  const { name, ctx } = workspaceCtx(env);
  const wrap = require('./lib/wrap');
  const w = wrap.build(ctx, requireArg(args.join(' '), 'card'), { project: str(env.flags.project), now: env.now || new Date(), git: !!vault.repoFor(env.cfg, name, ctx.vault) });
  return out(env, w, wrap.render(w));
}

// Who works on what: the sessions seen in the last day, with the cards they took or wrote.
function cmdSessions(env) {
  const { ctx } = workspaceCtx(env);
  const now = env.now || new Date();
  const all = require('./lib/taken').sessions(ctx, { now, all: !!env.flags.all });
  const me = (s) => ctx.sid && state.safeSid(ctx.sid) === s.key;
  const r = env.flags.all ? all : all.filter((s) => s.worked || me(s));
  const idle = all.length - r.length;
  const card = (c) => `  - ${c.name}${c.project ? ` (${c.project})` : ''} — ${c.taken ? `taken since ${hhmmOf(c.taken, now)}` : `last written ${hhmmOf(c.written, now)}`}`;
  const lines = r.flatMap((s) => [`session ${s.session}${me(s) ? ' (this one)' : ''} — last sign of life ${hhmmOf(s.seen, now)}`, ...s.cards.map(card)]);
  if (idle) lines.push(`${plural(idle, 'session')} that wrote nothing (--all)`);
  return out(env, r, lines.join('\n') || 'no sessions in the last day');
}

// The text of a note: --text or --text-file.
function textFlags(env) {
  const file = str(env.flags['text-file']);
  return file ? readTextFile(path.resolve(env.cwd, file)) : str(env.flags.text) || '';
}

function cmdReport(env, sub, args) {
  const papers = require('./lib/papers');
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  noSwallowedFlag(flags);
  switch (sub) {
    case 'add': {
      const targets = config.distilTargetsFor(env.cfg, ws).map((t) => t.name);
      const r = papers.add(ctx, 'report', { title: requireArg(args.join(' '), 'title'), text: textFlags(env), lines: list(flags.distil), project: cwdProject(env, ws), template: str(flags.template), targets, cwd: env.cwd });
      const lost = (r.unknown || []).map((d) => `no destination "${d}": the line is kept as it is; known: ${targets.join(', ') || 'none of yours yet'}, or a note or a file that is there (a new one: brain distil --target <name> --path <where> --when "<which lessons>")`);
      return out(env, r, [`report added: ${r.name} → ${rel(ctx, r.file)}`, ...lost].join('\n'));
    }
    case 'list': {
      const all = papers.list(ctx, 'report', { project: str(flags.project), pending: !!flags.undistilled });
      return out(env, all, all.map((r) => `- ${r.name}${r.project ? ` (${r.project})` : ''} — ${r.date}${r.session ? `, session ${r.session}` : ''}, ${r.distilled ? `distilled ${r.distilled}` : `${r.open.length} to distil`}`).join('\n') || (flags.undistilled ? 'no reports to distil' : 'no reports'));
    }
    default: {
      const r = papers.mark(ctx, requireArg(args[0], 'report name'), args.slice(1).join(' ') || undefined);
      return out(env, r, r.left ? `ticked: ${r.ticked.join('; ')} — ${r.left} left` : `distilled: ${r.name}`);
    }
  }
}

function cmdHandoff(env, sub, args) {
  const papers = require('./lib/papers');
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  noSwallowedFlag(flags);
  switch (sub) {
    case 'add': {
      const text = textFlags(env);
      if (!text && !str(flags.template)) throw new CliError(2, 'missing --text (or --text-file): where the work stands and what is left');
      const r = papers.add(ctx, 'handoff', { title: requireArg(args.join(' '), 'title'), text, to: str(flags.to), project: cwdProject(env, ws), template: str(flags.template) });
      return out(env, r, `hand-off added: ${r.name} → ${rel(ctx, r.file)} (the other sessions see it when they start)`);
    }
    case 'list': {
      const all = papers.list(ctx, 'handoff', { project: str(flags.project), pending: !flags.all });
      return out(env, all, all.map((h) => `- ${h.name}${h.project ? ` (${h.project})` : ''} — ${h.date}${h.session ? `, session ${h.session}` : ''}${h.to ? `, for ${h.to}` : ''}${h.status === 'done' ? ', done' : h.status === 'accepted' ? `, accepted by session ${h.acceptedBy}${h.task ? ` with ${h.task}` : ''}` : ''}`).join('\n') || (flags.all ? 'no hand-offs' : 'no hand-offs waiting'));
    }
    case 'accept': {
      if (!ctx.sid) throw new CliError(2, 'hand-off accept needs --session <id>');
      const card = 'task' in flags ? requireArg(str(flags.task), '--task "<card>"') : undefined;
      const r = papers.accept(ctx, requireArg(args.join(' '), 'hand-off name'), { card, force: !!flags.force });
      return out(env, r, `accepted: ${r.name}${r.card ? `, with the card ${r.card}` : ''}${r.from ? ` (it was session ${r.from}'s)` : ''}${r.dropped ? ` (nobody holds ${r.dropped} now; it stays in progress)` : ''}`);
    }
    case 'release': {
      const r = papers.release(ctx, requireArg(args.join(' '), 'hand-off name'), { force: !!flags.force });
      return out(env, r, `given back: ${r.name}${r.card ? ` (nobody holds ${r.card} now; it stays in progress)` : ''}`);
    }
    default: {
      const r = papers.answer(ctx, requireArg(args.join(' '), 'hand-off name'), requireArg(str(flags.answer), '--answer "<what was done>"'), { force: !!flags.force });
      return out(env, r, `answered: ${r.name}`);
    }
  }
}

function ruleLink(ctx, project, text) {
  if (!project) throw new CliError(2, '--link needs a project (--project <p>)');
  const graph = require('./lib/graph');
  return graph.parseLink(graph.latest(ctx.vault, projectName(project)).graph, text);
}

// Switches (ready but off, or a placeholder) and rules (what must stay true): lines of two notes in 10_Notes.
function cmdRegister(env, kind, sub, args) {
  const reg = require('./lib/registers');
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  noSwallowedFlag(flags);
  const words = args.join(' ');
  const one = kind === 'switches' ? 'switch' : 'rule';
  switch (sub) {
    case 'add': {
      const project = cwdProject(env, ws);
      if ('file' in flags) {
        const all = fileLines(env, args).map((l) => ({ ...(str(flags.decides) ? { decides: str(flags.decides) } : {}), ...(flags.placeholder ? { kind: 'placeholder' } : {}), ...require('./lib/bulk').fields(l, ['decides', 'kind', 'project']) }));
        const odd = all.find((e) => e.kind && e.kind !== 'placeholder');
        if (odd) throw new CliError(2, `bad kind "${odd.kind}": placeholder, or none`);
        return addLines(env, ctx, one, all, ({ text, ...f }) => reg.add(ctx, kind, text, { project, ...f }), 'entry-open');
      }
      const fields = kind === 'switches' ? { decides: str(flags.decides), kind: flags.placeholder ? 'placeholder' : undefined, project } : { check: str(flags.check), link: str(flags.link) && ruleLink(ctx, project, str(flags.link)), project };
      if (flags['dry-run']) return addLines(env, ctx, one, [{ text: requireArg(words, one), ...fields }]);
      const r = reg.add(ctx, kind, requireArg(words, one), fields);
      return out(env, r, `${one} #${r.n} added → ${rel(ctx, r.file)}`);
    }
    case 'list': {
      const all = reg.list(ctx, kind, { project: str(flags.project), all: !!flags.all, placeholders: !!flags.placeholders, days: flags.due ? reg.DAYS.rules : undefined });
      const lines = all.map((e) => reg.text(kind, e));
      if (flags.due && all.length) lines.push('check each yourself (read a command before running it), then: brain rule verify <n> --proof "<what shows it>", or brain rule done <n> --note "<why>"');
      return out(env, all, lines.join('\n') || (flags.due ? 'no rules to check again' : kind === 'rules' ? 'no rules' : 'nothing ready but off'));
    }
    case 'verify': {
      const r = reg.verify(ctx, requireArg(words, 'rule number or text'), requireArg(str(flags.proof), '--proof "<what shows it>"'));
      return out(env, r, `checked: ${r.line}`);
    }
    default: {
      const r = reg.close(ctx, kind, requireArg(words, `${one} number or text`), str(flags.note));
      return out(env, r, `closed: ${r.line}`);
    }
  }
}

// `workspaces.<name>.graphs.<project>`: { reader, dir, start, all, end }
const graphSettings = (env, ws, project) => ((env.cfg.workspaces[ws] || {}).graphs || {})[project] || null;

// The readers set up on this machine for configurations kept in a folder: such a file may come with a download, and
// what it names is never run for that alone.
const readersFile = (env) => path.join(path.dirname(env.globalFile), 'graph-readers.json');
const readerKey = (env, project, s) => require('node:crypto').createHash('sha256').update(JSON.stringify([path.resolve(env.cfgFile), project, s.reader, path.resolve(env.cwd, s.dir)])).digest('hex');
const inFolder = (env) => path.resolve(env.cfgFile) !== path.resolve(env.globalFile);

function knownReaders(env) {
  try {
    const d = JSON.parse(fs.readFileSync(readersFile(env), 'utf8'));
    return Array.isArray(d) ? d : [];
  } catch {
    return [];
  }
}

const saveReaders = (env, keys) => {
  fs.mkdirSync(path.dirname(readersFile(env)), { recursive: true });
  writeWhole(readersFile(env), JSON.stringify([...new Set([...knownReaders(env), ...keys])], null, 2) + '\n');
};

// The graph of a project that gets another name: null without one, else a function that moves its settings and builds
// around the rename itself. They go first, so a configuration that cannot be written (a sandbox) stops everything before a
// note has moved, and come back when the notes did not move.
function graphMove(env, ctx, { from, to }) {
  const { cfg } = env;
  const { buildsDir, dirOf } = require('./lib/graph');
  const own = cfg.workspaces[ctx.ws] || {};
  const keyOf = (p) => Object.keys(own.graphs || {}).find((k) => k.toLowerCase() === p.toLowerCase());
  const [key, dir] = [keyOf(from), buildsDir(ctx.vault, from)];
  if (!key && !dir) return null;
  if (keyOf(to) || buildsDir(ctx.vault, to)) throw new CliError(6, `nothing renamed: ${to} already has a graph of its own (settings, or builds in ${rel(ctx, dirOf(ctx.vault, to))}) — brain graph setup --project "${to}" --remove takes its settings away, the builds are a folder to move aside`);
  const old = own.graphs;
  const settings = key && old[key];
  const known = key && inFolder(env) && knownReaders(env).includes(readerKey(env, key, settings));
  return (fn) => {
    if (key) {
      own.graphs = Object.fromEntries(Object.entries(old).map(([k, v]) => [k === key ? to : k, v]));
      config.saveConfig(cfg, env.cfgFile);
    }
    let moved = false;
    try {
      if (dir) fs.renameSync(dir, dirOf(ctx.vault, to));
      moved = !!dir;
      const r = fn();
      // the same command in the same folder: who agreed to it once is not asked again for the name
      if (known) saveReaders(env, [readerKey(env, to, settings)]);
      return r;
    } catch (e) {
      if (!require('./lib/projects').projectNames(ctx.vault).includes(from)) throw e;
      if (moved && !fs.existsSync(dir)) fs.renameSync(dirOf(ctx.vault, to), dir);
      if (key) {
        own.graphs = old;
        config.saveConfig(cfg, env.cfgFile);
      }
      throw e;
    }
  };
}

function graphSetup(env, ws, project) {
  const { flags, cfg } = env;
  const graphs = cfg.workspaces[ws].graphs || {};
  const old = graphs[project];
  const say = (s) => `graph of ${project}\nreader: ${s.reader}\nfolder: ${s.dir}\nstart: ${s.start.join(', ') || 'none'}\nneeds everything: ${s.all.join(', ') || 'none'}\nend: ${s.end.join(', ') || 'none'}`;
  const given = ['reader', 'dir', 'start', 'all-of', 'end'].some((k) => k in flags);
  if (!flags.remove && !given) return old ? out(env, old, say(old)) : noReader(project);
  if (flags.remove) delete graphs[project];
  else {
    const pick = (k, was) => (k in flags ? list(flags[k]).filter((x) => x !== 'none') : was || []);
    const dir = str(flags.dir) ? path.resolve(env.cwd, str(flags.dir)) : (old && old.dir) || require('./lib/lessons').repoOf(env.cwd) || env.cwd;
    const reader = str(flags.reader) || (old && old.reader);
    if (!reader) noReader(project);
    graphs[project] = { reader, dir, start: pick('start', old && old.start), all: pick('all-of', old && old.all), end: pick('end', old && old.end) };
    // only a reader given here, by name: other options do not say yes to one that was already in the file
    if (inFolder(env) && str(flags.reader)) saveReaders(env, [readerKey(env, project, graphs[project])]);
  }
  cfg.workspaces[ws].graphs = graphs;
  config.saveConfig(cfg, env.cfgFile);
  return out(env, graphs[project] || {}, flags.remove ? `graph of ${project}: settings removed` : `${say(graphs[project])}\nnow: brain graph build`);
}

function noReader(project) {
  throw new CliError(2, `no graph reader for ${project}: brain graph setup --reader "<command that prints the graph as JSON>" --start <id or kind>`);
}

// The dependency graph of a project: what gives what, what asks for it.
function cmdGraph(env, sub, args) {
  const graph = require('./lib/graph');
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  noSwallowedFlag(flags);
  const raw = cwdProject(env, ws);
  if (!raw) throw new CliError(2, 'which project? --project <p>');
  const project = projectName(raw);
  if (sub === 'setup') return graphSetup(env, ws, project);
  const settings = graphSettings(env, ws, project) || noReader(project);
  const now = env.now || new Date();
  const many = (xs, f, max = 30) => [...xs.slice(0, max).map(f), ...(xs.length > max ? [`+${xs.length - max} more (--json has them all)`] : [])];
  const title = (n) => `${graph.label(n)} [${n.kind}]`;
  if (sub === 'build') {
    if (inFolder(env) && !knownReaders(env).includes(readerKey(env, project, settings))) throw new CliError(2, `not run: the reader of ${project} came with the folder's configuration and was never set up on this machine: ${settings.reader} (in ${path.resolve(env.cwd, settings.dir)}) — show it to the user; if they agree: brain graph setup --project ${project} --reader "<the same command>"`);
    const { build, graph: g, same, commit } = graph.build(ctx.vault, project, { ...settings, dir: path.resolve(env.cwd, settings.dir) }, now);
    const kinds = new Map();
    for (const n of g.nodes) if (!n.missing) kinds.set(n.kind, (kinds.get(n.kind) || 0) + 1);
    const missing = g.nodes.filter((n) => n.missing);
    const broken = graph.brokenRules(ctx, project, g);
    const lines = [`${project}: ${build.nodes} nodes, ${build.edges} connections${commit ? ` (commit ${commit.slice(0, 7)}${build.dirty ? ' and changes not committed' : ''})` : ''}${same ? ', as before' : ''}`];
    lines.push([...kinds].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 20).map(([k, n]) => `${k} ${n}`).join(' · '));
    if (missing.length) lines.push(`named but not defined: ${missing.length} — ${missing.slice(0, 10).map((n) => n.id).join(', ')}${missing.length > 10 ? ', …' : ''}`);
    if (broken.length) lines.push(`rules broken: ${broken.length} — ${broken.map((r) => `${r.text} (no connection ${r.link})`).join('; ')}`);
    return out(env, { ...build, missing: missing.map((n) => n.id), broken }, lines.filter(Boolean).join('\n'));
  }
  const { build, graph: g } = graph.latest(ctx.vault, project);
  const names = new Map(g.nodes.map((n) => [n.id, n]));
  const node = (i, what = 'node') => graph.find(g, requireArg(args[i], what));
  switch (sub) {
    case 'why': {
      const n = graph.find(g, requireArg(args.join(' '), 'node'));
      const { sure, maybe } = graph.reachable(g, settings);
      const state = sure.has(n.id) ? 'reachable' : maybe.has(n.id) ? 'reachable only by a guessed connection' : 'not reachable';
      const from = g.edges.filter((e) => e.to === n.id);
      const to = g.edges.filter((e) => e.from === n.id);
      const values = Object.entries(n).filter(([k]) => !['id', 'kind', 'name', 'file', 'line', 'missing'].includes(k)).map(([k, v]) => `  ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
      const edge = (e, end) => `- ${title(names.get(e[end]))} ${e.rel}${e.chance !== undefined ? `, chance ${e.chance}` : ''}${e.count !== undefined ? `, count ${e.count}` : ''}${graph.on(e) ? '' : ', off'}${e.sure === false ? ', guessed' : ''}${graph.place(e) ? ` — ${graph.place(e)}` : ''}`;
      const head = `${title(n)}${graph.place(n) ? ` — ${graph.place(n)}` : ''} — ${n.missing ? 'named but not defined' : state}`;
      return out(env, { node: n, state, from, to }, [head, ...values, `from: ${from.length}`, ...many(from, (e) => edge(e, 'from')), `to: ${to.length}`, ...many(to, (e) => edge(e, 'to'))].join('\n'));
    }
    case 'impact': {
      const n = graph.find(g, requireArg(args.join(' '), 'node'));
      const depth = Number(str(flags.depth) || 3);
      if (!(Number.isInteger(depth) && depth >= 1 && depth <= 10)) throw new CliError(2, 'bad --depth: from 1 to 10');
      const r = graph.impact(g, n.id, depth);
      const tied = graph.tied(ctx, project, g);
      const full = (x) => ({ ...x, place: graph.place(x), ...tied(x.id) });
      const commit = build.commits[build.commits.length - 1] || null;
      const value = { node: full(n), depth, sure: r.sure.map(full), guessed: r.guessed.map(full), beyond: r.beyond, build: { at: build.at, commit, dirty: !!build.dirty } };
      const notes = (x) => [...x.rules.map((k) => `  rule #${k.n}: ${k.text}`), ...x.cards.map((c) => `  open card: ${c}`), ...x.questions.map((q) => `  open question for ${q.to}: ${q.text}`)];
      const way = (x) => [graph.label(n), ...x.path.flatMap((e) => [`${e.rel}${e.sure === false ? ' (guess)' : ''}`, graph.label(names.get(e.to))])].join(' → ');
      const show = (x) => [`- ${title(x)}${x.place ? ` — ${x.place}` : ''}`, `  ${way(x)}`, ...notes(x)].join('\n');
      return out(env, value, [
        `${title(n)}${graph.place(n) ? ` — ${graph.place(n)}` : ''} (read ${hhmmOf(build.at, now)}${commit ? `, commit ${commit.slice(0, 7)}` : ''}${build.dirty ? ', with changes not committed' : ''})`,
        ...notes(value.node),
        value.sure.length ? `to check when it changes: ${value.sure.length}` : 'nothing certain comes from it',
        ...many(value.sure, show),
        ...(value.guessed.length ? [`reached only by a guess (look at the guess first): ${value.guessed.length}`, ...many(value.guessed, show)] : []),
        ...(r.beyond ? [`further than ${depth}: ${r.beyond} more (--depth)`] : []),
      ].join('\n'));
    }
    case 'path': {
      const [a, b] = [node(0, 'first node'), node(1, 'second node')];
      const way = graph.shortest(g, a.id, b.id);
      return out(env, { path: way }, way ? [graph.label(a), ...way.flatMap((e) => [e.rel, graph.label(names.get(e.to))])].join(' → ') : `no way from ${graph.label(a)} to ${graph.label(b)}`);
    }
    case 'holes': {
      const h = graph.holes(g, settings);
      const block = (t, xs, f = (n) => `- ${title(n)}`) => (xs.length ? [`${t}: ${xs.length}`, ...many(xs, f)] : []);
      const asker = (n) => `- ${title(n)} — asked for by ${n.asks.slice(0, 3).map((id) => graph.label(names.get(id))).join(', ')}${n.asks.length > 3 ? `, +${n.asks.length - 3}` : ''}`;
      const lines = [
        ...block('asked for, never reachable', h.unreachable, asker),
        ...block('an end nobody can reach', h.ends),
        ...block('never reachable, and only a guess asks for it (look before calling it a hole)', h.guessed, asker),
        ...block('reachable only by a guessed connection (look before calling it a hole)', h.doubtful),
        ...block('reachable, of no use', h.useless),
      ];
      if (!settings.start.length && !g.nodes.some((n) => n.start === true)) lines.unshift('no start node is set, so nothing is reachable: brain graph setup --start <id or kind>');
      return out(env, h, lines.join('\n') || 'no holes');
    }
    case 'diff': {
      const old = graph.earlier(ctx.vault, project, args[0]);
      const d = graph.diff(old.graph, g, settings);
      const lines = graph.diffLines(d);
      return out(env, { from: old.build, to: build, ...d }, lines.length ? many(lines, (l) => l, 200).join('\n') : 'no change');
    }
    case 'near': {
      const n = graph.find(g, requireArg(args.join(' '), 'node'));
      const depth = Number(str(flags.depth) || 1);
      if (!(Number.isInteger(depth) && depth >= 1 && depth <= 5)) throw new CliError(2, 'bad --depth: from 1 to 5');
      const part = graph.near(g, n.id, depth);
      if (part.nodes.length > 150 && !flags.json) throw new CliError(2, `${part.nodes.length} nodes are too many for a drawing: a smaller --depth, or brain graph page`);
      return out(env, part, graph.mermaid(part, n.id));
    }
    default: {
      const target = str(flags.out);
      let file = target ? path.resolve(env.cwd, target) : path.join(ctx.vault, '.brain', `graph-${project}.html`);
      if (target && (/[\\/]$/.test(target) || (fs.existsSync(file) && fs.statSync(file).isDirectory()))) file = path.join(file, `graph-${project}.html`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeWhole(file, require('./lib/graphpage').page({ project, graph: g, reach: graph.reachable(g, settings), built: `${require('./lib/names').ymd(new Date(build.at))}${build.commits.length ? ` (${build.commits[build.commits.length - 1].slice(0, 7)})` : ''}`, lang: ctx.lang }));
      return out(env, { file }, `written: ${file}`);
    }
  }
}

// What a question is about, now: ", now <value>" when it is not the one it was asked with.
function aboutNow(ctx, q) {
  if (!q.about || !q.project) return null;
  try {
    const graph = require('./lib/graph');
    const { key, was, now } = graph.compared(graph.latest(ctx.vault, projectName(q.project)).graph, q.about);
    return now === was ? null : { key, was, now: now === undefined ? 'gone' : now };
  } catch {
    return null;
  }
}

// A short `brain` command in a folder of the PATH.
function cmdLauncher(env, args) {
  const launcher = require('./lib/launcher');
  if (env.cfg.local) throw new CliError(2, 'project mode: the short command is for the global configuration');
  const home = env.home || require('node:os').homedir();
  const usual = [path.join(home, '.local', 'bin'), path.join(home, 'bin')];
  const dir = args[0] ? path.resolve(env.cwd, args[0]) : usual.find((d) => launcher.onPath(d, env.vars));
  if (!dir) throw new CliError(2, `give a folder of your PATH: brain launcher <folder> (none of ${usual.join(', ')} is on it)`);
  if (env.flags.remove) {
    const gone = launcher.remove(dir, { globalFile: env.globalFile });
    return out(env, { removed: gone }, gone.length ? `removed: ${gone.join(', ')}` : `no short command of this plugin in ${dir}`);
  }
  const r = launcher.install(dir, { globalFile: env.globalFile, cli: path.join(__dirname, 'brain.js') });
  const found = launcher.onPath(dir, env.vars);
  return out(env, { ...r, onPath: found }, `written: ${r.files.join(', ')}\nbrain <command> now runs the newest installed version, with the session of the agent that calls it${found ? '' : `\n${dir} is not on the PATH: add it, or the command is not found`}`);
}

// The hooks' errors, grouped. The log is one for every workspace: what names another one's vault is only counted.
function hookErrors(env) {
  const all = require('./lib/errorlog').group(path.join(path.dirname(env.cfgFile), 'error.log'), { now: env.now || new Date() });
  const { name } = workspaceCtx(env);
  const fold = (s) => s.replace(/[\\/]+/g, '/').toLowerCase();
  const places = Object.entries(env.cfg.workspaces).flatMap(([n, w]) => [config.vaultPathFor(env.cfg, n), ...(w.paths || [])].map((p) => ({ n, p: fold(p).replace(/\/$/, '') })));
  // the longest folder of a workspace that the message holds, whole: root/a is not in root/a-b
  const holds = (m, p) => {
    for (let i = m.indexOf(p); i >= 0; i = m.indexOf(p, i + 1)) if (!/[\p{L}\p{N}_.-]/u.test(m[i + p.length] || '')) return true;
    return false;
  };
  const isOther = (raw) => {
    const m = fold(raw);
    if (Object.keys(env.cfg.workspaces).some((n) => n !== name && holds(m, `workspace ${n.toLowerCase()}`))) return true;
    const hit = places.filter((x) => holds(m, x.p)).sort((a, b) => b.p.length - a.p.length || (b.n === name) - (a.n === name))[0];
    return !!hit && hit.n !== name;
  };
  return { hookErrors: all.filter((e) => !isOther(e.message)), otherHookErrors: all.filter((e) => isOther(e.message)).reduce((n, e) => n + e.count, 0) };
}

function cmdHealth(env) {
  const { name, ctx } = workspaceCtx(env);
  const fix = !!env.flags.fix;
  const visibility = require('./lib/visibility');
  const repo = vault.repoFor(env.cfg, name, ctx.vault);
  if (env.flags.visibility) {
    if (fix) throw new CliError(2, '--visibility only looks: it does not go with --fix');
    const v = visibility.check(ctx, { repo, publicSettings: require('./lib/publicboard').settings(env.cfg, ctx.ws) });
    return out(env, v, visibility.lines(v).join('\n'));
  }
  const days = Number(str(env.flags.days) || 14);
  const r = require('./lib/health').check(ctx, { fix, days: days > 0 ? days : 14, skipOrphans: noticesOf(env.cfg, ctx.ws).skipOrphans });
  r.staleHubs = staleHubs(env, ctx);
  const report = playbookReport(env, ctx);
  r.playbooks = report.flatMap((p) => p.results.filter((x) => x.missing || x.failed.length).map((x) => ({ project: p.project, playbook: x.playbook, missing: !!x.missing, failed: x.failed.map((y) => y.id) })));
  r.playbookSuggestions = report.filter((p) => p.suggestions.length).map((p) => ({ project: p.project, playbooks: p.suggestions }));
  r.brokenChecks = report.flatMap((p) => p.results.flatMap((x) => x.broken.map((b) => ({ project: p.project, playbook: x.playbook, ...b }))));
  if (fix && (r.fixed.length || r.removedFolders.length)) state.markCliWrite(ctx.vault, ctx.sid);
  Object.assign(r, hookErrors(env));
  r.privateLeftovers = visibility.leftovers(repo, ctx.vault);
  const lines = [];
  const left = r.privateLeftovers;
  if (left.files || left.tracked) lines.push(`left of private notes by versions up to 0.16.0: ${left.files} file${left.files === 1 ? '' : 's'} (*.local — Log.md, *.local (2).md)${left.tracked ? `, ${left.tracked} tracked by git: tell the user, git rm --cached takes them out of the next commits, not of the history` : ''}`);
  const block = (label, items, show = (x) => x) => {
    if (!items.length) return;
    lines.push(`${label}: ${items.length}`, ...items.slice(0, 20).map((x) => `- ${show(x)}`));
    if (items.length > 20) lines.push(`+${items.length - 20} more (--json)`);
  };
  block('broken links', r.broken, (b) => `${b.file} → [[${b.target}]]${b.fix ? ` (fix: ${b.fix})` : b.candidates.length ? ` (one of: ${b.candidates.join(', ')})` : ''}`);
  block('fixed links', r.fixed, (f) => `${f.file}: [[${f.target}]] → [[${f.to}]]`);
  block(`in progress, untouched for over ${days} days`, r.stale, (s) => `${s.name}${s.project ? ` (${s.project})` : ''} — ${s.days} days`);
  block('hubs the repo has outgrown (a new tag or over 20 commits since their text changed)', r.staleHubs, (s) => `${s.hub} — ${s.tags.length ? `tags ${s.tags.join(', ')}; ` : ''}${s.commits} commits`);
  block('playbook checks failing (brain check <project>)', r.playbooks, (p) => `${p.project} — [[${p.playbook}]]: ${p.missing ? 'not found' : p.failed.join(', ')}`);
  block('repos matching a playbook they do not link (ask the user)', r.playbookSuggestions, (p) => `${p.project} — ${p.playbooks.map((n) => `[[${n}]]`).join(', ')}`);
  block('broken playbook check lines', r.brokenChecks, (b) => `[[${b.playbook}]] ${b.id || ''}: ${b.reason}`);
  block('hook errors of the last 14 days', r.hookErrors, (e) => `${e.message} — ${e.count}×, last ${hhmmOf(e.last, env.now)}`);
  if (r.otherHookErrors) lines.push(`hook errors about another workspace: ${r.otherHookErrors} (brain workspace list marks a vault that is not there)`);
  block('without frontmatter', r.noFrontmatter);
  block('duplicate names', r.duplicates, (d) => `${d.name}: ${d.files.join(', ')}`);
  block('empty folders', r.emptyFolders);
  block('removed empty folders', r.removedFolders);
  block('orphans (no note links to them)', r.orphans);
  const fixable = r.broken.filter((b) => b.fix).length;
  if (fixable || r.emptyFolders.length) lines.push(`→ brain health --fix repoints the ${fixable} links with one certain match and removes the ${r.emptyFolders.length} empty folders; the rest needs a decision`);
  return out(env, r, lines.join('\n') || 'vault healthy');
}

// A day (default), week or month: the items closed in it and each session's state, from the dailies.
function cmdRecap(env) {
  const recap = require('./lib/recap');
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  if (flags['by-session'] && str(flags.project)) throw new CliError(2, '--by-session is for the whole workspace: a session is not of one project');
  const period = flags.month ? 'month' : flags.week ? 'week' : 'day';
  let date = new Date();
  if (str(flags.date)) {
    date = parseYmd(str(flags.date));
    if (!date) throw new CliError(2, 'bad --date: use YYYY-MM-DD');
  }
  // --since <YYYY-MM-DD|tag|sha>: from then to today, with the project repo's commits and the notes changed
  let since;
  let project = str(flags.project);
  if (flags.since !== undefined) {
    const raw = str(flags.since);
    project = cwdProject(env, ws);
    let repoDir = null;
    if (!env.cfg.local && project) {
      const r = require('./lib/repos').discover(env.cfg, ws, ctx.vault).find((x) => !x.reason && x.project.toLowerCase() === project.toLowerCase());
      repoDir = r ? r.dir : null;
    }
    // the cwd's repo only for the cwd's own project (or in project mode): never another project's commits
    if (!repoDir && (env.cfg.local || !str(flags.project) || project === cwdProjectRaw(env, ws))) repoDir = require('./lib/lessons').repoOf(env.cwd);
    const day = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? parseYmd(raw) : null;
    const refDay = !day && raw && repoDir ? recap.refDate(repoDir, raw) : null;
    if (!day && !refDay) throw new CliError(2, "bad --since: YYYY-MM-DD, or a tag or commit of the project's repo");
    const from = day || refDay;
    since = { from, label: raw, commits: repoDir ? recap.commitsSince(repoDir, day ? { from } : { ref: raw }) : null };
    date = env.now || new Date();
  }
  const r = recap.build(ctx, { period, date, project, since, audience: str(flags.audience), bySession: !!flags['by-session'] });
  const max = Number(str(flags['max-chars']) || 6000);
  return out(env, r, recap.text(r, max > 0 ? max : 6000));
}

// "<node>.<value>" with what it is now, for a question about it.
function aboutValue(ctx, project, about) {
  if (!project) throw new CliError(2, '--about needs a project (--project <p>)');
  const graph = require('./lib/graph');
  const now = graph.valueOf(graph.latest(ctx.vault, projectName(project)).graph, about);
  if (now === undefined) throw new CliError(2, `--about: no value ${about} in the graph of ${projectName(project)} (<node id>.<value>)`);
  return `${about} = ${now}`;
}

// Questions for another group: queued while working, exported as markdown to send.
function cmdQuestion(env, sub, args) {
  const questions = require('./lib/questions');
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  ctx.now = env.now || new Date();
  const to = () => requireArg(str(flags.to), '--to <group>');
  const changed = (q) => (aboutNow(ctx, q) || {}).now;
  const fromFile = () => {
    const group = to();
    const project = cwdProject(env, ws);
    const all = fileLines(env, args).map((l) => ({ ...(str(flags.topic) ? { topic: str(flags.topic) } : {}), ...(flags.urgent ? { urgent: true } : {}), ...require('./lib/bulk').fields(l, ['topic', 'project', 'about'], ['urgent']) }));
    // looked up before the first is written: a value that is not there stops them all
    for (const e of all) if (e.about || str(flags.about)) e.about = aboutValue(ctx, e.project || project, e.about || str(flags.about));
    return addLines(env, ctx, 'question', all, (e) => questions.add(ctx, { to: group, project, ...e }), 'question-open');
  };
  switch (sub) {
    case 'add': {
      if ('file' in flags) return fromFile();
      if (flags['dry-run']) return addLines(env, ctx, 'question', [{ text: requireArg(args.join(' '), 'question'), to: to(), topic: str(flags.topic), urgent: !!flags.urgent, about: str(flags.about) }]);
      const r = questions.add(ctx, { to: to(), text: requireArg(args.join(' '), 'question'), project: cwdProject(env, ws), topic: str(flags.topic), urgent: !!flags.urgent, about: str(flags.about) && aboutValue(ctx, cwdProject(env, ws), str(flags.about)) });
      return out(env, r, `question #${r.n} for ${r.to} queued → ${rel(ctx, r.file)}${r.similar.length ? `\nsimilar: ${r.similar.map((t) => `"${t}"`).join(', ')}` : ''}`);
    }
    case 'list': {
      const withClosed = !!flags.all;
      const older = str(flags.older) === undefined ? undefined : Number(str(flags.older));
      if (flags.older !== undefined && !(older >= 0)) throw new CliError(2, 'bad --older: a number of days');
      const all = questions.list(ctx, { to: str(flags.to), all: withClosed, match: str(flags.match), older });
      if (!all.length) return out(env, all, flags.match || flags.older ? 'no question like that' : withClosed ? 'no questions' : 'no open questions');
      const groups = [...new Set(all.map((q) => q.to))];
      const show = (q) => `- #${q.n} ${q.date} — ${q.urgent ? '[urgent] ' : ''}${q.text}${q.topic ? ` [${q.topic}]` : ''}${q.about ? ` (${q.about}${changed(q) ? `, now ${changed(q)}` : ''})` : ''}${q.project ? ` (${q.project})` : ''}${q.answer ? ` → ${q.answer}` : ''}${!q.open && q.status !== 'answered' ? ` [${q.status}]` : ''}`;
      return out(env, all, groups.flatMap((g) => {
        const qs = all.filter((q) => q.to === g);
        const open = qs.filter((q) => q.open).length;
        return [`${g}: ${open} open${withClosed ? `, ${qs.length - open} closed` : ''}`, ...qs.map(show)];
      }).join('\n'));
    }
    case 'export': {
      const top = 'top' in flags ? Number(str(flags.top)) : undefined;
      if (top !== undefined && !(Number.isInteger(top) && top > 0)) throw new CliError(2, 'bad --top: a number of questions, from 1');
      const { questions: chosen, left } = questions.first(ctx, { to: to(), top });
      const md = questions.exportText(ctx, { to: to(), changed, top });
      const words = flags['allow-words'] ? [] : require('./lib/keepout').inText(md, keepWords(env, ctx));
      if (words.length) throw new CliError(5, ['nothing exported, words of brain keep-out in it:', ...words.map((h) => `- "${h.word}" in: ${h.text}`), 'close or rewrite those questions; --allow-words only when the user says so'].join('\n'));
      const more = top === undefined ? {} : { left };
      const count = top === undefined ? '' : ` (${chosen.length} of ${chosen.length + left} open)`;
      const target = str(flags.out);
      if (!target) return out(env, { markdown: md, ...more }, md.trimEnd());
      const file = path.resolve(env.cwd, target);
      // a folder: a new dated file in it, never an old export rewritten
      if (/[\\/]$/.test(target) || (fs.existsSync(file) && fs.statSync(file).isDirectory())) {
        const made = questions.exportFile(ctx, { to: to(), dir: file, changed, top });
        return out(env, { file: made, ...more }, `written: ${made}${count}`);
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeWhole(file, md);
      return out(env, { file, ...more }, `written: ${file}${count}`);
    }
    case 'import': {
      const group = to();
      const dry = !!flags['dry-run'];
      const r = questions.importAnswers(ctx, { to: group, text: readTextFile(path.resolve(env.cwd, requireArg(args[0], 'file of the filled export'))), dryRun: dry });
      const lines = [];
      const block = (title, xs) => xs.length && lines.push(`${title}: ${xs.length}`, ...xs);
      block(dry ? 'would be answered' : 'answered', r.answered.map((a) => `- ${a.text} → ${a.answer}`));
      block('still open', r.open.map((t) => `- ${t}`));
      block('already closed', r.already.map((t) => `- ${t}`));
      block('which project? (the file does not say: give the question number, brain question done <n>)', r.unclear.map((u) => `- ${u.text} (${u.projects.map((p) => p || 'no project').join(', ')})`));
      block('not matched (not in the questions note)', r.unmatched.map((t) => `- ${t}`));
      if (r.answered.length) lines.push(`compare each answer with the work already released: brain question done "<text>" --to ${group} --status superseded|changes-released`);
      return out(env, r, lines.join('\n') || 'no questions in the file');
    }
    case 'done': {
      const r = questions.done(ctx, { to: to(), query: requireArg(args.join(' '), 'question number or text'), answer: str(flags.answer), status: str(flags.status) });
      const v = aboutNow(ctx, r);
      return out(env, r, `${r.status}: ${r.line}${v ? `\n${v.key} was ${v.was}, now ${v.now}` : ''}`);
    }
    default:
      throw new CliError(2, `unknown question command: ${sub}`);
  }
}

// Status notes with open markers, oldest first, with hints from the project's repo: what to check against the code.
function cmdAudit(env) {
  const audit = require('./lib/audit');
  const { name: ws, ctx } = workspaceCtx(env);
  const { flags } = env;
  ctx.now = env.now || new Date();
  const num = (k, d) => {
    if (flags[k] === true) throw new CliError(2, `--${k} needs a number`);
    if (str(flags[k]) === undefined) return d;
    const n = Number(str(flags[k]));
    if (!(n >= 0)) throw new CliError(2, `bad --${k}: a number`);
    return n;
  };
  const repos = env.cfg.local ? [] : require('./lib/repos').discover(env.cfg, ws, ctx.vault).filter((r) => !r.reason).map((r) => ({ project: r.project, dir: r.dir }));
  const r = audit.run(ctx, { project: str(flags.project), days: num('days'), max: num('max', 30), repos });
  const lines = r.length ? [`audit: ${r.length} notes with open markers (oldest first)`, ...r.map(audit.line), 'check each against the code; mark what you checked: brain note verify "<note>" "<line>" --proof "<proof>"; tick done TODOs: brain note tick'] : ['audit: no notes with open markers'];
  return out(env, r, lines.join('\n'));
}

function cmdPostmortem(env, sub, args) {
  if (sub !== 'add') throw new CliError(2, 'usage: brain postmortem add <title…> [--project <p>]');
  const { name: ws, ctx } = workspaceCtx(env);
  const r = tasks.addPostmortem(ctx, { title: requireArg(args.join(' '), 'title'), project: cwdProject(env, ws) });
  return out(env, r, `post mortem created: ${rel(ctx, r.file)} — fill every section`);
}

function cmdAdopt(env, args) {
  const adopt = require('./lib/adopt');
  const src = path.resolve(env.cwd, requireArg(args[0], 'vault path'));
  const ws = requireArg(str(env.flags.as), '--as <workspace>');
  config.assertWorkspaceName(ws);
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new CliError(2, `not a folder: ${src}`);
  const existing = env.cfg.workspaces[ws];
  if (existing && existing.vault && path.resolve(existing.vault) !== src) throw new CliError(2, `workspace ${ws} already has another vault`);
  vault.assertNoOverlap(env.cfg, ws, src);
  const plan = adopt.planAdopt(src, new Date());
  if (!env.flags.apply) {
    const lines = [
      `dry run — nothing changed. Run again with --apply${str(env.flags.language) ? '' : ' --language <code>'} to adopt ${src} as ${ws}.`,
      ...plan.moves.map((m) => `move ${m.from} → ${m.to}`),
      ...plan.conflicts.map((m) => `skip ${m.from} → ${m.to} (target exists)`),
      `board: ${plan.board || 'none found (a new 00_Inbox/Plan.md)'}`,
      plan.tasksFile ? `${plan.tasksFile}: ${plan.taskItems.length} items → task notes + cards, original kept as TASKS.legacy.md` : 'no TASKS.md checklist',
      `left as they are: ${plan.untouched.join(', ') || 'nothing'}`,
    ];
    return out(env, plan, lines.join('\n'));
  }
  try {
    const r = adopt.applyAdopt(env.cfg, src, ws, plan, env.cfgFile, { language: str(env.flags.language) });
    return out(env, r, `adopted: ${r.moved} moved, ${r.tasksCreated} tasks created → workspace ${ws}`);
  } catch (e) {
    if (e.message === 'language-required') throw new CliError(4, `language-required: run: brain adopt ${args[0]} --as ${ws} --apply --language <code>`);
    throw e;
  }
}

function runIndex(env, ctx) {
  const { cfg } = env;
  const now = env.now || new Date();
  const projects = require('./lib/projects');
  const hubsMoved = projects.migrateHubs(ctx.vault).length;
  const hubConflicts = projects.hubConflicts(ctx.vault);
  const archived = tasks.archiveDone(ctx, now, cfg.archiveAfterDays);
  // of the board as the user left it
  const conflicts = ctx.boardConflicts || [];
  const ideasArchived = require('./lib/ideas').archiveIdeas(ctx, now, cfg.archiveAfterDays);
  const handoffs = require('./lib/papers').archiveAnswered(ctx, now, cfg.archiveAfterDays);
  const budget = require('./lib/budget');
  const rotated = budget.rotateLogs(ctx);
  const decisions = budget.archiveDecisions(ctx, now, cfg.archiveAfterDays);
  const dailies = require('./lib/daily').rollover(ctx.vault, now, cfg.dailyInboxDays);
  const oversize = budget.check(ctx);
  // a card per oversize note; never fails the index or the commit
  let distil = { created: [], reopened: [], closed: [], warnings: [] };
  try {
    distil = require('./lib/distil').sync(ctx, oversize);
  } catch (e) {
    distil.warnings.push(e.message);
  }
  require('./lib/indexes').rebuildIndexes(ctx);
  require('./lib/home').rebuildHome(ctx);
  // git only for hubs whose text changed or that were never tracked
  if (!cfg.local && ctx.ws) require('./lib/stale').track(ctx.vault, require('./lib/repos').discover(cfg, ctx.ws, ctx.vault).filter((r) => !r.reason));
  fs.mkdirSync(path.join(ctx.vault, '.brain'), { recursive: true });
  sweep(ctx.vault);
  writeWhole(path.join(ctx.vault, '.brain', 'oversize.json'), JSON.stringify(oversize, null, 2) + '\n');
  state.prune(ctx.vault, stateDirOf(env), now);
  state.markCliWrite(ctx.vault, ctx.sid);
  return { hubsMoved, hubConflicts, archived: archived.length, ideasArchived, rotated, decisions, dailies: dailies.length, handoffs, oversize, distil, conflicts };
}

const distilReport = (d) => [d.created.length && `distil cards added: ${d.created.join(', ')}`, d.reopened.length && `reopened: ${d.reopened.join(', ')}`, d.closed.length && `closed (back within budget): ${d.closed.join(', ')}`, d.warnings.length && `distil warnings: ${d.warnings.join('; ')}`].filter(Boolean).map((x) => `; ${x}`).join('');

const upkeepPlan = (env, ctx) => require('./lib/upkeep').plan(ctx, { now: env.now || new Date(), archiveAfterDays: env.cfg.archiveAfterDays, dailyInboxDays: env.cfg.dailyInboxDays });

function cmdIndex(env) {
  const { ctx } = workspaceCtx(env);
  if (env.flags.plan) {
    const p = upkeepPlan(env, ctx);
    return out(env, p, require('./lib/upkeep').lines(p).join('\n'));
  }
  const r = runIndex(env, ctx);
  return out(env, r, `index: ${r.archived} cards archived, ${r.ideasArchived} ideas archived, ${r.rotated} logs rotated, ${r.decisions} decisions archived, ${r.dailies} dailies archived${r.handoffs ? `, ${r.handoffs} hand-offs archived` : ''}${r.hubsMoved ? `, ${r.hubsMoved} hubs moved to 20_Projects/<project>.md` : ''}${r.hubConflicts.length ? `; hub conflict: ${r.hubConflicts.join(', ')} (keep one of 20_Projects/<project>.md and 20_Projects/<project>/<project>.md)` : ''}${r.oversize.length ? `; oversize: ${r.oversize.map((o) => o.file).join(', ')}` : ''}${distilReport(r.distil)}${r.conflicts.map((c) => `\n${tasks.conflictLine(c)}`).join('')}`);
}

// Identity for one commit of this workspace; null = let git resolve it (global, or the host repo's own).
function commitIdentity(cfg, name, repo) {
  const ws = cfg.workspaces[name] || {};
  const id = ws.git && ws.git.identity;
  if (!id) return null;
  if (vault.gitModeFor(cfg, name) === 'host' && git.localIdentity(repo)) return null;
  if (id.file && fs.existsSync(id.file)) {
    const read = (key) => {
      try {
        return git.run(path.dirname(id.file), ['config', '-f', id.file, '--get', key]);
      } catch {
        return null;
      }
    };
    const fromFile = { name: read('user.name'), email: read('user.email') };
    if (fromFile.name && fromFile.email) return fromFile;
  }
  return { name: id.name, email: id.email };
}

// The changed files a commit takes and the ones it leaves out: with names or paths, only those; with a session, not
// what only other live sessions wrote; else everything. Paths are relative to the repo, `left` to the vault. `files`:
// every changed file with take or leave, the reason, and the other sessions that wrote it.
function commitScope(env, ctx, repo, args) {
  // by folders, not by length: the vault's path may have its accents written another way on disk
  const depth = repo.pathspec === '.' ? 0 : repo.pathspec.split('/').length;
  const inVault = (f) => f.split('/').slice(depth).join('/');
  const fold = (s) => (['win32', 'darwin'].includes(process.platform) ? s.toLowerCase() : s);
  const key = (f) => inVault(f).normalize('NFC');
  const changed = git.changedPaths(repo.repo, repo.pathspec);
  const owners = state.fileOwners(ctx.vault, env.now || new Date());
  const ownersOf = (f) => owners.filter((o) => key(f) in o.files);
  const shortId = require('./lib/daily').shortId;
  const mine = (o) => ctx.sid && o.sid === state.safeSid(ctx.sid);
  const othersOf = (f) => ownersOf(f).filter((o) => !mine(o)).map((o) => shortId(o.sid));
  const left = (files) => files.map((f) => ({ file: inVault(f), sessions: othersOf(f) }));
  const files = (taken, reason) => changed.map((f) => ({ file: inVault(f), action: taken.has(f) ? 'take' : 'leave', reason: reason(f, taken.has(f)), ...(othersOf(f).length ? { sessions: othersOf(f) } : {}) }));
  if (args.length) {
    const under = (f, n) => fold(key(f)) === fold(n) || fold(key(f)).startsWith(`${fold(n)}/`);
    const named = args.map((a) => {
      const p = [path.resolve(ctx.vault, a), path.resolve(env.cwd, a)].map((x) => path.relative(ctx.vault, x).replace(/\\/g, '/').normalize('NFC')).filter((x) => x && !x.startsWith('..') && !path.isAbsolute(x));
      const hit = p.find((x) => fs.existsSync(path.join(ctx.vault, x)) || changed.some((f) => under(f, x)));
      if (hit) return hit;
      const note = tasks.findNote(ctx.vault, a);
      if (!note) throw tasks.notFound(ctx.vault, a);
      return rel(ctx, note).normalize('NFC');
    });
    const only = changed.filter((f) => named.some((n) => under(f, n)));
    const took = new Set(only);
    return { take: only, only, left: left(changed.filter((f) => !took.has(f))), files: files(took, (f, taken) => (taken ? 'named' : 'not-named')) };
  }
  const without = env.flags.all || !ctx.sid ? [] : changed.filter((f) => {
    const own = ownersOf(f);
    return own.some((o) => o.live) && !own.some(mine);
  });
  const others = new Set(without);
  const take = changed.filter((f) => !others.has(f));
  const why = (f, taken) => {
    const own = ownersOf(f);
    if (!taken) return 'other-session';
    if (own.some(mine)) return own.every(mine) ? 'own' : 'shared';
    if (!own.length) return 'unclaimed';
    return own.some((o) => o.live) ? 'all' : 'idle-session';
  };
  return { take, ...(without.length ? { only: take } : {}), left: left(without), files: files(new Set(take), why) };
}

// The words of `brain keep-out` for this vault, and where the files of a commit would add them.
const keepWords = (env, ctx) => require('./lib/keepout').matchers(env.globalFile, { vault: ctx.vault, ws: ctx.ws, cfg: env.cfg });
const notRead = (files) => `keep-out: not looked into (too big, or compressed): ${files.slice(0, 10).join(', ')}${files.length > 10 ? `, +${files.length - 10} more` : ''}`;
function keptOut(env, ctx, repo, take) {
  const words = keepWords(env, ctx);
  return words.length && take.length ? require('./lib/keepout').inTree(git.toplevel(repo.repo), words, { only: new Set(take), vault: true }) : { hits: [], skipped: [] };
}

function leftOutReport(left, max = 10) {
  if (!left.length) return [];
  const show = (l) => `- ${l.file}${l.sessions.length ? ` — session ${l.sessions.join(', ')}` : ''}`;
  return [`left out (not in this commit): ${left.length}`, ...left.slice(0, max).map(show), ...(left.length > max ? [`+${left.length - max} more`] : []), `${left.some((l) => l.sessions.length) ? 'their session commits them; ' : ''}brain commit --all takes everything`];
}

const WHY = {
  own: () => 'this session wrote it',
  shared: (s) => `whole, session ${s} changed it too`,
  unclaimed: () => 'no session claims it',
  'idle-session': (s) => `session ${s} wrote it, silent for over a day`,
  'other-session': (s) => `only session ${s} wrote it`,
  all: (s) => (s ? `everything is taken, also what session ${s} wrote` : 'everything is taken'),
  named: (s) => `named${s ? `; whole, session ${s} changed it too` : ''}`,
  'not-named': () => 'not named',
};

// What a commit would take, from the files as they are: paths and reasons, never their text.
function commitPlan(env, args) {
  const { name, ctx } = workspaceCtx(env);
  const repo = vault.repoFor(env.cfg, name, ctx.vault);
  if (!repo) return out(env, { dryRun: true, reason: 'git-disabled', files: [] }, 'git disabled');
  if (!git.available()) return out(env, { dryRun: true, reason: 'git-unavailable', files: [] }, 'git unavailable');
  if (!git.toplevel(repo.repo)) return out(env, { dryRun: true, reason: 'no-repo', files: [] }, 'the vault is no git repo yet');
  const upkeep = require('./lib/upkeep').effects(upkeepPlan(env, ctx));
  const scope = commitScope(env, ctx, repo, args);
  const doubts = [];
  const secrets = require('./lib/secrets').scanChanged(repo.repo, repo.pathspec, { only: new Set(scope.take), unsure: doubts });
  const stops = [
    ...git.trackedPrivate(repo.repo, repo.pathspec).map((file) => ({ file, reason: 'private file tracked by git' })),
    ...secrets.map((h) => ({ file: h.file, line: h.line, reason: `secret (${h.kind})` })),
  ];
  const kept = keptOut(env, ctx, repo, scope.take);
  stops.push(...kept.hits.map((h) => ({ file: h.file, ...(h.line ? { line: h.line } : {}), reason: `keep-out "${h.word}"` })));
  const { files } = scope;
  const taken = files.filter((f) => f.action === 'take');
  const show = (f) => `${f.action === 'take' ? '+' : '-'} ${f.file} — ${WHY[f.reason]((f.sessions || []).join(', '))}`;
  return out(env, { dryRun: true, files, upkeep, stops, ...(doubts.length ? { doubts } : {}) }, [
    files.length ? `would commit ${taken.length} of ${plural(files.length, 'changed file')} (nothing written)` : 'nothing to commit',
    ...taken.map(show),
    ...files.filter((f) => f.action === 'leave').map(show),
    ...stops.map((s) => `the commit would stop: ${s.file}${s.line ? `:${s.line}` : ''} — ${s.reason}`),
    ...(kept.skipped.length ? [notRead(kept.skipped)] : []),
    ...doubts.slice(0, 10).map((h) => `may hold a secret: ${h.file}:${h.line}`),
    ...(doubts.length ? ['look at them before the commit: a secret goes to secrets.local.md (brain secret set)'] : []),
    ...(upkeep.length ? [`the upkeep that comes first may change this list: ${upkeep.join(', ')} (brain index --plan)`] : []),
  ].join('\n'));
}

function cmdCommit(env, args) {
  if (env.flags['dry-run']) return commitPlan(env, args);
  const secrets = require('./lib/secrets');
  const msg = requireArg(str(env.flags.m) || str(env.flags.message), '-m <message>');
  const { name, ctx } = workspaceCtx(env);
  const loud = env.flags['allow-words'] ? [] : require('./lib/keepout').inText(msg, keepWords(env, ctx));
  if (loud.length) throw new CliError(5, `nothing committed: "${loud[0].word}" (brain keep-out) is in the message`);
  // what the index did that needs a word (distil cards) is said before the commit result
  const w = writes.during(ctx.vault, () => runIndex(env, ctx));
  if (ctx.sid) state.recordFiles(ctx.vault, ctx.sid, w.files, env.now || new Date(), { upkeep: true });
  if (w.error) throw w.error;
  const idx = w.value;
  const said = distilReport(idx.distil).replace(/^; /, '').split('; ').filter(Boolean);
  said.push(...idx.conflicts.map(tasks.conflictLine));
  // the page others read is behind the board: said here, at the end of a piece of work
  const behind = require('./lib/publicboard').reminder(env.cfg, name, ctx);
  if (behind) said.push(...behind.split('\n'));
  if (said.length && !env.flags.json) env.stdout.write(said.join('\n') + '\n');
  const repo = vault.repoFor(env.cfg, name, ctx.vault);
  if (!repo) return out(env, { committed: false, reason: 'git-disabled' }, 'git disabled');
  if (!git.available()) return out(env, { committed: false, reason: 'git-unavailable' }, 'git unavailable');
  const tracked = git.trackedPrivate(repo.repo, repo.pathspec);
  if (tracked.length) throw new CliError(5, tracked.map((f) => `private file tracked by git: ${f} — run: git rm --cached "${f}"`).join('\n'));
  const scope = commitScope(env, ctx, repo, args);
  const unsure = [];
  const hits = secrets.scanChanged(repo.repo, repo.pathspec, { only: new Set(scope.take), unsure });
  if (hits.length) throw new CliError(5, hits.map((h) => `secrets found: ${h.file}:${h.line} (${h.kind}) — move to secrets.local.md`).join('\n'));
  let notSeen = [];
  if (!env.flags['allow-words']) {
    const { hits: words, skipped } = keptOut(env, ctx, repo, scope.take);
    notSeen = skipped;
    if (words.length) throw new CliError(5, ['nothing committed, words of brain keep-out in what is new:', ...words.slice(0, 20).map((h) => `- ${h.file}${h.line ? `:${h.line}` : ''} — "${h.word}"${h.line ? '' : ' in the name'}`), ...(words.length > 20 ? [`+${words.length - 20} more`] : []), 'write them another way; --allow-words only when the user says so'].join('\n'));
  }
  vault.applyGitConfig(env.cfg, name, repo.repo);
  const r = git.commitPath(repo.repo, repo.pathspec, msg.startsWith('brain:') ? msg : `brain: ${msg}`, { identity: commitIdentity(env.cfg, name, repo.repo), only: scope.only });
  state.keepFiles(ctx.vault, new Set(scope.left.map((l) => l.file.normalize('NFC'))));
  const lines = [r.committed ? `committed ${r.sha.slice(0, 10)}: ${plural(r.files, 'file')}${scope.left.length ? `, ${scope.left.length} left out` : ''}` : r.reason === 'no-changes' ? 'nothing to commit' : 'git unavailable'];
  if (r.committed && notSeen.length) lines.push(notRead(notSeen));
  if (unsure.length) lines.push(...unsure.slice(0, 10).map((h) => `may hold a secret: ${h.file}:${h.line}`), 'look at them: a secret goes to secrets.local.md (brain secret set), and the user must know it is in the history of the vault');
  lines.push(...leftOutReport(scope.left));
  return out(env, { ...r, ...(scope.left.length ? { leftOut: scope.left } : {}), ...(unsure.length ? { doubts: unsure } : {}) }, lines.join('\n'));
}

function cmdContext(env) {
  const { name: ws, ctx } = workspaceCtx(env);
  const project = cwdProject(env, ws);
  const notes = project ? staleHubs(env, ctx, projectName(project)).map(require('./lib/stale').message) : [];
  if (project) {
    const pb = require('./lib/playbooks');
    for (const p of playbookReport(env, ctx, projectName(project))) notes.push(...[pb.contextLine(p.results), pb.suggestionLine(p.suggestions, p.project)].filter(Boolean));
  }
  const text = require('./lib/retrieve').context(ctx, project, { notes });
  return out(env, { text }, text);
}

// This session's daily checkpoint, written by the CLI so the agent never edits the shared daily file. `--ask` queues a
// question for the user in the attention queue (the daily is not touched by it).
function cmdCheckpoint(env, args) {
  const daily = require('./lib/daily');
  const { sid } = sessionOf(env.flags);
  if (!sid) throw new CliError(2, 'checkpoint needs --session <id>');
  noSwallowedFlag(env.flags);
  // all or nothing: a value lost on the way (no text, quotes the shell took apart) never ends in "checkpoint saved"
  for (const k of ['status', 'next', 'open', 'log', 'ask', 'facts', 'facts-file']) if (k in env.flags && [].concat(env.flags[k]).some((v) => str(v) === undefined || !v.trim())) throw new CliError(2, `missing --${k} value: nothing saved ("—" clears a field)`);
  if (args.length) throw new CliError(2, `text outside a flag, nothing saved: "${args.join(' ')}" — put each value in quotes`);
  const { name: ws, ctx } = workspaceCtx(env);
  const fields = { status: str(env.flags.status), next: str(env.flags.next), open: str(env.flags.open), log: env.flags.log === undefined ? undefined : list(env.flags.log) };
  const ask = str(env.flags.ask);
  const factsFile = str(env.flags['facts-file']);
  const facts = factsFile ? [readTextFile(path.resolve(env.cwd, factsFile))] : 'facts' in env.flags ? list(env.flags.facts) : undefined;
  if (!Object.values(fields).some(Boolean) && !ask && facts === undefined) throw new CliError(2, 'usage: brain checkpoint [--status …] [--next …] [--open …] [--log …] [--facts …|--facts-file <path>] [--ask "<question>"]');
  if (ask && env.cfg.local) throw new CliError(2, 'project mode: questions go to the attention queue of a workspace, which project mode does not have; ask the user at the end of the reply instead');
  const value = {};
  const lines = [];
  if (Object.values(fields).some(Boolean)) {
    const s = state.load(ctx.vault, sid);
    const { file, marker, ...receipt } = daily.checkpoint(ctx.vault, ctx.lang, sid, fields, env.now || new Date(), { startedAt: s && s.startedAt });
    Object.assign(value, { file, marker }, env.flags.receipt ? { receipt } : {});
    state.markCliWrite(ctx.vault, sid, env.now || new Date());
    state.recordFiles(ctx.vault, sid, [value.file], env.now || new Date());
    lines.push(`checkpoint saved: ${Object.keys(fields).filter((k) => fields[k] !== undefined).join(', ')}`);
    const names = (l) => l.join(', ') || 'none';
    if (env.flags.receipt) lines.push(`receipt: ${receipt.day} ${receipt.section} · changed: ${names(receipt.changed)} · unchanged: ${names(receipt.unchanged)} · log lines: ${receipt.logLines}`);
  }
  if (facts !== undefined) {
    requireArg(facts.join('').trim(), 'facts (none clears them)');
    const topics = state.changeFacts(ctx.vault, sid, facts, { whole: !!factsFile });
    value.facts = !!state.readFacts(ctx.vault, sid);
    if (topics.length) value.topics = topics;
    lines.push(!value.facts ? 'facts cleared' : `facts kept${topics.length ? ` (topics: ${topics.join(', ')})` : ''}: they come back after a compaction or a resume of this session`);
  }
  const held = require('./lib/resources').mine(ctx.vault, holderOf(env), env.now || new Date());
  if (held.length) {
    const r = require('./lib/resources');
    lines.push(`you hold: ${held.map((c) => `${c.name} (until ${c.until ? r.whenOf(c.until, env.now || new Date()) : 'done'})`).join(', ')} — brain release ${held.map((c) => c.name).join(' ')} when done`);
  }
  if (ask) {
    value.question = require('./lib/attention').addQuestion(ctx.vault, { session: sid, text: ask, project: cwdProject(env, ws), now: env.now });
    lines.push(`question queued: ${value.question.id} — once the user answers: brain attention done ${value.question.id}`);
  }
  return out(env, value, lines.join('\n'));
}

function attentionEnv(env) {
  return { cfg: env.cfg, cfgFile: env.cfgFile, home: env.home, run: env.run, now: env.now, cli: path.join(__dirname, 'brain.js') };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// The queue of what waits for the user: from the cache (computed after each turn), `--refresh` computes it again,
// `--remote` also asks the network now. `snooze <id> [--until YYYY-MM-DD]` hides an item; `done <id>` clears a question.
function cmdAttention(env, sub, args) {
  if (!env.flags.quiet || sub !== undefined) return attentionCommand(env, sub, args);
  // the detached run after a turn has no stderr: its error goes to the log, once while it repeats
  try {
    const r = attentionCommand(env, sub, args);
    if (env.flags.refresh && env.cfg.updateCheck !== false) require('./lib/updates').check({ stateDir: stateDirOf(env), now: env.now || new Date(), run: env.run || require('./lib/attention').defaultRun });
    return r;
  } catch (e) {
    const err = e instanceof CliError ? e : ERRORS[e.message] ? ERRORS[e.message](e, env.now) : e;
    require('./lib/errorlog').once(path.join(path.dirname(env.cfgFile), 'error.log'), `attention --refresh: ${(err && err.message) || err}`);
    return undefined;
  }
}

function attentionCommand(env, sub, args) {
  if (env.cfg.local) throw new CliError(2, 'project mode: brain attention needs a workspace (the vault outside the project)');
  const attention = require('./lib/attention');
  const feed = require('./lib/feed');
  const { name: ws, ctx } = workspaceCtx(env);
  const aenv = attentionEnv(env);
  const now = env.now || new Date();
  const turn = 'for' in env.flags ? str(env.flags.for) : null;
  if (turn !== null && !['user', 'agent'].includes(turn)) throw new CliError(2, 'bad --for: user or agent');
  const mine = (i) => !turn || i.for === turn;
  // checked even when only the cache is read: a broken block is reported where it is used
  config.attentionFor(env.cfg, ws);
  const brain = attention.brainCommand({ cli: aenv.cli, cfgFile: env.cfgFile, ws });
  const rewriteFeeds = () => attention.writeOutputs(aenv, ws, attention.withQuestions(attention.readCache(ctx.vault), ctx.vault, now, brain), now);
  switch (sub) {
    case 'snooze': {
      const id = requireArg(args[0], 'item id');
      let until;
      if (str(env.flags.until)) {
        until = parseYmd(str(env.flags.until));
        if (!until) throw new CliError(2, 'bad --until: use YYYY-MM-DD');
        if (until <= now) throw new CliError(2, '--until must be a date after today');
      } else until = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      const r = attention.snooze(ctx.vault, id, until);
      rewriteFeeds();
      return out(env, r, `snoozed ${id} until ${require('./lib/names').ymd(until)}`);
    }
    case 'done': {
      const r = attention.done(ctx.vault, requireArg(args[0], 'question id'));
      rewriteFeeds();
      return out(env, r, `answered: ${r.id}`);
    }
    case undefined: {
      const project = env.flags.project === undefined ? null : requireArg(str(env.flags.project), '--project <p>');
      if ('new-since' in env.flags) return attentionSince(env, ws, project, { attention, feed, brain, ctx, aenv, now, mine });
      let cache = env.flags.refresh || env.flags.remote ? null : attention.readCache(ctx.vault);
      if (!cache) cache = attention.refresh(aenv, ctx, ws, { remote: !!env.flags.remote });
      if (env.flags.quiet) return undefined;
      const f = feed.build(attention.withQuestions(cache, ctx.vault, now, brain), ws, now);
      f.items = f.items.filter(mine);
      const lines = f.items.map((i) => `- ${i.id} ${i.title}${i.detail ? ` — ${i.detail}` : ''}${i.severity === 'info' ? ' (info)' : ''}`);
      const whom = turn === 'agent' ? 'an agent' : turn === 'user' ? 'the user' : 'you';
      const head = f.items.length ? `waiting for ${whom}: ${plural(f.items.length, 'item')}` : `nothing waiting for ${whom}`;
      const net = f.remote.ok ? [] : [`remote: not checked${f.remote.reason ? ` (${f.remote.reason})` : ''}${f.remote.at ? `; last checked ${f.remote.at}` : ''}`];
      const tail = f.items.length ? ['brain attention snooze <id> [--until YYYY-MM-DD] hides one; a question leaves with brain attention done <id>'] : [];
      return out(env, f, [head, ...lines, ...net, ...tail].join('\n'));
    }
    default:
      throw new CliError(2, `unknown attention command: ${sub}`);
  }
}

// What entered the queue from a day on: from the cache as it is, nothing is computed or asked to the network unless told.
function attentionSince(env, ws, project, { attention, feed, brain, ctx, aenv, now, mine: turn }) {
  const day = str(env.flags['new-since']);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(day || '') && parseYmd(day);
  const { ymd } = require('./lib/names');
  // 2026-02-30 is no day, though Date makes one of it
  if (!from || ymd(from) !== day) throw new CliError(2, 'bad --new-since: use YYYY-MM-DD');
  const cache = env.flags.refresh || env.flags.remote ? attention.refresh(aenv, ctx, ws, { remote: !!env.flags.remote }) : attention.readCache(ctx.vault);
  const f = feed.build(attention.withQuestions(cache, ctx.vault, now, brain), ws, now);
  const mine = f.items.filter((i) => turn(i) && (!project || (i.project && i.project.toLowerCase() === projectName(project).toLowerCase())));
  const items = mine.filter((i) => Date.parse(i.firstSeen) >= from.getTime());
  const computedAt = cache && cache.at ? cache.at : null;
  const value = { ...f, since: day, project: project ? projectName(project) : null, computedAt, known: mine.length - items.length, items };
  const queue = !computedAt
    ? 'the queue was never computed here: brain attention --refresh'
    : `queue of ${ymd(new Date(computedAt)) === ymd(now) ? hhmmOf(computedAt, now) : `${hhmmOf(computedAt, now)}: nothing later is in it (brain attention --refresh)`}`;
  return out(env, value, [
    `new since ${day}${project ? ` in ${projectName(project)}` : ''}: ${plural(items.length, 'item')}${value.known ? `; ${value.known} already known` : ''}`,
    ...items.map((i) => `- ${i.id} ${i.title}${i.detail ? ` — ${i.detail}` : ''} (since ${ymd(new Date(i.firstSeen))})`),
    queue,
    `remote: ${f.remote.ok ? 'checked' : `not checked${f.remote.reason ? ` (${f.remote.reason})` : ''}`}${f.remote.at ? `, last ${hhmmOf(f.remote.at, now)}` : ''}`,
  ].join('\n'));
}

// HH:MM, with the date when it is not today
const hhmmOf = (iso, now = new Date()) => {
  const d = new Date(iso);
  const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return require('./lib/names').ymd(d) === require('./lib/names').ymd(now) ? t : `${require('./lib/names').ymd(d)} ${t}`;
};

// The text of --text-file: UTF-8 (a BOM dropped) or UTF-16 with its BOM (what Windows PowerShell writes); binary refused.
function readTextFile(file) {
  const buf = fs.readFileSync(file);
  let text;
  if (buf[0] === 0xff && buf[1] === 0xfe) text = buf.subarray(2).toString('utf16le');
  else if (buf[0] === 0xfe && buf[1] === 0xff) text = Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  else text = buf.toString('utf8').replace(/^﻿/, '');
  if (text.includes('\0')) throw new CliError(2, `--text-file: ${file} is not a text file (UTF-8 or UTF-16 with a BOM)`);
  return text;
}

// Small edits to one note (append, tick, verify) and claims on notes for agents working in parallel.
function cmdNote(env, sub, args) {
  const notes = require('./lib/notes');
  const claims = require('./lib/claims');
  const { ctx } = workspaceCtx(env);
  const { flags } = env;
  const now = env.now || new Date();
  ctx.now = now;
  const agent = ctx.agent || claims.MAIN;
  const name = () => requireArg(args[0], 'note name');
  switch (sub) {
    case 'add': {
      const r = tasks.addNote(ctx, { title: requireArg(args.join(' '), 'title'), project: cwdProject(env, ctx.ws), template: requireArg(str(flags.template), '--template <name> (a note of the vault template folder)') });
      return out(env, r, `note added: ${r.name} → ${rel(ctx, r.file)}`);
    }
    case 'append': {
      const section = requireArg(str(flags.section), '--section <heading>');
      let text = str(flags.text);
      if (str(flags['text-file'])) text = readTextFile(path.resolve(env.cwd, str(flags['text-file'])));
      requireArg(text, '--text <markdown> or --text-file <path>');
      const r = notes.append(ctx, name(), { section, text });
      return out(env, r, `appended to ${path.basename(r.file, '.md')}#${section}${r.created ? ' (new section)' : ''}`);
    }
    case 'status': {
      const r = notes.setStatus(ctx, name(), requireArg(args.slice(1).join(' '), 'state text'));
      return out(env, r, `state of ${path.basename(r.file, '.md')} replaced`);
    }
    case 'replace': {
      const old = requireArg(str(flags.old), '--old "<text>"');
      const text = typeof flags.new === 'string' ? flags.new : requireArg(undefined, '--new "<text>" (--new= takes the old one away)');
      if (args.length > 1) throw new CliError(2, `text outside a flag, nothing written: "${args.slice(1).join(' ')}" — put the name and each value in quotes`);
      const r = notes.replace(ctx, name(), old, text);
      return out(env, r, `replaced in ${path.basename(r.file, '.md')}, line ${r.line}`);
    }
    case 'tick': {
      const r = notes.tick(ctx, name(), requireArg(args.slice(1).join(' '), 'checkbox text'), { section: str(flags.section) });
      return out(env, r, `ticked: ${r.line.trim()}`);
    }
    case 'verify': {
      const proof = requireArg(str(flags.proof), '--proof <proof>');
      const r = notes.verify(ctx, name(), requireArg(args.slice(1).join(' '), 'line text'), { proof });
      return out(env, r, `verified: ${r.line.trim()}`);
    }
    case 'claim': {
      const file = notes.resolve(ctx, name());
      const minutes = Number(str(flags.minutes) || claims.DEFAULT_MINUTES);
      if (!(minutes > 0 && minutes <= 10080)) throw new CliError(2, 'bad --minutes: from 1 to 10080 (a week)');
      const c = claims.claim(ctx.vault, file, agent, { minutes, now, session: ctx.sid && require('./lib/daily').shortId(ctx.sid) });
      return out(env, c, `claimed ${c.file} for ${c.agent} until ${hhmmOf(c.until, now)}`);
    }
    case 'release': {
      const file = notes.resolve(ctx, name());
      const done = claims.release(ctx.vault, file, agent, now);
      return out(env, { released: done }, done ? `released ${rel(ctx, file)}` : `not claimed: ${rel(ctx, file)}`);
    }
    case 'claims': {
      const all = claims.list(ctx.vault, now);
      return out(env, all, all.length ? all.map((c) => `- ${c.file} — ${c.agent} until ${hhmmOf(c.until, now)}`).join('\n') : 'no claims');
    }
    default:
      throw new CliError(2, `unknown note command: ${sub}`);
  }
}

// Who holds a resource: the --agent given, else this session, else main.
function holderOf(env) {
  const { sid } = sessionOf(env.flags);
  return str(env.flags.agent) || (sid ? require('./lib/daily').markerOf(sid) : 'main');
}

// Claims on shared resources (a build machine, an upload, a test device), seen by every session of the workspace.
function cmdResources(env, cmd, args) {
  const resources = require('./lib/resources');
  const { ctx } = workspaceCtx(env);
  const now = env.now || new Date();
  const holder = holderOf(env);
  const names = () => {
    if (!args.length) throw new CliError(2, `missing resource name: brain ${cmd} <resource> [<resource>…]`);
    return args;
  };
  switch (cmd) {
    case 'claim': {
      let until;
      try {
        until = resources.parseUntil(env.flags.until, now);
      } catch {
        throw new CliError(2, 'bad --until: done, HH:MM, <n>m or <n>h (at most 24h)');
      }
      const r = resources.claim(ctx.vault, names(), holder, { now, until, note: str(env.flags.note) || null });
      return out(env, r, r.map((c) => `claimed ${c.name} for ${c.holder} until ${c.until ? resources.whenOf(c.until, now) : 'done'}`).join('\n'));
    }
    case 'release': {
      const r = resources.release(ctx.vault, names(), holder, { now, force: !!env.flags.force });
      return out(env, { released: r }, r.length ? `released ${r.join(', ')}` : 'nothing held under those names');
    }
    default: {
      const all = resources.list(ctx.vault, now);
      const notes = require('./lib/claims').list(ctx.vault, now);
      const lines = all.map((c) => `- ${c.name} — ${c.holder} since ${resources.whenOf(c.since, now)}, until ${c.until ? resources.whenOf(c.until, now) : 'done'}${c.note ? `: ${c.note}` : ''}`);
      if (notes.length) lines.push('notes:', ...notes.map((c) => `- ${c.file} — ${c.agent} until ${hhmmOf(c.until, now)}`));
      return out(env, { resources: all, notes }, lines.join('\n') || 'no claims');
    }
  }
}

// Steps of this session (build, upload, test run…), to see later where the time went.
function cmdStep(env, sub, args) {
  const steps = require('./lib/steps');
  const { sid } = sessionOf(env.flags);
  if (!sid) throw new CliError(2, `step ${sub} needs --session <id>`);
  const { ctx } = workspaceCtx(env);
  const now = env.now || new Date();
  const session = require('./lib/daily').shortId(sid);
  const ended = (s) => (s.end ? `ended: ${s.name} (${steps.fmt(new Date(s.end) - new Date(s.start))})` : `not ended: ${s.name} (left open over 12 hours, its time is not counted)`);
  if (sub === 'start') {
    const r = steps.start(ctx.vault, { session, name: requireArg(args.join(' ').trim(), 'step name'), now });
    return out(env, r, [r.ended && ended(r.ended), `step started: ${r.started.name} (${steps.hhmm(now)})`].filter(Boolean).join('\n'));
  }
  const r = steps.end(ctx.vault, { session, now });
  return out(env, { ended: r }, r ? ended(r) : 'no step running');
}

function cmdTimeline(env) {
  const steps = require('./lib/steps');
  const { ctx } = workspaceCtx(env);
  const now = env.now || new Date();
  let from;
  try {
    from = steps.parseSince(str(env.flags.since), now);
  } catch {
    throw new CliError(2, 'bad --since: YYYY-MM-DD, <n>m, <n>h or <n>d');
  }
  const { sid } = sessionOf(env.flags);
  const all = !!env.flags.all || !sid;
  const session = sid && require('./lib/daily').shortId(sid);
  const entries = steps.read(ctx.vault).filter((s) => all || s.session === session);
  const markers = all ? [] : steps.checkpointMarks(ctx.vault, session, from, now);
  const tl = steps.timeline(entries, { from, now, markers, gaps: !all });
  const title = `timeline since ${require('./lib/names').ymd(from)} ${steps.hhmm(from)} (${all ? 'all sessions' : 'this session'})`;
  return out(env, { from: from.toISOString(), rows: tl.rows, totals: tl.totals }, steps.text(tl, { title, sessions: all }));
}

// Where each lesson goes: possible duplicates and the destinations that exist for the cwd, who is on them now. No lesson is written.
function cmdDistil(env, args) {
  const lessons = require('./lib/lessons');
  const { name: ws, ctx } = workspaceCtx(env);
  const file = str(env.flags['text-file']);
  const home = env.home || require('node:os').homedir();
  noSwallowedFlag(env.flags);
  if (env.flags.reports) {
    if (file || args.length) throw new CliError(2, 'brain distil --reports takes no lesson');
    const r = require('./lib/papers').toDistil(ctx, { project: str(env.flags.project), targets: config.distilTargetsFor(env.cfg, ws), cwd: env.cwd });
    const lines = r.groups.flatMap((g) => [`${g.dest || 'no destination'}: ${g.lines.length}`, ...g.lines.map((l) => `- ${l.lesson} (${l.report})${l.similar ? ` — similar in ${l.similar.at}: "${l.similar.text}"` : ''}`)]);
    if (r.groups.length) lines.push('write each where it belongs, then tick it: brain report mark "<report>" "<line>"');
    if (r.closable.length) lines.push(`nothing left to distil, can be closed: ${r.closable.join(', ')} — brain report mark "<report>"`);
    return out(env, r, lines.join('\n') || 'no reports to distil');
  }
  if (['target', 'path', 'when', 'forget', 'all'].some((k) => k in env.flags)) {
    if (file || args.length) throw new CliError(2, 'a destination and a lesson are two commands: brain distil --target <name> --path <folder> --when "<lessons>", then brain distil "<lesson>"');
    return distilTarget(env, ws, home);
  }
  const list = file
    ? readTextFile(path.resolve(env.cwd, file)).split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim()).filter(Boolean)
    : [requireArg(args.join(' ').trim(), 'lesson text (or --text-file with one lesson per line)')];
  const now = env.now || new Date();
  const dest = lessons.destinations({ cwd: env.cwd, home, vault: ctx.vault, project: cwdProject(env, ws), targets: config.distilTargetsFor(env.cfg, ws) });
  const files = [...new Set([...dest.repo, ...dest.memory, ...dest.machine, ...dest.targets.flatMap((t) => lessons.targetFiles(t.path))])];
  let asked = [];
  try {
    asked = lessons.others(ctx.vault, list, holderOf(env), now);
  } catch {
    // a busy or read-only vault: the answer comes without the other sessions' lessons
  }
  const held = heldDestinations(env, ctx, dest, now);
  const res = list.map((lesson, i) => ({ lesson, duplicates: lessons.duplicates(lesson, { vault: ctx.vault, files }), asked: asked[i] || [] }));
  return out(env, { lessons: res, destinations: dest, held }, res.map((r) => lessons.text(r.lesson, r.duplicates, dest, { asked: r.asked, held, now })).join('\n\n'));
}

// The destinations another agent holds: a claimed vault note, or a claimed resource with the name of the destination.
function heldDestinations(env, ctx, dest, now) {
  const resources = require('./lib/resources');
  const claims = require('./lib/claims');
  const me = (ctx.agent || claims.MAIN).toLowerCase();
  const all = [...dest.repo, ...dest.memory, ...dest.machine, ...dest.targets.map((t) => t.path)];
  const names = new Set([...all, ...all.map((f) => path.basename(f)), ...dest.targets.map((t) => t.name)].filter((n) => n !== 'SKILL.md').map((n) => n.replace(/\\/g, '/').toLowerCase()));
  return [
    ...claims.list(ctx.vault, now).filter((c) => dest.vault.includes(c.file) && String(c.agent).toLowerCase() !== me).map((c) => `${c.file} — ${c.agent} until ${hhmmOf(c.until, now)}`),
    ...resources.others(ctx.vault, holderOf(env), now).filter((c) => names.has(c.name.replace(/\\/g, '/').toLowerCase())).map((c) => resources.describe(c, now)),
  ];
}

// A destination of the user's (the source of a plugin, a folder of skills), for this workspace or for all of them.
function distilTarget(env, ws, home) {
  const { cfg, flags } = env;
  if (Array.isArray(flags.target)) throw new CliError(2, 'one --target at a time');
  // project mode has one workspace: its own
  const all = !!flags.all && !cfg.local;
  const list = (ts) => (ts.length ? ts.map((t) => `- ${t.name}${t.when ? ` (${t.when})` : ''}: ${t.path}`).join('\n') : 'no destinations of yours');
  if (flags.target === undefined || flags.target === true) {
    if (['path', 'when', 'forget', 'all'].some((k) => k in flags)) throw new CliError(2, 'missing --target <name>');
    const ts = config.distilTargetsFor(cfg, ws);
    return out(env, ts, list(ts));
  }
  const name = requireArg((str(flags.target) || '').trim(), '--target <name>');
  const holder = all ? cfg : cfg.workspaces[ws];
  const own = Array.isArray(holder.distilTargets) ? holder.distilTargets : [];
  const same = (t) => t && String(t.name).toLowerCase() === name.toLowerCase();
  const old = own.find(same);
  if (flags.forget) {
    if (!old) throw new CliError(2, `no destination ${name}${all ? ' for every workspace' : ' in this workspace (--all for one of every workspace)'}`);
    holder.distilTargets = own.filter((t) => !same(t));
    config.saveConfig(cfg, env.cfgFile);
    return out(env, { forgotten: name }, `destination removed: ${name}`);
  }
  const where = str(flags.path) ? path.resolve(env.cwd, str(flags.path)) : old && old.path;
  requireArg(where, '--path <folder or file>');
  if (!fs.existsSync(where)) throw new CliError(2, `no such folder or file: ${where}`);
  if (require('./lib/lessons').isPluginCopy(where, home)) throw new CliError(2, `${where} is an installed copy, replaced at the next update: give the folder of the source`);
  const t = { name: old ? old.name : name, path: where, when: flags.when === '' ? '' : str(flags.when) || (old && old.when) || '' };
  holder.distilTargets = old ? own.map((x) => (same(x) ? t : x)) : [...own, t];
  config.saveConfig(cfg, env.cfgFile);
  return out(env, t, `destination saved${all ? ' for every workspace' : ''}: ${t.name} → ${t.path}`);
}

// Mutating commands run under the vault lock (another session may be writing the same files). What they write goes on
// the session's list of files, which `commit` reads (`track`: false for the ones that only read, or do it themselves).
function locked(env, fn, { track = !READS.has(env.sub) } = {}) {
  let v = null;
  let sid;
  try {
    ({ vault: v, sid } = workspaceCtx(env).ctx);
  } catch {
    return fn();
  }
  return require('./lib/lock').withLock(v, () => {
    const lost = lostOnes(v);
    if (lost.length) env.stderr.write(`a command that died was writing a note that says something else now; its text is kept a month in the vault: ${lost.join(', ')}\n`);
    if (!sid || !track || env.readOnly) return fn();
    const w = writes.during(v, fn);
    try {
      state.recordFiles(v, sid, w.files, env.now || new Date());
    } catch (e) {
      // the first error is the one that tells
      throw w.error || e;
    }
    if (w.error) throw w.error;
    return w.value;
  });
}

// Any note by name (task, issue, feature, hub, loose note), one section at a time.
function cmdShow(env, args) {
  const { ctx } = workspaceCtx(env);
  const max = Number(str(env.flags['max-chars']) || 4000);
  const text = tasks.showItem(ctx, requireArg(args.join(' '), 'name'), { section: str(env.flags.section), maxChars: max > 0 ? max : 4000 });
  return out(env, { text }, text);
}

// One card to go back to, with what is tied to it.
function cmdResume(env, args) {
  const { ctx } = workspaceCtx(env);
  const { flags } = env;
  const max = 'max-chars' in flags ? Number(str(flags['max-chars'])) : 1800;
  if (!(max >= 400)) throw new CliError(2, 'bad --max-chars: a number, at least 400');
  if ('project' in flags) requireArg(str(flags.project), '--project <p>');
  const resume = require('./lib/resume');
  const v = resume.build(ctx, requireArg(args.join(' '), 'card name'), { project: str(flags.project), now: env.now || new Date() });
  return out(env, v, resume.text(v, max));
}

function cmdSearch(env, args) {
  const { ctx } = workspaceCtx(env);
  const { flags } = env;
  const hits = require('./lib/retrieve').search(ctx, requireArg(args.join(' '), 'search text'), {
    project: str(flags.project), type: str(flags.type), limit: Number(str(flags.limit) || 10), archive: !!flags.archive, explain: !!flags.explain,
  });
  const line = (h) => `- ${h.name} (${h.path})${h.heading ? ` § ${h.heading}` : ''} — ${h.snippet}`;
  const why = (h) => `  in the ${h.matchedIn}${h.line ? `, line ${h.line}` : ''}: ${h.terms.join(', ')}${h.spread ? `; the excerpt holds only part of the search, the rest is elsewhere in the note: ${h.missing.join(', ')}` : ''}${h.show ? ` → ${h.show}` : ''}`;
  return out(env, hits, hits.length ? hits.flatMap((h) => (flags.explain ? [line(h), why(h)] : [line(h)])).join('\n') : 'no results');
}

// `workspaces.<name>.notices`: what the reports leave out. { skipOrphans: ['<vault folder>'], repos: false }
function noticesOf(cfg, name) {
  const n = (cfg.workspaces[name] || {}).notices || {};
  return { skipOrphans: Array.isArray(n.skipOrphans) ? n.skipOrphans.filter((d) => typeof d === 'string') : [], repos: n.repos !== false };
}

function cmdStatus(env) {
  if (env.flags.explain) {
    const where = require('./lib/where');
    const w = where.explain(env, chosen(env));
    return out(env, w, where.lines(w).join('\n'));
  }
  const { name, ctx } = workspaceCtx(env);
  const items = tasks.listItems(ctx, {});
  const count = (s) => items.filter((i) => i.status === s).length;
  const bugs = items.filter((i) => i.kind === 'issue' && i.status !== 'completed' && i.status !== 'discarded').length;
  const openIdeas = require('./lib/ideas').listIdeas(ctx, { open: true, limit: 0 }).length;
  const s = { workspace: name, vault: ctx.vault, language: ctx.lang, git: vault.gitModeFor(env.cfg, name), todo: count('todo'), inProgress: count('in-progress'), completed: count('completed'), bugs, ideas: openIdeas };
  const lines = [`workspace ${name} → ${ctx.vault} (${ctx.lang}, git ${s.git})`, `ToDo ${s.todo} · In Progress ${s.inProgress} · Completed ${s.completed} · open bugs ${bugs} · open ideas ${openIdeas}`];
  if (!env.cfg.local) {
    s.repos = require('./lib/repos').quickCheck(env.cfg, name, ctx.vault);
    if (noticesOf(env.cfg, name).repos && (s.repos.withoutHub || s.repos.orphans)) lines.push(`repos: ${s.repos.withoutHub} without hub · ${s.repos.orphans} hubs without their repo folder → brain bootstrap --dry-run`);
  }
  s.missingPlugins = require('./lib/plugins').missing(ctx.vault);
  if (s.missingPlugins.length) lines.push(`plugins: missing ${s.missingPlugins.join(', ')} → brain plugins`);
  return out(env, s, lines.join('\n'));
}

// Codex runs the agent's commands in a sandbox that may not reach the config folder or the vault.
function notWritable(e) {
  if (!e || !['EPERM', 'EACCES', 'EROFS'].includes(e.code) || !e.path) return null;
  return new CliError(8, `cannot write ${e.path} (the agent's sandbox may not reach it): approve this command to run outside the sandbox, add its folder to writable_roots in ~/.codex/config.toml, keep the configuration in the folder (brain init --config-here, only if the user chooses it), or use project mode (brain init --here) to keep everything inside the folder`);
}

const ERRORS = {
  'graph-lost': (e) => new CliError(2, `the build of ${e.project} cannot be read: make it again with brain graph build --project ${e.project}`),
  'no-graph': (e) => new CliError(2, `no graph built for ${e.project}: brain graph build --project ${e.project}`),
  'no-earlier-graph': (e) => new CliError(2, `nothing to compare with${e.ref ? ` at ${e.ref}` : ': only one build is kept'}${e.commits.length ? `; builds of commits: ${e.commits.join(', ')}` : ''}`),
  'graph-reader': (e) => new CliError(2, `the graph reader failed: ${e.why}`),
  'graph-format': (e) => new CliError(2, `the graph reader did not print a graph: ${e.why}`),
  'no-node': (e) => new CliError(2, `no node "${e.query}"${e.near.length ? ` — the closest: ${e.near.join(', ')}` : ''}`),
  'many-nodes': (e) => new CliError(2, `several nodes match "${e.query}": ${e.nodes.join(', ')}${e.more ? `, +${e.more}` : ''}`),
  'bad-link': (e) => new CliError(2, `bad --link "${e.text}": "<node> -> <node>"`),
  'no-paper': (e) => new CliError(2, `no ${e.kind} named "${e.name}"${e.names.length ? `; waiting: ${e.names.join(', ')}` : ''}`),
  'card-closed': (e) => new CliError(2, `${e.name} is ${e.status}${e.at ? ` since ${e.at}` : ''}: to work on it again, first brain ${e.kind} move "${e.name}" in-progress`),
  'other-project': (e) => new CliError(2, `${e.name} is a card of ${e.project ? `project ${e.project}` : 'no project'}, not of ${e.asked}`),
  'handoff-taken': (e, now) => new CliError(9, `accepted by session ${e.session} on ${e.since}, last sign of life ${hhmmOf(e.seen, now)}: ${e.name} — nothing changed; pick another, or ask the user (--force takes it anyway)`),
  'handoff-done': (e) => new CliError(2, `${e.name} is answered already: brain show "${e.name}"`),
  'handoff-open': (e) => new CliError(2, `nobody has accepted ${e.name}`),
  'which-target': (e) => new CliError(2, `published in several places, say which with --target: ${e.targets.join(', ')}`),
  'card-taken': (e, now) => new CliError(9, `taken by session ${require('./lib/daily').shortId(e.session)} since ${hhmmOf(e.since, now)}, last sign of life ${hhmmOf(e.seen, now)} — pick another card, or ask the user (--force takes it anyway)`),
  'no-template': (e) => new CliError(2, `no template "${e.name}"${e.dir ? ` in ${e.dir}/` : ' (the template folder set in Obsidian is outside the vault)'}${e.names.length ? `; there: ${e.names.join(', ')}` : ''}`),
  'entry-open': (e) => new CliError(6, `already there since ${e.date}: #${e.n} ${e.text}`),
  'no-entry': (e) => new CliError(2, `nothing open matches "${e.query}"${e.open.length ? `; open: ${e.open.join('; ')}` : ''}`),
  'launcher-taken': (e) => new CliError(2, `not written, another command is there: ${e.files.join(', ')} — give another folder of your PATH`),
  'private-note': (e) => new CliError(2, `${path.basename(e.file)} is a private note: the brain leaves it to the user, no card and no command changes it`),
  'bad-live': (e) => new CliError(2, `bad "${e.text}": <component>@<version>, without spaces`),
  'bad-sha': (e) => new CliError(2, `--commit "${e.sha}" is no sha (7 characters or more)`),
  'bad-range': (e) => new CliError(2, `bad "${e.text}": <n> or <from>-<to>`),
  'bad-series': (e) => new CliError(2, `bad series "${e.series}": a name`),
  'no-series': (e) => new CliError(2, `no series "${e.series}"${e.known.length ? `; there are: ${e.known.join(', ')}` : ''} — to begin one, say first which numbers are in use: brain number take "${e.series}" <from>-<to> --for "already in use"`),
  'no-range': (e) => new CliError(2, `${e.series} ${e.range} is no entry; taken: ${e.taken.slice(-10).join(', ')}`),
  'number-taken': (e) => new CliError(9, `${e.series} ${e.range} is taken since ${e.date}${e.session ? ` by session ${e.session}` : ''}, for ${e.use || '?'} — next free: ${e.next}`),
  'no-text': (e) => new CliError(2, `not there (outside the frontmatter and the generated parts), nothing written: "${e.query}"`),
  'many-texts': (e) => new CliError(2, `there ${e.n} times, nothing written: "${e.query}" — give more of the text around it`),
  'keep-out-unreadable': (e) => new CliError(5, `${e.file} cannot be read: nothing is let through until it is fixed`),
  'not-live': (e) => new CliError(2, `"${e.component}" is not live${e.names.length ? `: there is ${e.names.join(', ')}` : ''}`),
  'live-projects': (e) => new CliError(2, `"${e.component}" is live in ${e.projects.join(', ')}: say which with --project <p>`),
  'not-utf8': (e) => new CliError(2, `${e.file} is not UTF-8: writing it would spoil its accented letters; save it as UTF-8 first (nothing written)`),
  'keep-out-gone': (e) => new CliError(5, `this vault has words to keep out, and their list is not in ${e.file} any more: nothing is let through until it is back, or its words are added again (brain keep-out add "<words>")`),
  'keep-out-star': (e) => new CliError(2, `"${e.word}": a * goes only at the end ("abc*" finds what begins with abc)`),
  'number-unread': (e) => new CliError(2, `a line of the numbers note cannot be read, and may hold a number of ${e.series}: "${e.line}" — write it as "- YYYY-MM-DD — ${e.series} 1-10 · for: what", or tick it`),
  'keep-out-short': (e) => new CliError(2, `"${e.word}" is too short: two letters or more`),
  'keep-out-none': (e) => new CliError(2, `not in the list: "${e.word}"`),
  'keep-out-no-repo': (e) => new CliError(2, `no git repo in ${e.dir}`),
  'keep-out-no-ref': (e) => new CliError(2, `no commit ${e.ref}`),
  'name-taken': (e) => new CliError(6, `name taken: ${e.file}`),
  'not-found': (e) => new CliError(2, `not found${e.query ? `: "${e.query}"${e.near && e.near.length ? ` — the closest: ${e.near.map((n) => `"${n}"`).join(', ')}` : ''}` : ''}`),
  'question-open': (e) => new CliError(6, `already open since ${e.date} for ${e.to}: ${e.text}`),
  'not-an-item': () => new CliError(2, 'not a task or issue, and no card on a board'),
  claimed: (e, now) => new CliError(9, `claimed by ${e.by} until ${hhmmOf(e.until, now)}: ${e.file} — wait, or ask the agent that holds it to release it`),
  protected: () => new CliError(2, 'refused: generated files, boards, Home.md and the archive are not edited by note commands'),
  'no-match': (e) => new CliError(2, `no ${e.open && e.open.length ? 'open checkbox' : 'line'} matches "${e.query}"${e.open && e.open.length ? `; open: ${e.open.join('; ')}` : ''}`),
  ambiguous: (e) => new CliError(2, `several lines match "${e.query}": ${e.matches.join('; ')} — give more of the text`),
  'checkpoint-lost': (e) => new CliError(2, `nothing saved: ${e.fields.join(', ')} did not read back as written in this session's section of ${path.basename(e.file)} (its line is missing, or the text holds a mark of the section)`),
  'plan-stale': (e) => new CliError(7, e.unlisted ? `nothing written: there is a file ${path.basename(e.file)} already, which no list shows; rename one of the two` : `nothing written: ${path.basename(e.file)} keeps changing while the boards are read, retry in a moment`),
  'no-section': (e) => new CliError(2, `no section "${e.section}"`),
  'bad-sha': (e) => new CliError(2, `bad commit "${e.sha}": 7 to 40 hex characters`),
  'ambiguous-note': (e) => new CliError(2, `several notes have that name: ${e.files.join(', ')} — give the vault-relative path`),
  'left-unreadable': () => new CliError(2, 'nothing written: a code block in the card is not closed, and what is left to prove would be lost inside it; close it, then run it again'),
  'card-only-flags': () => new CliError(2, '--commit, --reason and --left are for tasks and issues; this card belongs to another kind of note'),
  'list-name-taken': (e) => new CliError(2, `${e.file} is a note of its own, not this list: nothing written — rename it, or make a note in 10_Notes with type: ${e.kind} in its frontmatter and any name`),
  'questions-file-taken': (e) => new CliError(2, `${e.file} exists and is not a questions note: rename it, or add type: questions and to: <group> to its frontmatter`),
  'todo-not-found': (e) => new CliError(2, `--todo: no note named "${e.note}"`),
  'bad-stage': () => new CliError(2, 'bad stage: written | built | tested | live'),
  'bad-destination': (e) => new CliError(2, `bad destination "${e.said}": <component>@<environment>, such as api@staging`),
  'one-destination': () => new CliError(2, 'at least two destinations: with one, brain task stage is enough'),
  'bad-revision': () => new CliError(2, 'bad --revision: one word, without brackets'),
  'no-destinations': (e) => new CliError(2, `${e.name} has one stage for the whole card; when its work goes to several places: brain task destinations "${e.name}" <component>@<environment> <component>@<environment>`),
  'which-destination': (e) => new CliError(2, `${e.name}: say which with --component and --env, one of ${(e.fits.length ? e.fits : e.all).join(', ')}`),
  'stage-needs-proof': (e) => new CliError(2, `${e.stage} needs --proof "<what shows it>": a test run, a screenshot, who tried it`),
  'facts-too-long': (e) => new CliError(2, `facts too long: ${e.length} characters, at most ${e.max}; keep only what cannot be found again`),
  'bad-status': () => new CliError(2, 'bad status: use todo | in-progress | completed | discarded'),
  'bad-kind': () => new CliError(2, 'bad kind'),
  'empty-title': () => new CliError(2, 'empty title'),
  'invalid-workspace-name': () => new CliError(2, 'invalid workspace name: letters, digits, - and _'),
  'invalid-secret-key': () => new CliError(2, 'invalid secret key: use UPPER_SNAKE_CASE'),
  'reserved-name': () => new CliError(2, 'reserved or empty project name'),
  'unknown-project': (e) => new CliError(2, `unknown project: ${e.project}`),
  'no-hub': (e) => new CliError(2, `no hub for project ${e.project}: brain project add ${e.project}`),
  'no-playbook': (e) => new CliError(2, `no playbook named ${e.name} in 10_Notes/ (a note with type: playbook)`),
  'bad-waive': (e) => new CliError(2, `cannot waive ${e.entry}: use a check id, id@unit or "[[Playbook]]"`),
  'bad-relation': () => new CliError(2, 'a relation links two different projects: --depends-on | --used-by | --source-of | --built-from | --related'),
  'already-split': () => new CliError(2, 'project already split'),
  'not-split': () => new CliError(2, 'project is not split'),
  'vault-overlap': (e) => new CliError(2, `vault overlaps workspace ${e.other}: each workspace needs its own folder`),
  'vault-locked': () => new CliError(7, 'vault busy: another session is writing it, retry in a moment'),
  'multiline-secret': () => new CliError(2, 'secret values must be one line: encode multi-line values (for example base64)'),
  'bad-community-plugins': () => new CliError(2, 'cannot read .obsidian/community-plugins.json of the vault (not a JSON list): fix or remove it, nothing was changed'),
  'invalid-public-board': (e) => new CliError(2, `invalid public board settings for workspace ${e.ws}: ${e.detail} (brain board setup)`),
  'public-secret': (e) => new CliError(5, `nothing written, these cards look like they hold a secret: ${e.cards.join('; ')} — take it out, or tag the card #internal`),
  'public-page-taken': (e) => new CliError(2, `${e.slug} holds the page of ${e.project || 'every project'}: one address, one page (use the right --project or --all, or publish a new page)`),
  'bad-state': (e) => new CliError(2, `state not changed: ${e.why}`),
  'no-public-page': () => new CliError(2, 'no page made yet for this project: brain board html first (same --project or --all)'),
  'invalid-config': () => new CliError(2, `invalid config file: ${config.configPath()}`),
  'invalid-attention': (e) => new CliError(2, `invalid attention block for workspace ${e.ws}: ${e.detail}`),
  'unknown-item': (e) => new CliError(2, `no item ${e.id} in the queue: brain attention lists them`),
  'not-a-question': (e) => new CliError(2, `attention done is only for questions: a ${e.kind} item leaves the queue once it is solved; snooze it instead`),
  'resource-claimed': (e, now) => new CliError(9, `${e.name} is held by ${e.holder} since ${hhmmOf(e.since, now)}${e.note ? ` (${e.note})` : ''} — wait, or ask that session or the user to release it`),
  'empty-question': () => new CliError(2, 'empty question'),
  'bad-question-status': () => new CliError(2, 'bad --status: answered | superseded | changes-released'),
  'no-questions': (e) => new CliError(2, `no open questions for ${e.to}`),
};

const USAGE = 'usage: brain <init|attach|detach|task|issue|feature|idea|board|note|question|report|hand-off|switch|rule|graph|sessions|launcher|audit|claim|release|claims|live|number|keep-out|wrap|step|timeline|distil|checkpoint|attention|context|show|resume|search|project|postmortem|workspace|secret|plugins|health|check|recap|index|commit|status|adopt> …';

async function main(argv, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const cwd = io.cwd || process.cwd();
  const { flags, pos } = parseArgs(argv);
  // Codex has no session substitution in skills: its shell exposes the thread id instead
  // and Claude Code gives its own to every command it runs
  const hostSid = io.env && (io.env.CODEX_THREAD_ID || io.env.CODEX_SESSION_ID || io.env.CLAUDE_CODE_SESSION_ID);
  if (!sessionOf(flags).sid && hostSid) flags.session = hostSid;
  const globalFile = config.configPath(io.env);
  const cfgFile = str(flags.config) || locate(cwd, { globalFile }) || globalFile;
  try {
    const cfg = config.loadConfig(cfgFile);
    // home, run (external commands) and now are injected by tests; the real ones otherwise
    const env = { cfg, cfgFile, globalFile, vars: io.env || {}, flags, cwd, stdout, stderr, fetch: io.fetch || globalThis.fetch, home: io.home, run: io.run, now: io.now, locale: io.locale };
    const [cmd, sub, ...rest] = pos;
    env.sub = sub;
    env.readOnly = !!((flags['dry-run'] && (cmd === 'commit' || sub === 'sync')) || (cmd === 'index' && flags.plan) || cmd === 'resume' || cmd === 'wrap' || (cmd === 'graph' && sub === 'impact') || (cmd === 'board' && sub === 'diff') || (cmd === 'health' && flags.visibility) || (cmd === 'search' && flags.explain) || (cmd === 'attention' && 'new-since' in flags && !flags.refresh && !flags.remote));
    const args = [sub, ...rest].filter((x) => x !== undefined);
    // help runs nothing: `brain help`, `brain <cmd> [<sub>] --help|-h`
    if (cmd === 'help' || flags.help) {
      stdout.write((cmd === 'help' || !cmd ? usage.commandList() : usage.helpFor(cmd, sub)) + '\n');
      return 0;
    }
    // a group needs a known subcommand (attention alone lists the queue)
    if (usage.GROUPS[cmd] && !(['attention', 'live'].includes(cmd) && sub === undefined) && !usage.GROUPS[cmd].includes(sub)) {
      throw new CliError(2, `${sub === undefined ? `brain ${cmd} needs a subcommand` : `unknown ${cmd} command: ${sub}`}\n${usage.subcommandList(cmd)}`);
    }
    try {
      usage.checkFlags(cmd, sub, flags);
    } catch (e) {
      if (e instanceof usage.UsageError) throw new CliError(2, e.message);
      throw e;
    }
    if (cfg.local && (cmd === 'workspace' || cmd === 'adopt')) throw new CliError(2, 'project mode: this folder has its own brain; workspaces live in the global config (run the command outside this folder)');
    switch (cmd) {
      case 'task':
      case 'issue':
      case 'feature':
        locked(env, () => cmdItems(env, cmd, sub, rest));
        break;
      case 'init':
        cmdInit(env, args);
        break;
      case 'attach':
        cmdAttach(env, args);
        break;
      case 'detach':
        cmdDetach(env);
        break;
      case 'workspace':
        cmdWorkspace(env, sub, rest);
        break;
      case 'secret':
        locked(env, () => cmdSecret(env, sub, rest));
        break;
      case 'idea':
        locked(env, () => cmdIdea(env, sub, rest));
        break;
      case 'board':
        locked(env, () => cmdBoard(env, sub));
        break;
      case 'project':
        locked(env, () => cmdProject(env, sub, rest));
        break;
      case 'postmortem':
        locked(env, () => cmdPostmortem(env, sub, rest));
        break;
      case 'bootstrap':
        locked(env, () => cmdBootstrap(env));
        break;
      case 'plugins':
        await cmdPlugins(env, args);
        break;
      case 'recap':
        cmdRecap(env);
        break;
      case 'health':
        locked(env, () => cmdHealth(env), { track: !!flags.fix });
        break;
      case 'check':
        cmdCheck(env, args);
        break;
      case 'adopt':
        cmdAdopt(env, args);
        break;
      case 'context':
        cmdContext(env);
        break;
      case 'show':
        cmdShow(env, args);
        break;
      case 'resume':
        cmdResume(env, args);
        break;
      case 'wrap':
        cmdWrap(env, args);
        break;
      case 'live':
        locked(env, () => cmdLive(env, sub, rest), { track: sub === 'add' || sub === 'off' });
        break;
      case 'number':
        locked(env, () => cmdNumber(env, sub, rest));
        break;
      case 'keep-out': {
        const code = cmdKeepOut(env, sub, rest);
        if (code) return code;
        break;
      }
      case 'search':
        cmdSearch(env, args);
        break;
      case 'index':
        locked(env, () => cmdIndex(env));
        break;
      case 'commit':
        locked(env, () => cmdCommit(env, args), { track: false });
        break;
      case 'checkpoint':
        cmdCheckpoint(env, args);
        break;
      case 'question':
        locked(env, () => cmdQuestion(env, sub, rest));
        break;
      case 'audit':
        cmdAudit(env);
        break;
      case 'report':
        locked(env, () => cmdReport(env, sub, rest));
        break;
      case 'hand-off':
        locked(env, () => cmdHandoff(env, sub, rest));
        break;
      case 'switch':
      case 'rule':
        locked(env, () => cmdRegister(env, cmd === 'rule' ? 'rules' : 'switches', sub, rest));
        break;
      case 'graph':
        cmdGraph(env, sub, rest);
        break;
      case 'sessions':
        cmdSessions(env);
        break;
      case 'launcher':
        cmdLauncher(env, args);
        break;
      case 'note':
        locked(env, () => cmdNote(env, sub, rest));
        break;
      case 'attention':
        cmdAttention(env, sub, rest);
        break;
      case 'distil':
        cmdDistil(env, args);
        break;
      case 'step':
        cmdStep(env, sub, rest);
        break;
      case 'timeline':
        cmdTimeline(env);
        break;
      case 'claim':
      case 'release':
      case 'claims':
        cmdResources(env, cmd, args);
        break;
      case 'status':
      case undefined:
        cmdStatus(env);
        break;
      default:
        throw new CliError(2, USAGE);
    }
    return 0;
  } catch (e) {
    const err = e instanceof CliError ? e : ERRORS[e.message] ? ERRORS[e.message](e, io.now) : /^scan-failed/.test(e.message) ? new CliError(5, `${e.message} — cannot scan for secrets, nothing committed`) : notWritable(e);
    if (!err) {
      stderr.write(`error: ${e.message}\n`);
      return 1;
    }
    stderr.write(err.message + '\n');
    return err.code;
  }
}

if (require.main === module) {
  main(process.argv.slice(2), { env: process.env }).then((code) => {
    process.exitCode = code;
  });
}

module.exports = { main, parseArgs, CliError, workspaceCtx, defaultName, initPlan, USAGE };
