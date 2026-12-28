/** Passkey im Browser (WebAuthn): Optionen vom Server holen, Gerät fragen, Antwort zurückgeben. Nur Web. */
import { base64Url, msg, MsgError } from '@clubforge/core';

type Send = (path: string, body: unknown) => Promise<unknown>;
interface Descriptor {
  id: string;
  type: 'public-key';
  transports?: AuthenticatorTransport[];
}

const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const text = (b: ArrayBuffer) => base64Url(new Uint8Array(b));
const ids = (list?: Descriptor[]) => (list ?? []).map((c) => ({ ...c, id: bytes(c.id) }));

/** Ohne https oder in alten Browsern gibt es keine Passkeys. */
export const passkeysHere = (): boolean => typeof window !== 'undefined' && window.isSecureContext && 'PublicKeyCredential' in window;

export async function askPasskey(purpose: 'verify' | 'register', send: Send): Promise<{ codes: string[] | null } | null> {
  if (!passkeysHere()) throw new MsgError(msg('auth.second.noPasskeys'));
  const o = (await send('options', { purpose })) as Record<string, unknown> & { challenge: string };
  let c: PublicKeyCredential | null;
  try {
    c = (await (purpose === 'register'
      ? navigator.credentials.create({
          publicKey: { ...o, challenge: bytes(o.challenge), user: { ...(o.user as object), id: bytes((o.user as { id: string }).id) }, excludeCredentials: ids(o.excludeCredentials as Descriptor[]) } as unknown as PublicKeyCredentialCreationOptions,
        })
      : navigator.credentials.get({ publicKey: { ...o, challenge: bytes(o.challenge), allowCredentials: ids(o.allowCredentials as Descriptor[]) } }))) as PublicKeyCredential | null;
  } catch (e) {
    const name = (e as { name?: string } | null)?.name;
    if (name === 'NotAllowedError' || name === 'AbortError') return null; // abgebrochen oder keiner auf diesem Gerät
    throw new MsgError(msg(name === 'InvalidStateError' ? 'auth.second.passkeyExists' : 'auth.second.passkeyFailed'));
  }
  if (!c) return null;
  const response: Record<string, unknown> = { clientDataJSON: text(c.response.clientDataJSON) };
  if (purpose === 'register') {
    const r = c.response as AuthenticatorAttestationResponse;
    response.attestationObject = text(r.attestationObject);
    response.transports = r.getTransports?.() ?? [];
  } else {
    const r = c.response as AuthenticatorAssertionResponse;
    response.authenticatorData = text(r.authenticatorData);
    response.signature = text(r.signature);
    if (r.userHandle) response.userHandle = text(r.userHandle);
  }
  const credential = { id: c.id, rawId: text(c.rawId), type: c.type, response };
  if (purpose === 'verify') {
    await send('verify', { credential });
    return { codes: null };
  }
  return (await send('register', { credential })) as { codes: string[] | null };
}
