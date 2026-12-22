/** Web und Desktop fragen keine Zustimmung ab (`TERMS_TO_ACCEPT` ist dort `null`). */
export const loadTerms = async (): Promise<string | null> => null;
export const saveTerms = async (_raw: string | null): Promise<void> => undefined;
