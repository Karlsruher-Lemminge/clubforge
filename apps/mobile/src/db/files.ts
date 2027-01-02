/** Web und Desktop: Die Datenbank liegt im Speicher des Browsers, eine Sicherung des Geräts betrifft das nicht. */
export const databaseFolder = (_file: string): string | undefined => undefined;
/** Der Browser verwaltet die Datei selbst; dort bleibt es beim Leeren */
export const deleteDatabase: ((file: string) => void) | undefined = undefined;
export const keepFromBackup = (): void => undefined;
