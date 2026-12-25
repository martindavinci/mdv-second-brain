'use strict';
// The hooks never print an error: it goes to error.log next to the config. Written once while it repeats, and read back
// by `brain health`, grouped, so a hook that fails every time does not stay unseen.
const fs = require('node:fs');
const path = require('node:path');

const DAY = 86400000;
const TAIL = 256 * 1024;
const ENTRY = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z) (.+)$/;

function tailOf(file, max) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, max));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function append(file, message, now = new Date()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${now.toISOString()} ${message}\n`);
  } catch {}
}

// Appends the line unless the end of the log already holds it.
function once(file, message, now = new Date()) {
  if (!tailOf(file, 4096).includes(message)) append(file, message, now);
}

// The errors of the last `days`, one entry per message (stack lines left out), the latest first.
function group(file, { now = new Date(), days = 14 } = {}) {
  const from = now.getTime() - days * DAY;
  const out = new Map();
  for (const l of tailOf(file, TAIL).split(/\r?\n/)) {
    const m = ENTRY.exec(l);
    if (!m || Date.parse(m[1]) < from) continue;
    const g = out.get(m[2]) || { message: m[2], count: 0, first: m[1], last: m[1] };
    g.count++;
    g.last = m[1];
    out.set(m[2], g);
  }
  return [...out.values()].sort((a, b) => b.last.localeCompare(a.last));
}

module.exports = { append, once, group };
