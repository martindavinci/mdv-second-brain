#!/usr/bin/env node
'use strict';
// Hook entry: session-start | prompt | post-tool | stop. Never throws, always exits 0, prints nothing on error.
// Only node built-ins are loaded until a config is found: outside the second brain the cost is reading stdin and
// one stat per parent folder.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const defaultConfigPath = () => process.env.MDV_SECOND_BRAIN_CONFIG || path.join(os.homedir(), '.config', 'mdv-second-brain', 'config.json');
const DEFAULT_CLI = path.join(__dirname, 'brain.js');

function json(event, text) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });
}

function sessionContext(env, ws, sid, cwd) {
  const { cfg, now } = env;
  const { vaultPathFor, boardPathFor } = require('./lib/config');
  const vault = require('./lib/vault');
  const state = require('./lib/state');
  const daily = require('./lib/daily');
  const tasks = require('./lib/tasks');
  const { resolveWorkspace, projectFor, projectDirs, relatedCandidates } = require('./lib/resolve');
  const { projectName } = require('./lib/names');
  const { buildSessionContext } = require('./lib/context');

  const lang = vault.languageFor(cfg, ws);
  const v = vaultPathFor(cfg, ws);
  let dailyFile = daily.dailyPath(v, now);
  const o = { ws, vault: v, lang, cli: env.cli, cliConfig: env.cliConfig, sid, marker: daily.markerOf(sid), needsInit: !lang, now };
  const r = resolveWorkspace(cfg, cwd);
  const raw = r.status === 'mapped' && r.name === ws ? projectFor(cfg, ws, cwd) : null;
  o.project = raw ? projectName(raw) : null;
  if (lang) {
    vault.ensureVault(cfg, ws, { cfgFile: env.cfgFile });
    const s = state.load(v, sid) || state.fresh(sid, ws, now);
    // today's daily, also for a session resumed days after it started
    s.dailyFile = daily.dailyPath(v, now);
    dailyFile = s.dailyFile;
    // shared resources other sessions hold now; the prompt hook speaks again only when they change
    const held = othersHeld(v, sid, now);
    o.resourcesLine = held.line;
    s.seenResources = held.sig;
    state.save(v, sid, s);
    const ctx = { vault: v, boardFile: path.join(v, boardPathFor(cfg, ws)), lang };
    o.publicBoardLine = boardReminder(cfg, ws, ctx);
    o.liveLine = require('./lib/live').line(ctx, o.project);
    o.handoffLine = require('./lib/papers').waitingLine(ctx, sid, o.project);
    const [lastGraph] = o.project && ((cfg.workspaces[ws].graphs || {})[o.project]) ? require('./lib/graph').builds(v, o.project) : [];
    if (lastGraph) o.graphLine = `dependency graph (read ${require('./lib/names').ymd(new Date(lastGraph.at))}): \`graph why "<node>"\` before you change something, \`graph build\` then \`graph diff\` after`;
    // Claude Code gives its commands the session's id; without it the short form would act for every session
    o.short = env.host !== 'codex' && !env.cliConfig && !cfg.local && require('./lib/launcher').installed(env.cfgFile);
    const taken = require('./lib/taken');
    const heldCards = taken.byOthers(v, sid, now);
    const items = tasks.listItems(ctx, { status: 'in-progress' }).sort((a, b) => (b.project === o.project) - (a.project === o.project));
    o.inProgress = items.map((item, k) => {
      const i = { ...item, session: heldCards.get(taken.keyOf(item.file)) };
      if (k >= 5) return i;
      const body = tasks.readNote(i.file).body;
      const sec = tasks.sectionOf(body, 'Status') || tasks.sectionOf(body, 'Stato') || '';
      return { ...i, state: sec.split('\n').slice(1).find((l) => l.trim()) || '' };
    });
    // after a compaction or a resume the session's own checkpoint and facts, not another session's
    o.ownState = daily.ownState(v, lang, sid, now, { startedAt: s.startedAt, budget: cfg.budgets.checkpoint });
    o.facts = state.readFacts(v, sid);
    try {
      o.updateLines = require('./lib/updates').lines({ stateDir: env.stateDir, now, host: env.host, ask: cfg.updateCheck !== false, ...(env.root ? { root: env.root } : {}) });
    } catch (e) {
      logError(env, 'updates', e);
    }
    if (!o.ownState) o.lastState = daily.lastSessionState(v, sid, cfg.budgets.checkpoint);
    try {
      o.oversize = require('./lib/distil').unclaimed(v, sid, now);
    } catch {}
    // what waits for the user: only the cache the Stop hook keeps, never git or the network here
    if (!cfg.local) {
      try {
        o.attentionLine = require('./lib/context').attentionLine(JSON.parse(fs.readFileSync(path.join(v, '.brain', 'attention.json'), 'utf8')), { now, project: o.project });
      } catch {}
    }
  }
  o.dailyFile = dailyFile;
  o.projectNoteExists = !!o.project && !!require('./lib/projects').findHub(v, o.project);
  o.relatedHints = o.project && !o.projectNoteExists && r.mappedDir ? relatedCandidates(r.mappedDir, raw) : [];
  // only the current project: two git calls in its repo
  if (lang && o.projectNoteExists && r.mappedDir) {
    const stale = require('./lib/stale');
    const s = stale.check(v, { project: o.project, dir: projectDirs(cfg, ws, cwd, raw).main });
    if (s) o.staleHub = stale.message(s);
  }
  // playbooks: the ones the hub links (with failing checks) and the ones whose applies_when matches this repo
  if (lang && !cfg.local && o.project && r.mappedDir) {
    const pb = require('./lib/playbooks');
    const pbs = pb.loadPlaybooks(v);
    if (pbs.size) {
      const hub = o.projectNoteExists ? pb.hubData(v, o.project) || {} : {};
      const { dir } = projectDirs(cfg, ws, cwd, raw);
      o.playbookLines = [pb.contextLine(pb.run(v, hub, dir, pbs)), pb.suggestionLine(pb.suggest(v, hub, dir, pbs), o.project, { hub: o.projectNoteExists })].filter(Boolean);
    }
  }
  // Codex runs none of Claude Code's plugins or settings hooks
  if (env.host !== 'codex') o.others = require('./lib/neighbours').find({ home: env.home, cwd });
  return buildSessionContext(o);
}

