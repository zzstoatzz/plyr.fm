// serve.mjs <build> : the built site on 127.0.0.1:5174, any unknown path is the app
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';
const root = path.resolve(process.argv[2]);
const types = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.html': 'text/html', '.ttf': 'font/ttf', '.png': 'image/png', '.wasm': 'application/wasm' };
http.createServer((req, res) => {
  let file = path.join(root, decodeURIComponent(req.url.split('?')[0]));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
  res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
  res.end(fs.readFileSync(file));
}).listen(5174, '127.0.0.1');
