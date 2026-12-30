// Aufnahmen (reports/bilder/*.png) verkleinern und als WebP nach site/img schreiben, dann Banner, Übersicht und og.png aus den
// fertigen Bildern montieren. Läuft im E2E-Container (scripts/site-bilder.sh): /site und /assets sind die Ordner des Repos.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const SHOTS = '/e2e/reports/bilder/', IMG = '/site/img/';
const DESKTOP = ['kalender', 'gruppe', 'verwaltung'];
// Startseite: diese Bilder gibt es nur hell, ohne Zusatz im Namen
const LIGHT_ONLY = /^(heute|verein)-(tri|rad|turn)$/;
const data = (file, type) => `data:image/${type};base64,${readFileSync(file).toString('base64')}`;

const browser = await chromium.launch();
const page = await browser.newPage();
const webp = (png, width, height, quality) => page.evaluate(async ([src, w, h, q]) => {
  const img = new Image();
  img.src = src;
  await img.decode();
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/webp', q).split(',')[1];
}, [png, width, height, quality]);

for (const file of existsSync(SHOTS) ? readdirSync(SHOTS).filter((f) => /-(hell|dunkel)\.png$/.test(f)).sort() : []) {
  const [, name, scheme] = file.match(/^(.+)-(hell|dunkel)\.png$/);
  if (LIGHT_ONLY.test(name) && scheme === 'dunkel') continue;
  const out = `${LIGHT_ONLY.test(name) ? name : `${name}-${scheme}`}.webp`;
  const [w, h] = DESKTOP.includes(name) ? [1600, 1000] : [560, 1212];
  const bytes = Buffer.from(await webp(data(SHOTS + file, 'png'), w, h, 0.82), 'base64');
  writeFileSync(IMG + out, bytes);
  console.log(out, bytes.length);
}

const font = (name) => `url(data:font/woff2;base64,${readFileSync(`/site/fonts/${name}.woff2`).toString('base64')})`;
const phone = (name, left, top, width) => `<div class=p style="left:${left}px;top:${top}px;width:${width}px"><img src="${data(`${IMG}${name}.webp`, 'webp')}"></div>`;
const claim = (left, top, width, h1, p) => `<div style="position:absolute;left:${left}px;top:${top}px;width:${width}px"><div class=b><img src="data:image/svg+xml;base64,${readFileSync('/site/favicon.svg').toString('base64')}">clubforge</div>
<h1 style="font-size:${h1}px">Die App für euren Verein, auf eurem Server</h1><p style="font-size:${p}px">Termine, Gruppen, Chats, Mitfahrten und Neuigkeiten, auch im Funkloch. Kostenlos und Open Source.</p></div>`;
const NIGHT = '#0c2340';
const sheets = [
  ['/assets/banner.webp', 1800, 520, NIGHT, claim(90, 80, 720, 64, 28) + phone('heute-tri', 900, 50, 250) + phone('heute-rad', 1190, 110, 250) + phone('heute-turn', 1480, 170, 250)],
  ['/assets/screens.webp', 1800, 960, '#f1f0ee', `<img src="${data(`${IMG}kalender-hell.webp`, 'webp')}" style="position:absolute;left:60px;top:60px;width:1240px;border-radius:18px;box-shadow:0 0 0 1px #0002,0 24px 60px #0003">`
    + phone('heute-tri', 900, 330, 270) + phone('termin-hell', 1190, 270, 270) + phone('umfrage-hell', 1480, 210, 270)],
  ['/site/og.png', 1200, 630, NIGHT, claim(64, 90, 520, 58, 25) + phone('heute-tri', 640, 60, 250) + phone('strecke-hell', 916, 130, 250)],
];
for (const [out, width, height, bg, body] of sheets) {
  const p = await browser.newPage({ viewport: { width, height } });
  await p.setContent(`<!doctype html><meta charset=utf-8><style>@font-face{font-family:F;src:${font('FjallaOne-400')}}@font-face{font-family:L;src:${font('Lato-400')}}
*{box-sizing:border-box;margin:0}body{width:${width}px;height:${height}px;overflow:hidden;position:relative;font-family:L;background:${bg};color:#fff}
h1{font-family:F;font-weight:400;line-height:1.1;margin:28px 0 20px}p{line-height:1.4;color:#ffffffd0}.b{display:flex;align-items:center;gap:16px;font:400 34px F}.b img{width:52px}
.p{position:absolute;border-radius:34px;padding:8px;background:#1b1714;box-shadow:0 0 0 1px #ffffff33,0 24px 60px #0008}.p img{display:block;width:100%;border-radius:27px}</style>${body}`);
  await p.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
  const png = await p.screenshot();
  const bytes = out.endsWith('.png') ? png : Buffer.from(await webp(`data:image/png;base64,${png.toString('base64')}`, width, height, 0.82), 'base64');
  writeFileSync(out, bytes);
  console.log(out, bytes.length);
  await p.close();
}
await browser.close();
