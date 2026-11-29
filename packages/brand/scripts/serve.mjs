// packages/brand/scripts/serve.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4780;
createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(readFileSync(join(root, 'dist/styleguide.html')));
}).listen(PORT, '0.0.0.0', () =>
  console.log(`Codefox design system → http://devbox:${PORT}`));
