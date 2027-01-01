/** QR-Codes, ganz auf dem Gerät: als Fläche zeichnen, als Seite drucken. */
import qrcode from 'qrcode-generator';

import { normalizeHost } from './clubs';

/** Diese Zeichen legt ein QR-Code in 5,5 statt 8 Bit ab */
export const DENSE = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

/** Öffentliche Adresse eines Vereins mit Server: kein Geheimnis und kein Recht, im Browser öffnet sie die Anmeldung */
export const clubUrl = (host: string) => `https://${host}/`;
/** Gescannte Adresse eines Vereins. Nur https und nur der ganze Inhalt, nicht ein Link irgendwo in einem Text */
export function scannedClub(text: string): string | null {
  if (!/^https:\/\/[^\s]+$/i.test(text)) return null;
  try {
    return normalizeHost(text);
  } catch {
    return null;
  }
}

export interface QrImage {
  /** Kästchen je Seite, ohne den hellen Rand */
  size: number;
  level: 'L' | 'M' | 'Q' | 'H';
  /** SVG-Pfad im Raster `-QUIET … size+QUIET` */
  path: string;
  dark(row: number, col: number): boolean;
}
/** Heller Rand, den Lesegeräte brauchen */
export const QUIET = 4;
/** Gedruckt (13 cm breit) sind das knapp 0,9 mm je Kästchen, auf einem Handy gut 2 Punkte */
export const MAX_MODULES = 141;

/** So fehlertolerant, wie es bei dieser Länge noch gut lesbar bleibt; `null`: passt in keinen Code */
export function qrImage(content: string, max = MAX_MODULES): QrImage | null {
  const mode = [...content].every((c) => DENSE.includes(c)) ? 'Alphanumeric' : 'Byte';
  const data = mode === 'Byte' ? Array.from(new TextEncoder().encode(content), (b) => String.fromCharCode(b)).join('') : content;
  for (const level of ['H', 'Q', 'M', 'L'] as const) {
    try {
      const q = qrcode(0, level);
      q.addData(data, mode);
      q.make();
      const size = q.getModuleCount();
      if (size > max && level !== 'L') continue;
      let path = '';
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          if (!q.isDark(y, x)) continue;
          const from = x;
          while (x < size && q.isDark(y, x)) x++;
          path += `M${from} ${y}h${x - from}v1h${from - x}z`;
        }
      return { size, level, path, dark: (r, c) => q.isDark(r, c) };
    } catch {
      // zu lang für diese Stufe
    }
  }
  return null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Druckseite (A4, auch Letter): Überschrift, Zweck, QR-Code, derselbe Code als Text. Ohne Verweise nach außen. */
export function qrPage(q: { lang: string; title: string; purpose: string; facts: string[]; notes: string[]; code: string; text: string; textLabel: string }): string {
  const qr = qrImage(q.code);
  const n = qr ? qr.size + 2 * QUIET : 0;
  // Zusammenhängend lassen: Ein eingefügtes Trennzeichen machte den Text beim Abtippen falsch
  return `<!DOCTYPE html><html lang="${esc(q.lang)}"><head><meta charset="utf-8"><title>${esc(q.title)}</title><style>
@page{margin:14mm}body{font-family:-apple-system,Roboto,"Segoe UI",Arial,sans-serif;color:#000;background:#fff;margin:0;font-size:11pt;line-height:1.4}
h1{font-size:24pt;line-height:1.15;margin:0 0 3mm;padding:3mm 4mm;border:1mm solid #000}p{margin:0 0 2mm}.f{color:#333}
svg{display:block;width:100%;max-width:132mm;margin:2mm auto}.t{font-family:Menlo,monospace;font-size:7pt;line-height:1.25;word-break:break-all;overflow-wrap:anywhere}.s{font-size:14pt}
</style></head><body><h1>${esc(q.title)}</h1><p><b>${esc(q.purpose)}</b></p><p class="f">${q.facts.map(esc).join(' · ')}</p>${q.notes.map((x) => `<p>${esc(x)}</p>`).join('')}${
    qr ? `<svg viewBox="${-QUIET} ${-QUIET} ${n} ${n}" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg"><rect x="${-QUIET}" y="${-QUIET}" width="${n}" height="${n}" fill="#fff"/><path d="${qr.path}" fill="#000"/></svg>` : ''
  }<p class="f">${esc(q.textLabel)}</p><p class="t${q.text.length < 200 ? ' s' : ''}">${esc(q.text)}</p></body></html>`;
}
