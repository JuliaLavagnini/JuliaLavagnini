// Local preview: shows the README in light and dark at GitHub's profile README width.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const port = Number(process.env.PORT) || 4173;
const root = new URL('../', import.meta.url);

async function page() {
  const readme = await readFile(new URL('README.md', root), 'utf8');
  // The page shows both themes at once, so pick the source by hand instead of by system setting.
  const themed = (mode) =>
    readme.replace(/<source[^>]*>/g, '').replace(/-light\.svg/g, `-${mode}.svg`);
  const panel = (mode) => `<section class="${mode}"><h2>${mode}</h2><article>${themed(mode)}</article></section>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Profile preview</title><style>
body{margin:0;display:flex;flex-wrap:wrap;font:16px/1.5 system-ui}
section{flex:1 0 846px;padding:24px;box-sizing:border-box}
h2{width:846px;max-width:100%;margin:0 auto 12px;font-size:14px;font-weight:500}
article{width:846px;max-width:100%;margin:auto}
p{margin:0 0 16px}img{max-width:100%;vertical-align:middle}
.light{background:#fff;color:#1f2328}.dark{background:#0d1117;color:#f0f6fc}
@media(max-width:893px){section{flex-basis:100%;padding:16px}}
</style>${panel('light')}${panel('dark')}</html>`;
}

createServer(async (req, res) => {
  const card = req.url.match(/^\/profile\/cards\/([\w-]+\.svg)$/);
  try {
    const body = card ? await readFile(new URL(`profile/cards/${card[1]}`, root)) : await page();
    res.writeHead(200, { 'content-type': card ? 'image/svg+xml' : 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`));
