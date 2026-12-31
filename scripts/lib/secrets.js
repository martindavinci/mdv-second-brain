'use strict';
// Secret values live only in secrets.local.md (gitignored); notes use {{secret:KEY}}.
const fs = require('node:fs');
const path = require('node:path');
const git = require('./git');
const { writeWhole } = require('./files');

const FILE = 'secrets.local.md';
const KEY = /^[A-Z][A-Z0-9_]*$/;
const PATTERNS = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['aws-key', /\bAKIA[0-9A-Z]{16}\b/],
  ['github-token', /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ['api-key', /\bsk-[A-Za-z0-9_-]{16,}/],
  ['stripe-key', /\b[sr]k_(live|test)_[A-Za-z0-9]{16,}/],
  ['google-key', /\bAIza[0-9A-Za-z_-]{35,}/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['bot-token', /(?<![A-Za-z0-9])\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['assignment', /(password|passwd|pwd|secret|api[_-]?key|token|client[_-]?secret|[a-z]{1,40}_key)\s*[:=]\s*\S{6,}/i],
];

// Upper case, lower case and digits together, with nothing of a path, a flag or an address in it.
const mixed = (s, min) => s.length >= min && /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s) && !/[\\/]|^-|^\w+\.\w+$/.test(s);
// every length is bounded: a line may be a whole pasted file
const VALUE = '[`"\']?([^\\s`"\',;)|]{8,200})';
const LINK = '(?:\\s{0,3}[:=]\\s{0,3}|\\s{1,3}(?:(?:is|è)\\s{1,3}|(?:of|for|del|della|dello|di|per)\\s[^\\n:=]{1,40}?\\s(?:is|è)\\s{1,3})?)';
const PASSWORD_WORD = new RegExp(`(?<![\\p{L}\\p{N}_-])(?:password|passwd|passphrase|pass|pwd|pw)${LINK}${VALUE}`, 'giu');
const PAIR = new RegExp(`(?<=\\S\\s{1,3}/\\s{1,3})${VALUE}`, 'gu');
const ACCOUNT = /(?<![\p{L}\p{N}_])(users?|username|login|account|accounts|credentials?|admin|root|utente|utenti|credenziali|accesso|password|passwd|pwd|pw)(?![\p{L}\p{N}_])/iu;
const NEAR = /(?<![\p{L}\p{N}_])(users?|username|login|token|key|keys|utente|chiave|chiavi|password|credentials?|credenziali)(?![\p{L}\p{N}_])/iu;
// names written like a password: words with one number, at the end or before a capital ("Windows11", "OAuth2Client")
const NAME = /^[A-Za-z]+\d{1,4}(?:[A-Z][A-Za-z]*)?$/;

const values = (re, line) => [...line.matchAll(re)].map((m) => m[1].replace(/[.:]+$/, ''));
const looksSecret = (v) => mixed(v, 8) && !NAME.test(v);

// Forms the patterns do not see: a password word followed by its value, and "<user> / <value>" next to an account word.
function spoken(line) {
  if (values(PASSWORD_WORD, line).some(looksSecret)) return 'password';
  if (ACCOUNT.test(line) && values(PAIR, line).some(looksSecret)) return 'user / password';
  return null;
}

// Files where a value is written in quotes: there `password = read(x)` reads one. Not the settings and shell files,
// where a bare word is the value.
const CODE = /\.(?:[cm]?jsx?|[cm]?tsx?|py|rb|go|rs|java|kts?|cs|c|cc|cpp|cxx|h|hh|hpp|hxx|m|mm|swift|php|lua|gd|scala|dart)$/i;
const SECRET_NAME = /(?:password|passwd|pwd|secret|api[_-]?key|token|client[_-]?secret|[a-z]{1,40}_key)\s{0,8}[:=]+>?\s{0,8}/gi;
// calls whose first argument says where to read, or what to ask
const READER = /(?:^|[^\w])(?:get|getenv|env|var|fetch|getpass|input|prompt|question|open|read|load|require|lookup|find|search|match)[A-Za-z_]*!?\($/i;
// a word with digits in it, and nothing of a name or a path, is no place to read from
const PLACE = /^\D*$|[_.\/\\\s-]/;
const SUBSCRIPT = /[\w)\]]\[$/;
const MAX_CODE_LINE = 2000;

// A line of code in parts: `code`, with every text in quotes left empty; the texts, with the code before each; the
// comment that ends it. null when a text is not closed on the line.
function parts(line) {
  let code = '';
  const texts = [];
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"' || c === "'" || c === '`') {
      let end = i + 1;
      while (end < line.length && line[end] !== c) end += line[end] === '\\' ? 2 : 1;
      if (end >= line.length) return null;
      texts.push({ text: line.slice(i + 1, end), before: code });
      code += '""';
      i = end;
    } else if (/^(?:\/\/|\/\*|#|--\s)/.test(line.slice(i, i + 3)) && (c === '/' || !code.trim() || /\s$/.test(code))) return { code, texts, comment: line.slice(i) };
    else code += c;
  }
  return { code, texts, comment: '' };
}

// Whether what follows "password =" is a call or a variable: not a text, not a number, not a bare word with digits (a
// value in a text over several lines looks like that).
function expression(v) {
  if (!/^[A-Za-z_$@&*(!{]/.test(v) || /^[A-Za-z]{0,3}""/.test(v)) return false;
  const word = /^[\w$-]+/.exec(v);
  return !word || !/\d/.test(word[0]) || /^\??(?:[.([]|::|->)/.test(v.slice(word[0].length));
}

// A line of code that only reads its secrets. In doubt it is not: then the line is judged as in any other file.
function reads(line) {
  if (line.length > MAX_CODE_LINE || /^\s*\*/.test(line)) return false;
  const p = parts(line);
  if (!p || certain(p.comment) || p.texts.some((t) => certain(t.text))) return false;
  // a text of some length may be the value, unless it is a key or tells a reader what to read
  if (p.texts.some((t) => t.text.length >= 6 && !SUBSCRIPT.test(t.before) && !(READER.test(t.before) && PLACE.test(t.text)))) return false;
  const given = [...p.code.matchAll(SECRET_NAME)].map((m) => p.code.slice(m.index + m[0].length));
  if (!given.length || !given.every(expression)) return false;
  return !values(PASSWORD_WORD, p.code).some((v) => looksSecret(v) && !expression(v));
}

const linesOf = (text) => String(text).split('\n').map((raw) => raw.replace(/\{\{secret:[A-Z0-9_]+\}\}/g, ''));

function certain(line, code = false) {
  const skip = code && reads(line);
  const found = PATTERNS.find(([kind, re]) => !(skip && kind === 'assignment') && re.test(line));
  return found ? found[0] : skip ? null : spoken(line);
}

// `file`: the name of the file the text is from; in code, a line that only reads a password is no secret.
function scan(text, { file } = {}) {
  const code = CODE.test(file || '');
  return linesOf(text).flatMap((line, i) => {
    const kind = certain(line, code);
    return kind ? [{ line: i + 1, kind }] : [];
  });
}

// Lines that may hold a secret: a long mixed string soon after a word such as user, token or key. Said, never refused.
function doubts(text, { file } = {}) {
  const code = CODE.test(file || '');
  return linesOf(text).flatMap((line, i) => {
    if (certain(line, code) || !NEAR.test(line)) return [];
    const odd = [...line.matchAll(/[^\s`"'()|,;<>[\]]{16,}/g)].filter((m) => mixed(m[0], 16) && (m[0].match(/\d/g) || []).length >= 2);
    return odd.some((m) => NEAR.test(line.slice(Math.max(0, m.index - 60), m.index))) ? [{ line: i + 1, kind: 'doubt' }] : [];
  });
}

