/** Nur in der App (share-file.native.ts); im Web lädt der Browser die Datei. */
const appOnly = (): Promise<void> => Promise.reject(new Error('nur in der App'));
export const shareFile = (_url: string, _name: string): Promise<void> => appOnly();
export const shareText = (_text: string, _name: string, _onClosed?: () => void): Promise<void> => appOnly();
