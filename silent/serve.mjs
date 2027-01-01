// the tone, with a connection the test can cut: /mode/limit sends only the first 20 s and then waits, /mode/cut drops
// everything and refuses, /mode/back serves it all. /log keeps what the app says.
import fs from 'node:fs';
import http from 'node:http';
import { execSync } from 'node:child_process';
const file = fs.readFileSync(new URL('tone.mp3', import.meta.url)), cap = 400_000, out = process.argv[2];
let mode = 'back', states = [], fail = false, word = '';
const held = new Set();
const note = words => fs.appendFileSync(out, `${new Date().toISOString().slice(11, 23)} ${words}\n`);
http.createServer(async (request, response) => {
  const path = request.url;
  if (path === '/log') { let body = ''; for await (const part of request) body += part; note(body); if (!body.startsWith('STATE')) return response.end('ok'); states.push(body); const say = fail ? 'fail' : word || 'ok'; fail = false; word = ''; return response.end(say); }
  if (path === '/fail') { fail = true; note('-- fail'); return response.end('ok'); }
  if (path.startsWith('/word/')) { word = path.slice(6); note(`-- ${word}`); return response.end('ok'); }
  if (path.startsWith('/sleep/')) {
    const pid = /^(\d+)\s.*UIKitApplication:fm\.plyr\[/m.exec(execSync('xcrun simctl spawn booted launchctl list').toString())?.[1];
    note(`-- asleep ${pid}`); process.kill(+pid, 'SIGSTOP');
    setTimeout(() => { note('-- awake'); process.kill(+pid, 'SIGCONT'); }, +path.slice(7) * 1000);
    return response.end('ok');
  }
  if (path === '/last') return response.end(states.at(-1) ?? '');
  if (path.startsWith('/mode/')) { mode = path.slice(6); note(`-- ${mode}`); if (mode !== 'limit' && mode !== 'back') for (const socket of held) socket.destroy(); return response.end('ok'); }
  if (mode === 'cut') { note(`refused ${request.headers.range ?? 'all'}`); return request.socket.destroy(); }
  if (mode === '503' || mode === '404') { note(`${mode} ${request.headers.range ?? 'all'}`); response.writeHead(+mode); return response.end(); }
  if (mode === 'hang') { note(`no answer ${request.headers.range ?? 'all'}`); return; }
  held.add(request.socket); request.socket.on('close', () => held.delete(request.socket));
  const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? ''), from = range ? +range[1] : 0, to = range?.[2] ? Math.min(+range[2], file.length - 1) : file.length - 1;
  note(`asked ${request.headers.range ?? 'all'}`);
  response.writeHead(range ? 206 : 200, { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(range ? { 'content-range': `bytes ${from}-${to}/${file.length}` } : {}) });
  if (mode === 'short') { note('cut short'); response.write(file.subarray(from, Math.min(from + 5_000, to))); return setTimeout(() => request.socket.destroy(), 200); }
  if (mode === 'limit' && to >= cap) { if (from < cap) response.write(file.subarray(from, cap)); return; }
  response.end(file.subarray(from, to + 1));
}).listen(8123);