// The cards a reminder is about: the open ones this session wrote (the ones in progress when there are any), else the
// ones in progress in the project of the folder, when they are few enough to mean something.
function cardsOf(cfg, ws, v, sid, cwd, now) {
  const tasks = require('./lib/tasks');
  const { projectFor } = require('./lib/resolve');
  const { projectName } = require('./lib/names');
  const state = require('./lib/state');
  const items = tasks.listItems({ vault: v }).filter((i) => i.status === 'todo' || i.status === 'in-progress');
  const own = state.sessionCards(v, sid);
  const at = (i) => own.indexOf(state.relKey(v, i.file));
  const mine = items.filter((i) => at(i) >= 0).sort((a, b) => at(a) - at(b));
  const doing = mine.filter((i) => i.status === 'in-progress');
  if (mine.length) return (doing.length ? doing : mine).slice(0, 3).map((i) => i.name);
  const raw = projectFor(cfg, ws, cwd);
  const others = new Set(state.fileOwners(v, now).filter((o) => o.live && o.sid !== state.safeSid(sid)).flatMap((o) => state.sessionCards(v, o.sid)));
  const here = items.filter((i) => i.status === 'in-progress' && i.project === (raw ? projectName(raw) : null) && !others.has(state.relKey(v, i.file)));
  return here.length <= 3 ? here.map((i) => i.name) : [];
}

// The page others read of the board is behind it (only when one was published; one file read otherwise).
function boardReminder(cfg, ws, ctx) {
  if (!fs.existsSync(path.join(ctx.vault, '.brain', 'public-board.json'))) return null;
  return require('./lib/publicboard').reminder(cfg, ws, ctx);
}

