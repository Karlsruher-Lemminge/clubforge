/** Ohne https fehlt `navigator.clipboard`; dann scheitert der Aufruf, und die Stelle zeigt es an. */
export async function copyToClipboard(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}
