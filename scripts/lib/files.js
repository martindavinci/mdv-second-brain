'use strict';
// Every file the plugin rewrites goes through here, so that a command stopped half way never leaves a part of a text.
// - A note of a vault stays the same file (its name, creation date, rights and links are its own): the new text is put in
//   <vault>/.brain/redo first, then written in the note. When the command dies in between, the next one that takes the
//   vault's lock finds the note cut and finishes it (`recover`). A note that says something else by then is left alone,
//   and the copy goes to <vault>/.brain/lost, for the user.
// - What the plugin keeps for itself (.brain, JSON files) is replaced in one step by a file written next to it.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const EXT = '.brain-tmp';
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const HOUR = 3600000;

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function statOf(file) {
  try {
    return fs.lstatSync(file);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// The error names the file that was meant, not the one next to it.
const about = (e, file) => Object.assign(e, { path: file });
const unique = () => `${process.pid}.${crypto.randomBytes(4).toString('hex')}`;

// The vault a file is in, by the .brain folder above it; null outside one.
function vaultOf(file) {
  for (let d = path.dirname(path.resolve(file)); ; d = path.dirname(d)) {
    if (path.basename(d) !== '.brain' && fs.existsSync(path.join(d, '.brain', 'initialized'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

// --- a file of the plugin: written next to it, then put in its place ---

// A new file in its place would not be the same one: a link, a file with a second name, another account's file.
const mustStay = (st) => !st.isFile() || st.nlink > 1 || (!!process.getuid && st.uid !== process.getuid());

function replaceFile(file, text, { inPlace = true, mode } = {}) {
  const st = statOf(file);
  if (st && inPlace && mustStay(st)) return fs.writeFileSync(file, text);
  // a read-only file stays as it is: the rename alone would not ask
  if (st) fs.accessSync(file, fs.constants.W_OK);
  const tmp = path.join(path.dirname(file), `.${path.basename(file).slice(0, 60)}.${unique()}${EXT}`);
  const rights = mode === undefined ? st && st.mode & 0o777 : mode;
  try {
    fs.writeFileSync(tmp, text, rights ? { mode: rights } : undefined);
    if (rights && process.platform !== 'win32') fs.chmodSync(tmp, rights);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    // a folder where nothing new may be made
    if (st && inPlace && BUSY.has(e.code)) return fs.writeFileSync(file, text);
    throw about(e, file);
  }
  // on Windows a program that has the file open makes the rename fail, often only for a moment
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return undefined;
    } catch (e) {
      if (BUSY.has(e.code) && i < 10) {
        sleep(20);
        continue;
      }
      try {
        if (!inPlace || !BUSY.has(e.code)) throw about(e, file);
        return fs.writeFileSync(file, text);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
  }
}

// --- a note: the same file, with what it is about to say kept until it says it ---

const redoDir = (vault) => path.join(vault, '.brain', 'redo');
const lostDir = (vault) => path.join(vault, '.brain', 'lost');
const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');

// Takes a copy away without ever failing for it: a scanner may hold a new file for a moment. One that stays is emptied, so
// that nobody takes it for a text to write.
function drop(file) {
  for (let i = 0; i < 10; i++) {
    try {
      return fs.rmSync(file, { force: true });
    } catch {
      sleep(20);
    }
  }
  try {
    fs.writeFileSync(file, '');
  } catch {}
  return undefined;
}

function keepRedo(vault, file, text, old) {
  const dir = redoDir(vault);
  fs.mkdirSync(dir, { recursive: true });
  const name = path.join(dir, unique());
  const head = Buffer.from(`${JSON.stringify({ file: path.relative(vault, path.resolve(file)), was: sha1(old) })}\n`);
  // complete before it has its name: a part of it is never taken for the text
  fs.writeFileSync(`${name}${EXT}`, Buffer.concat([head, Buffer.from(text)]), { mode: 0o600 });
  fs.renameSync(`${name}${EXT}`, `${name}.redo`);
  return `${name}.redo`;
}

function rewriteNote(vault, file, text) {
  const old = fs.readFileSync(file);
  let redo = null;
  try {
    redo = keepRedo(vault, file, text, old);
  } catch (e) {
    // no room for it: there would be none for the note
    if (!BUSY.has(e.code)) throw about(e, file);
  }
  try {
    fs.writeFileSync(file, text);
  } catch (e) {
    let whole = true;
    try {
      if (!fs.readFileSync(file).equals(old)) fs.writeFileSync(file, old);
    } catch {
      whole = false;
    }
    if (redo && whole) drop(redo);
    throw e;
  }
  if (redo) drop(redo);
  return undefined;
}

// `inPlace: false`: never a moment with half a text, an error instead (a reader outside may be looking at it).
function writeWhole(file, text, opts = {}) {
  const own = /\.json$/i.test(file) || path.resolve(file).split(path.sep).includes('.brain');
  if (own || opts.inPlace === false) return replaceFile(file, text, opts);
  const vault = fs.existsSync(file) ? vaultOf(file) : null;
  return vault ? rewriteNote(vault, file, text) : fs.writeFileSync(file, text, opts.mode === undefined ? undefined : { mode: opts.mode });
}

// An undo: straight into the file, with no copy aside. The disk may be full, and this text was there before.
const putBack = (file, was) => fs.writeFileSync(file, was);

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// The copy of a text that did not get into its note, where the user can look at it.
function keepLost(vault, file, text) {
  fs.mkdirSync(lostDir(vault), { recursive: true });
  fs.writeFileSync(path.join(lostDir(vault), `new.${crypto.randomBytes(4).toString('hex')}.${path.basename(file)}`), text, { mode: 0o600 });
}

// Finishes the notes a command that died left cut: where what is there is the beginning of what it was to say, and nobody
// wrote it since. A note never begun, or whole, needs nothing.
function recover(vault, now = Date.now()) {
  let names = [];
  try {
    names = fs.readdirSync(redoDir(vault));
  } catch {
    return;
  }
  for (const n of names) {
    const full = path.join(redoDir(vault), n);
    try {
      const st = fs.statSync(full);
      const age = now - st.mtimeMs;
      // another process at work; after a while its number may be anyone's
      if (Number(n.split('.')[0]) !== process.pid && alive(Number(n.split('.')[0])) && age < 60000) continue;
      const buf = n.endsWith('.redo') ? fs.readFileSync(full) : Buffer.alloc(0);
      if (buf.length) {
        const cut = buf.indexOf(10);
        let head;
        try {
          head = JSON.parse(buf.subarray(0, cut).toString('utf8'));
        } catch {
          if (age > 24 * HOUR) drop(full);
          continue;
        }
        const file = path.resolve(vault, String(head.file));
        const rel = path.relative(vault, file);
        const text = buf.subarray(cut + 1);
        const there = !rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(file) ? fs.readFileSync(file) : null;
        if (there && !there.equals(text) && sha1(there) !== head.was) {
          const since = fs.statSync(file).mtimeMs - st.mtimeMs;
          const begun = there.length < text.length && text.subarray(0, there.length).equals(there);
          if (begun && since < 5000) fs.writeFileSync(file, text);
          else if (!begun) keepLost(vault, file, text);
        }
      }
      drop(full);
    } catch {}
  }
}

// The copies nobody was told about yet, from the vault: said once.
function lostOnes(vault) {
  let names = [];
  try {
    names = fs.readdirSync(lostDir(vault)).filter((n) => n.startsWith('new.'));
  } catch {}
  return names.flatMap((n) => {
    try {
      fs.renameSync(path.join(lostDir(vault), n), path.join(lostDir(vault), n.slice(4)));
      return [`.brain/lost/${n.slice(4)}`];
    } catch {
      return [];
    }
  });
}

// Takes away the temporary files commands that died left among the plugin's own (.brain), and copies a month old.
function sweep(vault, now = Date.now()) {
  try {
    for (const n of fs.readdirSync(lostDir(vault))) if (now - fs.statSync(path.join(lostDir(vault), n)).mtimeMs > 30 * 24 * HOUR) drop(path.join(lostDir(vault), n));
  } catch {}
  for (const dir of [path.join(vault, '.brain'), path.join(vault, '.brain', 'state')]) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {}
    for (const n of names) {
      if (!n.startsWith('.') || !n.endsWith(EXT)) continue;
      try {
        if (now - fs.statSync(path.join(dir, n)).mtimeMs > HOUR) fs.rmSync(path.join(dir, n), { force: true });
      } catch {}
    }
  }
}

module.exports = { writeWhole, putBack, recover, lostOnes, sweep };
