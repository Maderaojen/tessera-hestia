#!/usr/bin/env node
// Records what a tmux control client (`tmux -C attach`) prints, for the
// parser's tests (ADR 0111 decision 11): `node record.mjs <out-file>` on a
// host whose tmux is the version to record, then the file goes into the
// folder of that version (`tmux -V`). A tmux server of its own (`-L`), a
// plain `sh`, no config file; ended when done.
//
// What it does, in order: a capture whose screen holds a fake `%end` (and
// other lines that look like tmux's), a command tmux refuses (`%error`), a
// pause and continue asked for, a stall while a pane floods (tmux pauses the
// pane itself: pause-after=1), resize, a second pane, kill-session (`%exit`).
// Only the first OUTPUT_KEPT %output lines are kept, so the flood stays small.
import { Buffer } from 'node:buffer';
import { execFileSync, spawn } from 'node:child_process';
import console from 'node:console';
import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { setTimeout } from 'node:timers';

const out = process.argv[2];
if (!out) { console.error('usage: record.mjs <out-file>'); process.exit(2); }
const OUTPUT_KEPT = 40;
const socket = `hestia-ccrec-${process.pid}`;
const tmux = (...args) => execFileSync('tmux', ['-L', socket, '-f', '/dev/null', ...args], { encoding: 'utf8' });
const env = { ...process.env };
delete env.TMUX; delete env.TMUX_PANE;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

tmux('new-session', '-d', '-s', 's1', '-x', '100', '-y', '30', 'env PS1="$ " sh');
const client = spawn('tmux', ['-L', socket, '-C', 'attach', '-t', 's1', '-f', 'ignore-size,pause-after=1'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
const kept = [];
let rest = Buffer.alloc(0);
let outputs = 0;
client.stdout.on('data', (chunk) => {
  rest = Buffer.concat([rest, chunk]);
  let at;
  while ((at = rest.indexOf(10)) >= 0) {
    const line = rest.subarray(0, at + 1);
    rest = rest.subarray(at + 1);
    if (/^%(extended-)?output /.test(line.toString('latin1')) && ++outputs > OUTPUT_KEPT) continue;
    kept.push(line);
  }
});
const send = (line) => client.stdin.write(`${line}\n`);
const keys = (text) => tmux('send-keys', '-t', 's1', '-l', text, ';', 'send-keys', '-t', 's1', 'Enter');

await sleep(400);
keys("printf '%%end 0 0 1\\n%%begin 0 0 1\\n%%exit\\nplain\\n'");
await sleep(400);
send('capture-pane -p -t s1');
send('display-message -p -t s1 \'#{pane_id} #{pane_width}x#{pane_height} #{alternate_on}\'');
send('capture-pane -p -t no-such-session');
await sleep(300);
send("refresh-client -A '%0:pause'");
await sleep(200);
keys('echo while-paused');
await sleep(300);
send("refresh-client -A '%0:continue'");
await sleep(300);
keys('i=0; while [ $i -lt 200000 ]; do echo flood $i abcdefghijklmnopqrstuvwxyz; i=$((i+1)); done; echo DONE');
await sleep(300);
client.stdout.pause();
await sleep(3_000);
client.stdout.resume();
await sleep(300);
send("refresh-client -A '%0:continue'");
await sleep(300);
tmux('resize-window', '-t', 's1', '-x', '80', '-y', '24');
await sleep(300);
tmux('split-window', '-t', 's1', '-d');
await sleep(200);
tmux('select-pane', '-t', 's1', '-D');
await sleep(300);
try { tmux('kill-session', '-t', 's1'); } catch { /* gone */ }
await new Promise((resolve) => client.on('exit', resolve));
try { tmux('kill-server'); } catch { /* gone */ }
writeFileSync(out, Buffer.concat(kept));
console.log(`${out}: ${kept.length} lines, ${outputs} %output lines seen (${Math.min(outputs, OUTPUT_KEPT)} kept)`);
