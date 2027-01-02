/** Drucken im Browser: eigener Rahmen ohne Skripte, damit nur das Blatt und nicht die App gedruckt wird. Er verschwindet danach wieder. */
export const CAN_PRINT: boolean = true;
export async function printHtml(html: string): Promise<void> {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-same-origin allow-modals');
  f.setAttribute('aria-hidden', 'true');
  f.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  f.srcdoc = html;
  const loaded = new Promise((ok) => (f.onload = ok));
  document.body.appendChild(f);
  await loaded;
  const w = f.contentWindow;
  if (!w) return f.remove();
  w.addEventListener('afterprint', () => setTimeout(() => f.remove(), 0), { once: true });
  w.focus();
  w.print();
}
