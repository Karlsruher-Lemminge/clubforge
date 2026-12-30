/*!
 * clubforge-Plugin-SDK 0.1.0, ES-Modul ohne Abhängigkeiten. Erzeugt aus packages/plugin-sdk, nicht von Hand ändern.
 *
 * MIT License
 *
 * Copyright (c) 2026 clubforge contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const s = {
    string: (max, opts = {}) => ({
        json: { type: 'string', maxLength: max, minLength: opts.min ?? 0, ...(opts.pattern ? { pattern: opts.pattern } : {}) },
    }),
    integer: (minimum, maximum) => ({ json: { type: 'integer', minimum, maximum } }),
    number: () => ({ json: { type: 'number' } }),
    boolean: () => ({ json: { type: 'boolean' } }),
    oneOf: (values) => ({ json: { type: 'string', enum: values } }),
    nullable: (inner) => ({ json: { ...inner.json, nullable: true } }),
    array: (items, maxItems) => ({ json: { type: 'array', items: items.json, maxItems } }),
    binary: (maxBytes) => ({ json: { type: 'binary', maxBytes } }),
    data: () => ({ json: { type: 'object' } }),
    object: (required, optional) => ({
        json: {
            type: 'object',
            properties: Object.fromEntries(Object.entries({ ...required, ...optional }).map(([k, v]) => [k, v.json])),
            required: Object.keys(required),
        },
    }),
};
export const isPlainObject = (v) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v))
        return false;
    const proto = Object.getPrototypeOf(v);
    return proto === null || Object.getPrototypeOf(proto) === null;
};
const MAX_DEPTH = 16;
const MAX_NODES = 20_000;
const MAX_CHARS = 256_000;
export function plainProblem(value) {
    let nodes = 0;
    let chars = 0;
    const walk = (v, depth) => {
        if (++nodes > MAX_NODES)
            return 'zu viele Werte';
        if (depth > MAX_DEPTH)
            return 'zu tief verschachtelt';
        if (v === null || typeof v === 'boolean')
            return null;
        if (typeof v === 'number')
            return Number.isFinite(v) ? null : 'keine endliche Zahl';
        if (typeof v === 'string')
            return (chars += v.length) > MAX_CHARS ? 'zu groß' : null;
        if (Array.isArray(v)) {
            for (let i = 0; i < v.length; i++) {
                const p = walk(v[i], depth + 1);
                if (p)
                    return p;
            }
            return null;
        }
        if (depth === 1 && v instanceof ArrayBuffer)
            return null;
        if (!isPlainObject(v))
            return 'kein reines JSON';
        for (const key of Object.keys(v)) {
            if (key === '__proto__')
                return 'unzulässiger Name';
            if ((chars += key.length) > MAX_CHARS)
                return 'zu groß';
            if (v[key] === undefined)
                continue;
            const p = walk(v[key], depth + 1);
            if (p)
                return p;
        }
        return null;
    };
    return walk(value, 0);
}
export function schemaProblem(schema, value, strict, path = '') {
    const fail = (why) => `${path || '/'}: ${why}`;
    if (value === null)
        return schema.nullable ? null : fail('fehlt');
    switch (schema.type) {
        case 'string':
            if (typeof value !== 'string')
                return fail('kein Text');
            if (schema.enum && !schema.enum.includes(value))
                return fail('unbekannter Wert');
            if (value.length > (schema.maxLength ?? Infinity) || value.length < (schema.minLength ?? 0))
                return fail('Länge');
            if (schema.pattern && !new RegExp(schema.pattern).test(value))
                return fail('Form');
            return null;
        case 'integer':
        case 'number':
            if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value)))
                return fail('keine Zahl');
            if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))
                return fail('Bereich');
            return null;
        case 'binary':
            if (!(value instanceof ArrayBuffer))
                return fail('kein ArrayBuffer');
            return value.byteLength === 0 || value.byteLength > (schema.maxBytes ?? 0) ? fail('Länge') : null;
        case 'boolean':
            return typeof value === 'boolean' ? null : fail('kein Ja/Nein');
        case 'array': {
            if (!Array.isArray(value))
                return fail('keine Liste');
            if (value.length > (schema.maxItems ?? Infinity))
                return fail('zu viele Einträge');
            for (let i = 0; i < value.length; i++) {
                const p = schemaProblem(schema.items ?? {}, value[i], strict, `${path}/${i}`);
                if (p)
                    return p;
            }
            return null;
        }
        case 'object': {
            if (!isPlainObject(value))
                return fail('kein Objekt');
            const props = schema.properties;
            if (!props)
                return null;
            for (const key of schema.required ?? [])
                if (!Object.hasOwn(value, key) || value[key] === undefined)
                    return `${path}/${key}: fehlt`;
            for (const key of Object.keys(value)) {
                if (value[key] === undefined)
                    continue;
                if (!Object.hasOwn(props, key)) {
                    if (strict)
                        return `${path}/${key}: unbekanntes Feld`;
                    continue;
                }
                const p = schemaProblem(props[key], value[key], strict, `${path}/${key}`);
                if (p)
                    return p;
            }
            return null;
        }
        default:
            return null;
    }
}

export const BRIDGE_VERSIONS = [1];
export const ERROR_CODES = {
    version_unsupported: 'Host und Plugin haben keine gemeinsame Version der Brücke',
    invalid_message: 'Nachricht hat nicht die Form einer Anfrage oder ist zu groß',
    invalid_params: 'Parameter passen nicht zum Schema der Methode',
    unknown_method: 'Diese Methode kennt der Host nicht (älteres clubforge)',
    missing_scope: 'Dem Plugin fehlt das nötige Recht',
    identity_none: 'Das Plugin ist ohne Identität installiert; diese Methode gibt es dann nicht',
    consent_required: 'Dafür fehlt die Zustimmung der Person, und sie wurde noch nicht gefragt; `identity.token` fragt sie',
    consent_denied: 'Die Person hat der Weitergabe oder dem Handeln in ihrem Namen nicht zugestimmt; bis zum Neuladen fragt die App nicht wieder',
    cancelled: 'Die Person hat den Dialog abgebrochen; für Links gilt das bis zum Neuladen',
    forbidden: 'Die Person darf das nicht',
    not_found: 'Nicht vorhanden oder für Plugin oder Person nicht sichtbar',
    conflict: 'Der Datensatz wurde inzwischen geändert',
    rejected: 'Der Server hat die Eingabe fachlich abgelehnt; `details.problem` nennt dessen Code',
    quota_exceeded: 'Speichergrenze des Plugins erreicht',
    rate_limited: 'Zu viele Anfragen; später erneut versuchen',
    busy: 'Es ist schon ein Dialog der App offen',
    offline: 'Keine Verbindung zum Server',
    unavailable: 'Funktion oder Modul ist hier nicht eingeschaltet',
    timeout: 'Keine Antwort in der vorgesehenen Zeit',
    closed: 'Die Brücke ist geschlossen',
    internal: 'Unerwarteter Fehler',
};
export class BridgeError extends Error {
    code;
    details;
    constructor(code, message, details) {
        super(message ?? ERROR_CODES[code]);
        this.name = 'BridgeError';
        this.code = code;
        this.details = details;
    }
}
const uuid = s.string(36, { min: 36, pattern: '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' });
const slug = s.string(40, { min: 1, pattern: '^[a-z][a-z0-9_-]*$' });
const iso = s.string(35, { min: 20, pattern: '^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(\\.\\d{1,6})?(Z|[+-]\\d\\d:\\d\\d)$' });
const cursor = s.string(500, { min: 1 });
export const HIDDEN = '\\u0000-\\u001F\\u007F-\\u009F\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5\\u180B-\\u180E\\u200B-\\u200F' +
    '\\u2028-\\u202E\\u2060-\\u206F\\u2800\\u3164\\uFEFF\\uFFA0\\uFFF9-\\uFFFB' +
    '\\uDB40-\\uDB43';
const color = s.string(9, { min: 4, pattern: '^#[0-9a-fA-F]{3,8}$' });
const ownerType = s.oneOf(['club', 'rudel', 'event', 'occurrence', 'member']);
const owner = s.object({ type: ownerType }, { id: uuid });
const recordOwner = s.object({ type: ownerType }, { id: s.nullable(uuid) });
const file = s.object({
    id: uuid,
    name: s.string(200),
    kind: s.oneOf(['image', 'file']),
    mime: s.string(100),
    size: s.integer(0, 1_000_000_000),
    width: s.nullable(s.integer(0, 100_000)),
    height: s.nullable(s.integer(0, 100_000)),
});
const record = s.object({
    id: uuid,
    collection: slug,
    owner: recordOwner,
    author: s.nullable(uuid),
    mine: s.nullable(s.boolean()),
    data: s.data(),
    version: s.integer(1, 2_147_483_647),
    created_at: iso,
    updated_at: iso,
}, {
    files: s.array(file, 20),
    name: s.string(200),
    event: s.object({ path: s.string(200), cancelled: s.boolean() }),
});
const someone = s.object({ person: s.nullable(uuid), display_name: s.string(200) });
const occurrence = s.object({
    id: uuid,
    event_id: uuid,
    title: s.string(200),
    start_at: iso,
    end_at: iso,
    all_day: s.boolean(),
    location: s.nullable(s.string(200)),
    cancelled_at: s.nullable(iso),
    cancel_reason: s.nullable(s.string(1000)),
    rudel_ids: s.array(uuid, 100),
    capacity: s.nullable(s.integer(0, 1_000_000)),
    going: s.integer(0, 1_000_000),
    maybe: s.integer(0, 1_000_000),
    waitlist: s.integer(0, 1_000_000),
}, {
    responsibles: s.array(someone, 200),
});
const count = s.nullable(s.integer(0, 100_000_000));
const rate = s.nullable(s.integer(0, 100));
const days = s.nullable(s.integer(0, 3650));
const period = s.string(7, { min: 4, pattern: '^\\d{4}(-(0[1-9]|1[0-2])|-Q[1-4])?$' });
const measures = {
    period,
    occurrences: s.integer(0, 1_000_000),
    cancelled: s.integer(0, 1_000_000),
    going: count,
    people: count,
    declined_late: count,
    attended: count,
    occupancy: rate,
    decline_rate: rate,
    attendance_rate: rate,
    lead_going: days,
    lead_declined: days,
};
const seriesRow = s.object({
    event_id: uuid,
    title: s.string(200),
    rudel_ids: s.array(uuid, 100),
    ...measures,
});
const totalRow = s.object({ ...measures, omitted: s.integer(0, 1_000_000) });
const commitmentRow = s.object({
    person: uuid,
    occurrence_id: uuid,
    event_id: uuid,
    status: s.oneOf(['going', 'maybe', 'declined', 'waitlist', 'removed']),
    previous: s.nullable(s.string(20)),
    at: iso,
}, { name: s.string(200) });
const context = s.object({
    plugin: s.object({ id: slug, version: s.string(40) }),
    locale: s.oneOf(['de', 'en']),
    theme: s.object({
        dark: s.boolean(),
        colors: s.object({ bg: color, surface: color, text: color, muted: color, border: color, primary: color, onPrimary: color, danger: color }),
    }),
}, {
    page: slug,
    slot: s.string(40),
    viewport: s.object({ width: s.integer(0, 100_000), height: s.integer(0, 100_000) }),
    subject: owner,
    group: s.object({ id: uuid, name: s.string(200), admin: s.boolean() }),
    target: s.string(100, { min: 1, pattern: '^[A-Za-z0-9_-]+$' }),
    settings: s.data(),
});
export const ACT_COMMANDS = [
    'commitment.set',
    'event.create',
    'event.update',
    'occurrence.update',
    'occurrence.cancel',
    'occurrence.set_responsibles',
    'news.create',
    'news.publish',
];
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const SLOW_MS = 300_000;
const method = (params, result, opts = {}) => ({
    params,
    result,
    scope: null,
    anonymous: false,
    interactive: false,
    slow: false,
    ...opts,
});
const none = s.object({});
const documentRef = { kind: slug, key: s.string(60, { min: 1, pattern: '^[A-Za-z0-9_-]+$' }) };
const documentState = s.object({
    state: s.oneOf(['off', 'none', 'waiting', 'stored', 'failed']),
    changed_at: s.nullable(iso),
    stored_at: s.nullable(iso),
    url: s.nullable(s.string(500)),
    folder: s.nullable(s.string(300)),
    access: s.nullable(s.object({ anyone: s.boolean(), domains: s.array(s.string(300), 500), groups: s.array(s.string(300), 500), people: s.integer(0, 1000) })),
});
export const APP_PATH = '^/(?![Pp][Ll][Uu][Gg][Ii][Nn][Ss](?:[/?]|$)|[Aa][Pp][Ii](?:[/?]|$)|[Jj][Oo][Ii][Nn](?:[/?]|$))(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*/?)?(?:\\?[A-Za-z0-9_=&.-]*)?$';
export const METHODS = {
    'context.get': method(none, context, { anonymous: true }),
    'identity.token': method(none, s.object({ token: s.string(4000), expires_at: iso }), { interactive: true }),
    'access.token': method(none, s.object({ token: s.string(4000), expires_at: iso }), { anonymous: true }),
    'records.list': method(s.object({ collection: slug }, { owner, mine: s.boolean(), cursor, limit: s.integer(1, 200) }), s.object({ records: s.array(record, 200), next_cursor: s.nullable(cursor) })),
    'records.get': method(s.object({ collection: slug, id: uuid }), record),
    'records.put': method(s.object({ collection: slug, owner: recordOwner, data: s.data() }, { id: uuid, key: s.string(64, { min: 1, pattern: '^[A-Za-z0-9_-]+$' }), version: s.integer(1, 2_147_483_647) }), record),
    'records.delete': method(s.object({ collection: slug, id: uuid }, { version: s.integer(1, 2_147_483_647) }), none),
    'files.upload': method(s.object({ collection: slug, name: s.string(200, { min: 1, pattern: `^[^${HIDDEN}]*$` }), data: s.binary(MAX_FILE_BYTES) }), file, { slow: true }),
    'files.read': method(s.object({ collection: slug, record: uuid, id: uuid }, { variant: s.oneOf(['full', 'preview']) }), s.object({ data: s.binary(MAX_FILE_BYTES), mime: s.string(100) }), { slow: true }),
    'events.list': method(s.object({ from: iso, to: iso }, { cursor, responsibles: s.boolean(), club: s.boolean() }), s.object({ occurrences: s.array(occurrence, 1000), next_cursor: s.nullable(cursor) }), {
        scope: 'events:read',
    }),
    'members.search': method(s.object({ query: s.string(100, { min: 2 }) }, { limit: s.integer(1, 50) }), s.object({ members: s.array(someone, 50) }), { scope: 'members:read' }),
    'members.check': method(s.object({ people: s.array(uuid, 200), year: s.integer(2000, 2200) }), s.object({ people: s.array(s.object({ person: uuid, fits: s.array(slug, 5), fails: s.array(slug, 5) }), 200) }), { scope: 'members:checks' }),
    'notify.send': method(s.object({ notice: slug }, { target: s.string(100, { min: 1, pattern: '^[A-Za-z0-9_-]+$' }) }), none),
    'documents.put': method(s.object({ ...documentRef, title: s.string(120, { min: 1, pattern: `^[^${HIDDEN}]*$` }), content: s.data() }, { year: s.integer(2000, 2200), final: s.boolean() }), documentState, {
        scope: 'documents:write',
    }),
    'documents.status': method(s.object(documentRef), documentState, { scope: 'documents:write' }),
    'documents.read': method(s.object(documentRef), s.object({ data: s.binary(MAX_FILE_BYTES), mime: s.string(100) }), { scope: 'documents:write', slow: true }),
    'groups.list': method(none, s.object({ groups: s.array(s.object({ id: uuid, name: s.string(200) }), 1000) }), { scope: 'groups:read' }),
    'stats.series': method(s.object({ period: s.oneOf(['month', 'quarter', 'year']), from: period, to: period }, { rudel_id: uuid }), s.object({ members: count, attendance: s.boolean(), rows: s.array(seriesRow, 5000), totals: s.array(totalRow, 500) }), { scope: 'stats:read' }),
    'stats.commitments': method(s.object({ from: iso, to: iso }, { cursor }), s.object({
        rows: s.array(commitmentRow, 5000),
        next_cursor: s.nullable(cursor),
        restricted: s.integer(0, 1_000_000),
    }), {
        scope: 'stats:pseudonymous',
    }),
    'act.run': method(s.object({ command: s.oneOf(ACT_COMMANDS), payload: s.data() }, { key: uuid }), s.object({ result: s.data() }), {
        scope: (p) => `act:${p.command}`,
        interactive: true,
    }),
    'ui.toast': method(s.object({ text: s.string(200, { min: 1, pattern: `^[^${HIDDEN}]*$` }) }, { kind: s.oneOf(['info', 'success', 'error']) }), none, { anonymous: true }),
    'ui.share': method(s.object({}, { text: s.string(500, { min: 1, pattern: `^[^${HIDDEN}]*$` }), target: s.string(100, { min: 1, pattern: '^[A-Za-z0-9_-]+$' }) }), none, { anonymous: true, interactive: true }),
    'ui.resize': method(s.object({ height: s.integer(0, 20_000) }), none, { anonymous: true }),
    'ui.navigate': method(s.object({ path: s.string(200, { min: 1, pattern: APP_PATH }) }), none, { anonymous: true }),
    'ui.openExternal': method(s.object({ url: s.string(500, { min: 10, pattern: `^https://[A-Za-z0-9.-]+(:\\d+)?([/?#][^\\s${HIDDEN}]*)?$` }) }), none, {
        anonymous: true,
        interactive: true,
    }),
};
export const EVENTS = { 'context.changed': context };
export const isMethod = (v) => typeof v === 'string' && Object.hasOwn(METHODS, v);

