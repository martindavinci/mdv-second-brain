'use strict';
// Runs one command in a shell and stops it with everything it started when its time is over: node's own timeout stops
// the shell only, and leaves the reader at work. Arguments: milliseconds, command. Exit 124 when the time was over.
const { spawn, spawnSync } = require('node:child_process');

const OVER = 124;

function main([ms, command]) {
  const win = process.platform === 'win32';
  const child = spawn(command, { shell: true, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, detached: !win });
  let over = false;
  const timer = setTimeout(() => {
    over = true;
    if (win) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
    }
  }, Number(ms));
  child.on('error', (e) => {
    clearTimeout(timer);
    process.stderr.write(e.message);
    process.exitCode = 1;
  });
  child.on('exit', (code) => {
    clearTimeout(timer);
    process.exitCode = over ? OVER : code === null ? 1 : code;
  });
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { OVER };
