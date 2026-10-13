/** Gemeinsame Typen für Web Push (push.web.ts) und den Platzhalter der App (push.native.ts). */

/** Ein Gerät, das der Server für Push kennt (`GET /api/v1/me/push-subscriptions`). */
export interface PushDevice {
  id: string;
  endpoint: string;
  device_name: string | null;
  user_agent: string | null;
  created_at: string;
  last_success_at: string | null;
}

/** ok: kann aktiviert werden; unsupported: Browser kann kein Web Push; needs-install: iPhone/iPad nur als Home-Bildschirm-App. */
export type PushSupport = 'ok' | 'unsupported' | 'needs-install';