function mine(self, plugin) {
    const own = /^\/plugins\/([^/]+)\/([^/]+)\//.exec(self.location?.pathname ?? '');
    return !own || !isPlainObject(plugin) || (plugin.id === own[1] && plugin.version === own[2]);
}
const HELLO_EVERY_MS = 250;
let shared = null;
const asCode = (v) => (typeof v === 'string' && Object.hasOwn(ERROR_CODES, v) ? v : 'internal');
export function connect(options = {}) {
    if (options.self)
        return open(options.self, options);
    shared ??= open(window, options).catch((e) => {
        shared = null;
        throw e;
    });
    return shared;
}
function open(self, { timeoutMs = 10_000, callTimeoutMs = 30_000 }) {
    return new Promise((resolve, reject) => {
        const hello = { clubforge: 'plugin', type: 'hello', versions: [...BRIDGE_VERSIONS], nonce: Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('') };
        const send = () => self.parent.postMessage(hello, '*');
        const retry = setInterval(send, HELLO_EVERY_MS);
        const deadline = setTimeout(() => done(() => reject(new BridgeError('timeout'))), timeoutMs);
        const done = (then) => {
            clearInterval(retry);
            clearTimeout(deadline);
            self.removeEventListener('message', onMessage);
            then();
        };
        const onMessage = (e) => {
            const d = e.data;
            if (e.source !== self.parent || !isPlainObject(d) || d.clubforge !== 'host')
                return;
            if (d.type === 'refused')
                done(() => reject(new BridgeError(asCode(d.code), undefined, { versions: d.versions })));
            else if (d.type === 'welcome' && e.ports[0] && !mine(self, d.plugin)) {
                e.ports[0].close();
                done(() => reject(new BridgeError('closed')));
            }
            else if (d.type === 'welcome' && e.ports[0])
                done(() => resolve(bridge(e.ports[0], Number(d.version), callTimeoutMs)));
        };
        self.addEventListener('message', onMessage);
        send();
    });
}
function bridge(port, version, callTimeoutMs) {
    const waiting = new Map();
    const listeners = new Map();
    let next = 1;
    let closed = false;
    const shut = () => {
        if (closed)
            return;
        closed = true;
        port.close();
        for (const w of waiting.values()) {
            clearTimeout(w.timer);
            w.reject(new BridgeError('closed'));
        }
        waiting.clear();
    };
    port.onmessage = (e) => {
        const m = e.data;
        if (!isPlainObject(m) || m.v !== 1)
            return;
        if (m.closed === true)
            return shut();
        if (typeof m.event === 'string') {
            for (const l of listeners.get(m.event) ?? [])
                l(m.data);
            return;
        }
        const w = waiting.get(m.id);
        if (!w)
            return;
        waiting.delete(m.id);
        clearTimeout(w.timer);
        if (m.ok === true)
            return w.resolve(m.result);
        const error = isPlainObject(m.error) ? m.error : {};
        w.reject(new BridgeError(asCode(error.code), typeof error.message === 'string' ? error.message : undefined, isPlainObject(error.details) ? error.details : undefined));
    };
    return {
        version,
        call: (method, params) => new Promise((resolve, reject) => {
            if (closed)
                return reject(new BridgeError('closed'));
            const id = next++;
            const timer = METHODS[method]?.interactive
                ? undefined
                : setTimeout(() => {
                    waiting.delete(id);
                    reject(new BridgeError('timeout'));
                }, METHODS[method]?.slow ? Math.max(callTimeoutMs, SLOW_MS) : callTimeoutMs);
            waiting.set(id, { resolve, reject, timer });
            try {
                port.postMessage({ v: 1, id, method, params });
            }
            catch {
                clearTimeout(timer);
                waiting.delete(id);
                reject(new BridgeError('invalid_params'));
            }
        }),
        on: (event, listener) => {
            const set = listeners.get(event) ?? new Set();
            listeners.set(event, set.add(listener));
            return () => void set.delete(listener);
        },
        close: shut,
    };
}
