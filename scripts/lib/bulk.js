'use strict';
// Many entries from a file, one per line (`question|switch|task add --file`). A list mark or an empty checkbox in front is
// dropped; empty lines, headings and ticked boxes are not entries. Fields go at the end, as the notes have them:
// "<text> · <field>: <value>".
const MARK = /^\s*(?:[-*+]|\d{1,4}[.)])\s+/;

function lines(text) {
  return String(text).split(/\r?\n/).flatMap((raw) => {
    if (!raw.trim() || /^#{1,6}\s/.test(raw)) return [];
    const l = raw.replace(MARK, '').trim();
    if (/^\[[xX]\]\s/.test(l)) return [];
    const t = l.replace(/^\[ \]\s+/, '').replace(/\s+/g, ' ').trim();
    return t ? [t] : [];
  });
}

// { text, <field>: value, <yes-or-no>: true } — fields are read from the end, so a " · " in the text stays in it.
function fields(line, names, yes = []) {
  const parts = line.split(' · ');
  const out = {};
  while (parts.length > 1) {
    const last = parts[parts.length - 1];
    const m = /^([a-z]+): (.+)$/.exec(last);
    if (yes.includes(last) && !(last in out)) out[last] = true;
    else if (m && names.includes(m[1]) && !(m[1] in out)) out[m[1]] = m[2].trim();
    else break;
    parts.pop();
  }
  return { text: parts.join(' · '), ...out };
}

module.exports = { lines, fields };