function changedFiles(repo, pathspec) {
  // raw output: " M file" starts with a space that a trim would eat, shifting every path by one char
  const out = git.runRaw(repo, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all', '--', git.literal(pathspec)]);
  const parts = out.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i].slice(0, 2);
    const file = parts[i].slice(3);
    if (status.startsWith('R') || status.startsWith('C')) i++;
    if (status.includes('D')) continue;
    files.push(file);
  }
  return files;
}

// A plugin's released code (minified, full of `token:`-like names) is not the user's writing; its settings still are.
const PLUGIN_BUNDLE = /(^|\/)\.obsidian\/plugins\/[^/]+\/(main\.js|styles\.css)$/;

// `only`: the repo-relative files the commit takes (all the changed ones when not given). Lines that are only a doubt
// are added to `unsure`.
function scanChanged(repo, pathspec, { only, unsure = [] } = {}) {
  const hits = [];
  for (const file of changedFiles(repo, pathspec)) {
    if (only && !only.has(file)) continue;
    if (file.endsWith('.local.md') || PLUGIN_BUNDLE.test(file)) continue;
    const full = path.join(repo, file);
    let text;
    try {
      if (!fs.statSync(full).isFile()) continue;
      text = fs.readFileSync(full, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      // fail closed: a file we cannot read is never committed unscanned
      throw new Error(`scan-failed: ${file}`);
    }
    if (text.includes('\0')) continue;
    for (const h of scan(text, { file })) hits.push({ file, ...h });
    for (const h of doubts(text, { file })) unsure.push({ file, ...h });
  }
  return hits;
}

function readSecrets(vault) {
  const file = path.join(vault, FILE);
  if (!fs.existsSync(file)) return {};
  const m = /```env\r?\n([\s\S]*?)```/.exec(fs.readFileSync(file, 'utf8'));
  const out = {};
  for (const line of (m ? m[1] : '').split(/\r?\n/)) {
    const kv = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2];
  }
  return out;
}

// Edits the env block line by line: lines the user wrote (comments, continuation lines) stay untouched.
function setSecret(vault, key, value) {
  if (!KEY.test(key)) throw new Error('invalid-secret-key');
  if (/[\r\n]/.test(String(value))) throw new Error('multiline-secret');
  const file = path.join(vault, FILE);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '# Secrets\n\nLocal only, never committed. Notes reference these values as `{{secret:KEY}}`.\n\n```env\n```\n';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let open = lines.findIndex((l) => /^```env\s*$/.test(l));
  if (open < 0) {
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push('', '```env', '```', '');
    open = lines.length - 3;
  }
  let close = lines.findIndex((l, i) => i > open && /^```\s*$/.test(l));
  if (close < 0) {
    lines.push('```');
    close = lines.length - 1;
  }
  const entry = `${key}=${value}`;
  const at = lines.findIndex((l, i) => i > open && i < close && l.startsWith(`${key}=`));
  if (at >= 0) lines[at] = entry;
  else lines.splice(close, 0, entry);
  writeWhole(file, lines.join(eol));
}

const placeholder = (key) => `{{secret:${key}}}`;

module.exports = { FILE, scan, doubts, scanChanged, readSecrets, setSecret, placeholder };
