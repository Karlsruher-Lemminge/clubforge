/**
 * Beispiel: eine kleine Vereins-App, die sich über clubforge anmeldet (docs/apps/README.md). Gleiche Adressen wie das
 * Beispiel mit FastAPI.
 *
 *   npm install
 *   ISSUER=https://verein.example.org/api/v1/oidc CLIENT_ID=app-… CLIENT_SECRET=cfs_… APP_URL=http://localhost:8000 npm start
 */
import { randomBytes } from 'node:crypto';

import express from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import * as oidc from 'openid-client';

const { ISSUER, CLIENT_ID, CLIENT_SECRET } = process.env;
const APP_URL = process.env.APP_URL.replace(/\/$/, '');
const BACK = `${APP_URL}/anmelden/zurueck`;
const MAX_AGE = 12 * 3600 * 1000; // spätestens dann fragt die App clubforge neu
const cookie = { httpOnly: true, secure: APP_URL.startsWith('https://'), sameSite: 'lax', path: '/' };

const clubforge = await oidc.discovery(new URL(ISSUER), CLIENT_ID, CLIENT_SECRET);
const keys = createRemoteJWKSet(new URL(clubforge.serverMetadata().jwks_uri));

// Anmeldungen auf dem Server, damit clubforge sie beenden kann. In einer echten App: eine Tabelle
const sessions = new Map();
/** Unterwegs zu clubforge: state, nonce und PKCE, höchstens zehn Minuten */
const waiting = new Map();

const app = express();
app.use(express.urlencoded({ extended: false }));
const cookieOf = (req, name) => (req.headers.cookie ?? '').split('; ').find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
const current = (req) => {
  const s = sessions.get(cookieOf(req, 'kasse'));
  return s && s.until > Date.now() ? s : null;
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (body) => `<!doctype html><html lang="de"><meta charset="utf-8"><title>Kasse</title>${body}`;

app.get('/', (req, res) => {
  const me = current(req);
  if (!me) return res.send(page('<h1>Kasse</h1><p id="out">Nicht angemeldet</p><a id="login" href="/anmelden">Anmelden</a>'));
  // Was jemand darf, entscheidet die App anhand der Rollen aus clubforge
  const may = me.roles.includes('kasse') ? 'darf auszahlen' : 'darf nur einreichen';
  res.send(page(`<h1>Kasse</h1><p id="me">${esc(me.name)} ${may}</p><form method="post" action="/abmelden"><button id="logout">Abmelden</button></form>`));
});

app.get('/anmelden', async (req, res) => {
  const w = { verifier: oidc.randomPKCECodeVerifier(), state: oidc.randomState(), nonce: oidc.randomNonce(), until: Date.now() + 600_000 };
  for (const [k, v] of waiting) if (v.until < Date.now()) waiting.delete(k);
  const key = randomBytes(32).toString('base64url');
  waiting.set(key, w);
  res.cookie('kasse_login', key, { ...cookie, maxAge: 600_000 });
  res.redirect(
    303,
    oidc.buildAuthorizationUrl(clubforge, {
      redirect_uri: BACK,
      scope: 'openid profile email',
      state: w.state,
      nonce: w.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(w.verifier),
      code_challenge_method: 'S256',
    }).href,
  );
});

app.get('/anmelden/zurueck', async (req, res) => {
  const key = cookieOf(req, 'kasse_login');
  const w = waiting.get(key);
  waiting.delete(key);
  try {
    if (!w || w.until < Date.now()) throw new Error('abgelaufen');
    // prüft state, nonce, PKCE und das ID-Token
    const token = await oidc.authorizationCodeGrant(clubforge, new URL(req.originalUrl, APP_URL), {
      pkceCodeVerifier: w.verifier,
      expectedState: w.state,
      expectedNonce: w.nonce,
      idTokenExpected: true,
    });
    const who = token.claims();
    const session = randomBytes(32).toString('base64url');
    // Personen an `sub` erkennen, nie an Name oder E-Mail: Beides kann sich ändern oder fehlen
    sessions.set(session, { sub: who.sub, sid: who.sid, name: who.name ?? 'Mitglied', roles: who.roles ?? [], idToken: token.id_token, until: Date.now() + MAX_AGE });
    res.cookie('kasse', session, { ...cookie, maxAge: MAX_AGE }).redirect(303, '/');
  } catch (e) {
    // e.error z. B. access_denied: abgebrochen
    res.status(400).send(page(`<p id="error">Anmeldung nicht möglich: ${esc(e.error ?? e.message)}</p><a href="/anmelden">Noch einmal</a>`));
  }
});

/** Hier abmelden und clubforge Bescheid geben; dort lässt sich auch die Vereinsanmeldung beenden. */
app.post('/abmelden', (req, res) => {
  const key = cookieOf(req, 'kasse');
  const s = sessions.get(key);
  sessions.delete(key);
  const where = s ? oidc.buildEndSessionUrl(clubforge, { id_token_hint: s.idToken, post_logout_redirect_uri: `${APP_URL}/` }).href : '/';
  res.clearCookie('kasse', cookie).redirect(303, where);
});

/** clubforge meldet: Diese Anmeldung gilt nicht mehr (Austritt, Sperre, Freigabe oder Rolle entzogen). */
app.post('/abgemeldet', async (req, res) => {
  try {
    const { payload } = await jwtVerify(req.body.logout_token, keys, { issuer: ISSUER, audience: CLIENT_ID, algorithms: ['RS256'], typ: 'logout+jwt', clockTolerance: 60 });
    if (!payload.events?.['http://schemas.openid.net/event/backchannel-logout'] || 'nonce' in payload) throw new Error('Inhalt');
    for (const [k, s] of sessions) if (s.sid === payload.sid) sessions.delete(k);
    res.set('Cache-Control', 'no-store').sendStatus(200);
  } catch {
    res.sendStatus(400);
  }
});

app.listen(Number(process.env.PORT ?? 8000));
