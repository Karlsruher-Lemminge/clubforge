/** App und Desktop: Diese Seiten des Servers laufen nur im Browser (`server-next.web.ts`). */
export type ServerNext = '/api/v1/oauth/authorize' | '/api/v1/oidc/authorize';
export const serverNext = (): ServerNext | null => null;
export const nextNeedsFresh = (): boolean => false;
