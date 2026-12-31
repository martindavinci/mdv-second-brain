'use strict';
// Whether a session has a person in front of it. `codex exec` and `claude -p` run one task and end: they get no context
// (titles and states of the cards would go out with every one of them) and leave no state.
const fs = require('node:fs');

const ON = new Set(['on', '1', 'true', 'yes']);
const OFF = new Set(['off', '0', 'false', 'no']);
const MAX_LINE = 4 * 1024 * 1024;

// MDV_SECOND_BRAIN in the environment of the host: true (context also here), false (silent), null (not said).
function asked(vars) {
  const v = String((vars && vars.MDV_SECOND_BRAIN) || '').trim().toLowerCase();
  return ON.has(v) ? true : OFF.has(v) ? false : null;
}

function firstLine(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const parts = [];
    const b = Buffer.alloc(65536);
    for (let at = 0; at < MAX_LINE; ) {
      const n = fs.readSync(fd, b, 0, b.length, at);
      const end = b.subarray(0, n).indexOf(10);
      parts.push(Buffer.from(b.subarray(0, end < 0 ? n : end)));
      if (end >= 0 || !n) break;
      at += n;
    }
    return Buffer.concat(parts).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

// Codex tells a hook nothing about it, but the first line of the session's file does (`source`: cli, vscode, exec…),
// and that file is there before the first hook runs. No file at all: `codex exec --ephemeral`.
function codexExec(input) {
  if (input.transcript_path === null) return true;
  if (typeof input.transcript_path !== 'string') return false;
  try {
    const m = JSON.parse(firstLine(input.transcript_path));
    return m.type === 'session_meta' && !!m.payload && m.payload.source === 'exec';
  } catch {
    return false;
  }
}

const unattended = (input, { host, vars }) => (host === 'codex' ? codexExec(input) : !!vars && vars.CLAUDE_CODE_ENTRYPOINT === 'sdk-cli');

module.exports = { asked, unattended };