// The resources held by other holders: one line (or null) and a signature to notice a change.
function othersHeld(vault, sid, now) {
  const resources = require('./lib/resources');
  const holder = require('./lib/daily').markerOf(sid);
  const others = resources.others(vault, holder, now);
  return { line: resources.othersLine(vault, holder, now), sig: others.map((c) => [c.name, c.holder, c.since].join('|')).join(';') };
}

function capturing(cfg, abs) {
  const { normalize } = require('./lib/paths');
  const p = normalize(abs) + '/';
  const fold = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  return (cfg.capturePatterns || []).some((pat) => p.includes(fold('/' + String(pat).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') + '/')));
}

// One file written by a tool: a vault file flushes, a workspace file makes the session dirty.
function touched(env, sid, abs, out, gone = false) {
  const { cfg, now, stateDir } = env;
  const state = require('./lib/state');
  const vault = require('./lib/vault');
  const { resolveWorkspace, projectFor } = require('./lib/resolve');
  const idx = state.readIndex(stateDir, sid);
  const r = resolveWorkspace(cfg, abs);
  if (r.status === 'mapped' && r.via === 'vault') {
    if (!vault.languageFor(cfg, r.name)) return;
    state.noteFile(r.vault, sid, abs, now);
    if (!idx.workspaces.includes(r.name)) return;
    state.markFlushed(r.vault, sid, now, r.name);
    const long = gone ? null : require('./lib/budget').stateOver({ vault: r.vault, budgets: cfg.budgets }, abs);
    if (long) out.push(`[second-brain] the state of ${path.basename(abs, '.md')} is ${long.chars}/${long.budget} characters: rewrite it shorter with \`note status "${path.basename(abs, '.md')}" "<text>"\`, history goes in its Log`);
    return;
  }
  const ws = r.status === 'mapped' ? r.name : r.status === 'unmapped' && idx.attached ? idx.origin : null;
  if (!ws) return;
  const lang = vault.languageFor(cfg, ws);
  if (!lang) return;
  const { vaultPathFor } = require('./lib/config');
  const daily = require('./lib/daily');
  const { switchContext, captureLine } = require('./lib/context');
  const { projectName } = require('./lib/names');
  const v = vaultPathFor(cfg, ws);
  vault.ensureVault(cfg, ws, { cfgFile: env.cfgFile });
  const s = state.load(v, sid) || state.fresh(sid, ws, now);
  s.dirtyAt = now.toISOString();
  const sec = daily.ensureSessionSection(v, lang, sid, now, { startedAt: s.startedAt });
  s.dailyFile = sec.file;
  if (sec.created) state.noteFile(v, sid, sec.file, now);
  if (ws !== idx.origin) state.addWorkspace(stateDir, sid, ws);
  // every change of workspace is announced, the way back to the origin too: the model must drop the
  // previous workspace's CLI line before writing anything
  if (ws !== (idx.current || idx.origin)) {
    out.push(switchContext({ ws, vault: v, dailyFile: sec.file, marker: sec.marker, cli: env.cli, cliConfig: env.cliConfig, sid, back: ws === idx.origin }));
    state.writeIndex(stateDir, sid, { ...state.readIndex(stateDir, sid), current: ws });
  }
  if (!gone && capturing(cfg, abs) && !(s.captured || []).includes(abs)) {
    const raw = r.status === 'mapped' ? projectFor(cfg, ws, abs) : null;
    out.push(captureLine(abs, raw ? projectName(raw) : null));
    s.captured = [...(s.captured || []), abs];
  }
  state.save(v, sid, s);
}

// Files the turn's shell commands changed, in each workspace this session works in: they make it dirty there, at the
// time the last was written, so a checkpoint made after it still counts. { <workspace>: [files] } for the reminder.
function shellWork(env, input, idx, origin, sid, cwd) {
  const { cfg } = env;
  const state = require('./lib/state');
  const shellwork = require('./lib/shellwork');
  const { vaultPathFor } = require('./lib/config');
  const { languageFor } = require('./lib/vault');
  const { resolveWorkspace } = require('./lib/resolve');
  const out = {};
  const own = state.load(origin.vault, sid);
  if (!own || !own.turnStartedAt || !input.transcript_path) return out;
  const since = new Date(own.turnStartedAt);
  const cmds = shellwork.writing(shellwork.commands(input.transcript_path, since));
  if (!cmds.length) return out;
  const deadline = Date.now() + shellwork.BUDGET_MS;
  for (const ws of idx.workspaces || []) {
    if (!cfg.workspaces[ws] || !languageFor(cfg, ws)) continue;
    const vault = vaultPathFor(cfg, ws);
    if (!state.load(vault, sid)) continue;
    // the same rule as a file written by a tool (see touched)
    const mine = (f) => {
      const r = resolveWorkspace(cfg, f);
      return r.status === 'mapped' ? r.name === ws && r.via === 'path' : r.status === 'unmapped' && !!idx.attached && ws === idx.origin;
    };
    const found = shellwork.find({ cmds, since, cwd, dirs: cfg.workspaces[ws].paths || [], vault, accept: mine, shared: state.othersActive(vault, sid, since), deadline });
    const files = found ? found.files.filter(mine) : [];
    if (!files.length) continue;
    const at = new Date(Math.min(found.at.getTime(), env.now.getTime()));
    // loaded again: git took its time, and a tool may have written in the meantime
    state.update(vault, sid, ws, env.now, (s) => {
      if (!s.dirtyAt || new Date(s.dirtyAt) < at) s.dirtyAt = at.toISOString();
    });
    out[ws] = files;
  }
  return out;
}

// After a turn: the attention queue of each workspace this session touched is computed again by a detached CLI run
// (no wait, no output), at most once every two minutes per workspace. Project mode has no queue.
function refreshAttention(env, idx) {
  const { cfg, now } = env;
  if (cfg.local || !env.spawn) return;
  const { vaultPathFor } = require('./lib/config');
  const vault = require('./lib/vault');
  for (const ws of (idx && idx.workspaces) || []) {
    try {
      if (!cfg.workspaces[ws] || !vault.languageFor(cfg, ws)) continue;
      const v = vaultPathFor(cfg, ws);
      if (!fs.existsSync(path.join(v, '.brain'))) continue;
      if (!require('./lib/attention').claimRefresh(v, now)) continue;
      env.spawn(process.execPath, [env.cli, '--config', env.cfgFile, '--workspace', ws, 'attention', '--refresh', '--quiet'], { cwd: v, detached: true, stdio: 'ignore', windowsHide: true });
    } catch {}
  }
}

// The real spawner: the child outlives the hook, holds none of its pipes and shows no window.
function detachedSpawn(cmd, args, options) {
  const child = require('node:child_process').spawn(cmd, args, options);
  child.on('error', () => {});
  child.unref();
}

function handle(event, input, env) {
  const { loadConfig } = require('./lib/config');
  const state = require('./lib/state');
  const cfg = loadConfig(env.cfgFile);
  env.cfg = cfg;
  const sid = input.session_id;
  if (!sid) return '';
  const cwd = input.cwd || process.cwd();
  const { now, stateDir } = env;
  const { asked, unattended } = require('./lib/unattended');
  const want = asked(env.vars);
  if (want === false) return '';
  // before anything is read or written for it: a pending activation waits for the chat it was made in
  if (want === null && unattended(input, env) && !(state.readIndex(stateDir, sid) || {}).attached) return '';

  if (event === 'session-start') {
    const active = state.activeWorkspace(cfg, sid, cwd, { atStart: true, now, stateDir });
    if (!active) {
      // the brain is off here: one line when a known vault is right there (never after a compaction or a resume)
      const idx = state.readIndex(stateDir, sid);
      if (['resume', 'compact'].includes(input.source) || (idx && idx.detached) || require('./lib/resolve').resolveWorkspace(cfg, cwd).status !== 'unmapped') return '';
      const near = require('./lib/nearby').say(cfg, cwd, { cli: env.cli, stateDir, now, home: env.home });
      return near ? json('SessionStart', near) : '';
    }
    env.active = active;
    const text = sessionContext(env, active.name, sid, cwd);
    const idx = state.readIndex(stateDir, sid);
    if (idx && !idx.contextSent) state.writeIndex(stateDir, sid, { ...idx, contextSent: true });
    return json('SessionStart', text);
  }

  const active = state.activeWorkspace(cfg, sid, cwd, { now, stateDir });
  if (!active) return '';
  env.active = active;
  const idx = state.readIndex(stateDir, sid);
  const vault = require('./lib/vault');

  if (event === 'prompt') {
    let heldLine = null;
    if (vault.languageFor(cfg, active.name)) {
      vault.ensureVault(cfg, active.name, { cfgFile: env.cfgFile });
      const held = othersHeld(active.vault, sid, now);
      state.update(active.vault, sid, active.name, now, (s) => {
        s.turnStartedAt = now.toISOString();
        if (held.sig !== (s.seenResources || '')) heldLine = held.line || 'held by others: none now';
        s.seenResources = held.sig;
      });
    }
    // the turn starts in every workspace this session touched (Stop itself reminds once per batch of writes, see shouldBlock)
    const { vaultPathFor } = require('./lib/config');
    for (const ws of (idx && idx.workspaces) || []) {
      if (ws === active.name || !cfg.workspaces[ws]) continue;
      const v = vaultPathFor(cfg, ws);
      const s = state.load(v, sid);
      if (s) state.save(v, sid, { ...s, turnStartedAt: now.toISOString() });
    }
    if (idx && idx.contextSent === false) {
      const text = sessionContext(env, active.name, sid, cwd);
      state.writeIndex(stateDir, sid, { ...state.readIndex(stateDir, sid), contextSent: true });
      return json('UserPromptSubmit', text);
    }
    return heldLine ? json('UserPromptSubmit', heldLine) : '';
  }

  if (event === 'post-tool') {
    const { toolPaths } = require('./lib/patch');
    const out = [];
    for (const f of toolPaths(input)) {
      try {
        touched(env, sid, path.resolve(cwd, f.path), out, f.gone);
      } catch (e) {
        // one vault that is away does not stop the others
        if (unreachable(env, event, e, sid) === null) logError(env, event, e);
      }
    }
    return out.length ? json('PostToolUse', out.join('\n')) : '';
  }

  if (event === 'stop') {
    if (input.stop_hook_active) return '';
    const { vaultPathFor } = require('./lib/config');
    refreshAttention(env, idx);
    let changedByShell = {};
    try {
      changedByShell = shellWork(env, input, idx, active, sid, cwd);
    } catch (e) {
      logError(env, event, e);
    }
    for (const ws of idx.workspaces || []) {
      if (!cfg.workspaces[ws]) continue;
      const v = vaultPathFor(cfg, ws);
      const byShell = changedByShell[ws] || [];
      const s = state.load(v, sid);
      if (!s || !state.shouldBlock(s, state.cliLastWrite(v, sid), now, cfg.stopThresholdMinutes)) continue;
      const cards = cardsOf(cfg, ws, v, sid, cwd, now);
      const behind = boardReminder(cfg, ws, { vault: v, boardFile: path.join(v, require('./lib/config').boardPathFor(cfg, ws)), lang: vault.languageFor(cfg, ws) });
      s.lastBlockAt = now.toISOString();
      state.save(v, sid, s);
      return JSON.stringify({
        decision: 'block',
        reason: `[second-brain] Update your session section in ${require('./lib/daily').dailyPath(v, now)} with the CLI \`checkpoint --log "…"\` (any one of --status/--next/--open/--log is enough), and ${cards.length ? `the state (\`note status\`), TODO and Log of ${cards.map((n) => `[[${n}]]`).join(', ')} if they changed` : 'the state of the card of this work, if it has one'} (workspace ${ws}).${byShell.length ? ` Changed by commands: ${byShell.slice(0, 3).map((f) => path.relative(cwd, f).replace(/\\/g, '/')).join(', ')}${byShell.length > 3 ? `, +${byShell.length - 3} more` : ''}.` : ''} The user already has your reply: do not write it again and do not mention this; end after the commands, with a few words at most.${behind ? ` Also: ${behind} (the skill's board.md says when to publish and when to tell the user).` : ''}`,
      });
    }
    return '';
  }
  return '';
}

const logFile = (env) => path.join(path.dirname(env.cfgFile), 'error.log');
const logError = (env, event, e) => require('./lib/errorlog').append(logFile(env), `${event} ${(e && e.stack) || e}`);

// The vault's folder is not there (a drive not connected, a share offline): not an error of the hook. One line in the
// log while it lasts, one line at session start; the context comes at the first prompt after the vault is back.
function unreachable(env, event, e, sid) {
  if (!env.cfg || !e || !e.code || !e.path) return null;
  const { vaultPathFor } = require('./lib/config');
  const { isInside } = require('./lib/paths');
  const v = Object.keys(env.cfg.workspaces || {}).map((n) => vaultPathFor(env.cfg, n)).find((x) => isInside(e.path, x) && !fs.existsSync(x));
  if (!v) return null;
  require('./lib/errorlog').once(logFile(env), `vault not reachable: ${v} (${e.code})`);
  if (event !== 'session-start' || !env.active || env.active.vault !== v) return '';
  const state = require('./lib/state');
  const idx = state.readIndex(env.stateDir, sid);
  if (idx) state.writeIndex(env.stateDir, sid, { ...idx, contextSent: false });
  return json('SessionStart', `[second-brain] workspace=${env.active.name}: its vault cannot be reached: ${v} (${e.code}). The brain is off until it is back: work as usual, never create that folder, and tell the user in one line.`);
}

function run(event, input, opts = {}) {
  const { locate, isLocalFile, samePath } = require('./lib/locate');
  const where = (input && typeof input === 'object' && input.cwd) || process.cwd();
  const globalFile = opts.globalFile || defaultConfigPath();
  const cfgFile = opts.cfgFile || locate(where, { globalFile });
  if (!cfgFile) return { stdout: '' };
  const configDir = path.dirname(cfgFile);
  let env = { cfgFile };
  try {
    if (!fs.existsSync(cfgFile)) return { stdout: '' };
    if (!input || typeof input !== 'object') throw new Error('bad-input: hook stdin is not a JSON object');
    // a project's own config is not where the CLI looks by default from every folder: name it in the CLI line
    const cliConfig = isLocalFile(cfgFile) && !samePath(cfgFile, globalFile) ? cfgFile : null;
    // spawn: only the real hook entry (main) starts processes; callers of run() inject their own or none
    env = { now: opts.now || new Date(), cli: opts.cli || DEFAULT_CLI, cliConfig, cfgFile, stateDir: path.join(configDir, 'state'), home: opts.home || os.homedir(), host: opts.host || 'claude', spawn: opts.spawn || null, vars: opts.vars || {}, root: opts.root || null };
    return { stdout: handle(event, input, env) || '' };
  } catch (e) {
    try {
      const said = unreachable(env, event, e, input && input.session_id);
      if (said !== null) return { stdout: said };
    } catch {}
    try {
      logError(env, event, e);
    } catch {}
    return { stdout: '' };
  }
}

function readStdin() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    return null;
  }
}

// Claude passes the event as an argument; Codex names it only in the stdin JSON.
const EVENTS = { SessionStart: 'session-start', UserPromptSubmit: 'prompt', PostToolUse: 'post-tool', Stop: 'stop' };

function main(argEvent) {
  let out = '';
  try {
    // always read the event: the project config is found from its cwd, and leaving stdin unread fails the hook
    const input = readStdin();
    out = run(argEvent || (input && EVENTS[input.hook_event_name]), input, { host: argEvent ? 'claude' : 'codex', spawn: detachedSpawn, vars: process.env }).stdout;
  } catch {}
  if (out) process.stdout.write(out);
  process.exitCode = 0;
}

if (require.main === module) main(process.argv[2]);

module.exports = { run, main };
