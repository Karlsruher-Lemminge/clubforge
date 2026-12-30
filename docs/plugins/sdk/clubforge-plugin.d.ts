/*!
 * clubforge-Plugin-SDK 0.1.0, Typen. Erzeugt aus packages/plugin-sdk, nicht von Hand ändern.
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
/**
 * Kleine Schemas für die Nachrichten der Brücke: ein JSON-Schema als Daten (daraus entsteht die Referenz) und der Typ
 * dazu. Bewusst ohne Bibliothek, weil das SDK als einzelne Module in jedem Plugin-Paket liegt.
 */
export type Json = null | boolean | number | string | Json[] | {
    [key: string]: Json;
};
export interface JsonSchema {
    type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'binary';
    description?: string;
    nullable?: boolean;
    enum?: readonly string[];
    pattern?: string;
    minLength?: number;
    maxLength?: number;
    minimum?: number;
    maximum?: number;
    items?: JsonSchema;
    maxItems?: number;
    properties?: Record<string, JsonSchema>;
    required?: string[];
    /** Nur bei `binary` */
    maxBytes?: number;
}
/** Schema mit dem Typ, den es beschreibt (`_type` gibt es nur für den Compiler) */
export interface Schema<T> {
    readonly json: JsonSchema;
    readonly _type?: T;
}
export type Infer<S> = S extends Schema<infer T> ? T : never;
type Shape = Record<string, Schema<unknown>>;
type Infers<S extends Shape> = {
    [K in keyof S]: Infer<S[K]>;
};
declare const s: {
    string: (max: number, opts?: {
        min?: number;
        pattern?: string;
    }) => Schema<string>;
    integer: (minimum: number, maximum: number) => Schema<number>;
    number: () => Schema<number>;
    boolean: () => Schema<boolean>;
    oneOf: <const T extends string>(values: readonly T[]) => Schema<T>;
    nullable: <T>(inner: Schema<T>) => Schema<T | null>;
    array: <T>(items: Schema<T>, maxItems: number) => Schema<T[]>;
    /** Inhalt einer Datei als `ArrayBuffer`; geht nur als eigener Parameter, nie in einem Objekt darin */
    binary: (maxBytes: number) => Schema<ArrayBuffer>;
    /** Beliebiges JSON-Objekt; Form und Größe prüft der Server gegen das Schema der Sammlung bzw. den Command */
    data: () => Schema<{
        [key: string]: Json;
    }>;
    object: <R extends Shape, O extends Shape = Record<never, never>>(required: R, optional?: O) => Schema<Infers<R> & Partial<Infers<O>>>;
};
export declare const isPlainObject: (v: unknown) => v is Record<string, unknown>;
/** Grenzen einer Nachricht. `NODES` begrenzt auch mehrfach verwiesene Teile: structured clone erhält Verweise und
 * Zyklen, ein Baum daraus kann exponentiell groß sein. */
declare const MAX_DEPTH = 16;
declare const MAX_NODES = 20000;
declare const MAX_CHARS = 256000;
/** Reines JSON innerhalb der Grenzen? Sonst der Grund. Ein `ArrayBuffer` darf nur direkt in einem Feld der obersten Ebene
 * stehen: Tiefer sähe ihn `schemaProblem` bei freiem JSON nicht, und als JSON verschwände er still. */
export declare function plainProblem(value: unknown): string | null;
/** Wert gegen das Schema prüfen; null oder „Pfad: Grund“. `strict` lehnt unbekannte Felder ab (Anfragen). Antworten
 * dürfen mehr enthalten, weil Version 1 nur ergänzt wird. */
export declare function schemaProblem(schema: JsonSchema, value: unknown, strict: boolean, path?: string): string | null;
export {};

/**
 * Brücken-Protokoll Version 1 (Entwurf Plugin-System § 7.2, ADR 0004): die einzige Quelle für Methoden, Nachrichten und
 * Fehlercodes. Host-Teil (`@clubforge/plugin-host`) und Client verwenden dieselben Tabellen.
 *
 * Ablauf: Der Rahmen meldet sich mit `Hello` bei seinem Elternfenster (kein Inhalt, deshalb Ziel `*`; ein Rahmen ohne
 * Ursprung kennt den des Hosts nicht). Der Host prüft `event.source` und antwortet mit `Welcome` samt `MessagePort`.
 * Alles Weitere läuft nur über diesen Port. Je Rahmen gibt es genau ein Dokument: Ein zweites beendet die Brücke, sonst
 * bekäme eine Seite, zu der das Plugin selbst weiterleitet, dessen Zugang.
 *
 * Das Protokoll kann sich mit einer neuen Version von clubforge ändern. Übergehe Ereignisse und Felder, die du nicht kennst.
 */
export declare const BRIDGE_VERSIONS: readonly [1];
export type BridgeVersion = (typeof BRIDGE_VERSIONS)[number];
/** Code → was er bedeutet (Texte für Entwickelnde; die App zeigt sie nicht an) */
export declare const ERROR_CODES: {
    readonly version_unsupported: "Host und Plugin haben keine gemeinsame Version der Brücke";
    readonly invalid_message: "Nachricht hat nicht die Form einer Anfrage oder ist zu groß";
    readonly invalid_params: "Parameter passen nicht zum Schema der Methode";
    readonly unknown_method: "Diese Methode kennt der Host nicht (älteres clubforge)";
    readonly missing_scope: "Dem Plugin fehlt das nötige Recht";
    readonly identity_none: "Das Plugin ist ohne Identität installiert; diese Methode gibt es dann nicht";
    readonly consent_required: "Dafür fehlt die Zustimmung der Person, und sie wurde noch nicht gefragt; `identity.token` fragt sie";
    readonly consent_denied: "Die Person hat der Weitergabe oder dem Handeln in ihrem Namen nicht zugestimmt; bis zum Neuladen fragt die App nicht wieder";
    readonly cancelled: "Die Person hat den Dialog abgebrochen; für Links gilt das bis zum Neuladen";
    readonly forbidden: "Die Person darf das nicht";
    readonly not_found: "Nicht vorhanden oder für Plugin oder Person nicht sichtbar";
    readonly conflict: "Der Datensatz wurde inzwischen geändert";
    readonly rejected: "Der Server hat die Eingabe fachlich abgelehnt; `details.problem` nennt dessen Code";
    readonly quota_exceeded: "Speichergrenze des Plugins erreicht";
    readonly rate_limited: "Zu viele Anfragen; später erneut versuchen";
    readonly busy: "Es ist schon ein Dialog der App offen";
    readonly offline: "Keine Verbindung zum Server";
    readonly unavailable: "Funktion oder Modul ist hier nicht eingeschaltet";
    readonly timeout: "Keine Antwort in der vorgesehenen Zeit";
    readonly closed: "Die Brücke ist geschlossen";
    readonly internal: "Unerwarteter Fehler";
};
export type ErrorCode = keyof typeof ERROR_CODES;
export declare class BridgeError extends Error {
    readonly code: ErrorCode;
    readonly details: Record<string, unknown> | undefined;
    constructor(code: ErrorCode, message?: string, details?: Record<string, unknown>);
}
/** Steuer- und Richtungszeichen, Umbrüche und Unsichtbares, für eine Zeichenklasse: Was die App anzeigt, sähe sonst aus
 * wie von ihr selbst. Gleich `_HIDDEN` in server/clubforge/plugins/manifest.py; am Ende die Tag-Zeichen als Ersatzpaare. */
export declare const HIDDEN: string;
/** Datei an einem Datensatz. Bilder kommen neu kodiert als WebP zurück, ohne Aufnahmeort */
declare const file: Schema<{
    id: string;
    name: string;
    kind: "image" | "file";
    mime: string;
    size: number;
    width: number | null;
    height: number | null;
} & Partial<{}>>;
declare const record: Schema<{
    id: string;
    collection: string;
    owner: {
        type: "club" | "rudel" | "event" | "occurrence" | "member";
    } & Partial<{
        id: string | null;
    }>;
    author: string | null;
    mine: boolean | null;
    data: {
        [key: string]: Json;
    };
    version: number;
    created_at: string;
    updated_at: string;
} & Partial<{
    files: ({
        id: string;
        name: string;
        kind: "image" | "file";
        mime: string;
        size: number;
        width: number | null;
        height: number | null;
    } & Partial<{}>)[];
    name: string;
    event: {
        path: string;
        cancelled: boolean;
    } & Partial<{}>;
}>>;
/** Ohne Identität liefert der Host nur `plugin`, `locale`, `theme` und `settings`; die sind für alle gleich. */
declare const context: Schema<{
    plugin: {
        id: string;
        version: string;
    } & Partial<{}>;
    locale: "de" | "en";
    theme: {
        dark: boolean;
        colors: {
            bg: string;
            surface: string;
            text: string;
            muted: string;
            border: string;
            primary: string;
            onPrimary: string;
            danger: string;
        } & Partial<{}>;
    } & Partial<{}>;
} & Partial<{
    page: string;
    slot: string;
    viewport: {
        width: number;
        height: number;
    } & Partial<{}>;
    subject: {
        type: "club" | "rudel" | "event" | "occurrence" | "member";
    } & Partial<{
        id: string;
    }>;
    group: {
        id: string;
        name: string;
        admin: boolean;
    } & Partial<{}>;
    target: string;
    settings: {
        [key: string]: Json;
    };
}>>;
/** Positivliste für „im Namen von“ (§ 6.2); gleich `clubforge.plugins.scopes.ACT_COMMANDS` */
export declare const ACT_COMMANDS: readonly ["commitment.set", "event.create", "event.update", "occurrence.update", "occurrence.cancel", "occurrence.set_responsibles", "news.create", "news.publish"];
export interface Method<P, R> {
    params: Schema<P>;
    result: Schema<R>;
    /** Recht, das die Methode verlangt; durchgesetzt wird es auf dem Server, der Host lehnt nur früher ab */
    scope: string | ((params: P) => string) | null;
    /** Auch für Plugins ohne Identität */
    anonymous: boolean;
    /** Öffnet einen Dialog der App: höchstens einer zugleich, der Client wartet ohne Frist */
    interactive: boolean;
    /** Überträgt Dateien: Der Client wartet `SLOW_MS` statt der üblichen Frist */
    slow: boolean;
}
/** Größte Datei; Bilder nimmt der Server nur bis 10 MB */
export declare const MAX_FILE_BYTES: number;
export declare const SLOW_MS = 300000;
/** Pfad in der App: kein leerer Teil (`//host`), keiner mit Punkt am Anfang (`/.//host`), nichts unter `/plugins`,
 * `/api` und `/join` (verbindet mit einem anderen Verein), auch nicht groß geschrieben. Dieselbe Regel gilt für `url` bei `POST /notify`. */
export declare const APP_PATH = "^/(?![Pp][Ll][Uu][Gg][Ii][Nn][Ss](?:[/?]|$)|[Aa][Pp][Ii](?:[/?]|$)|[Jj][Oo][Ii][Nn](?:[/?]|$))(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*/?)?(?:\\?[A-Za-z0-9_=&.-]*)?$";
export declare const METHODS: {
    'context.get': Method<{} & Partial<{}>, {
        plugin: {
            id: string;
            version: string;
        } & Partial<{}>;
        locale: "de" | "en";
        theme: {
            dark: boolean;
            colors: {
                bg: string;
                surface: string;
                text: string;
                muted: string;
                border: string;
                primary: string;
                onPrimary: string;
                danger: string;
            } & Partial<{}>;
        } & Partial<{}>;
    } & Partial<{
        page: string;
        slot: string;
        viewport: {
            width: number;
            height: number;
        } & Partial<{}>;
        subject: {
            type: "club" | "rudel" | "event" | "occurrence" | "member";
        } & Partial<{
            id: string;
        }>;
        group: {
            id: string;
            name: string;
            admin: boolean;
        } & Partial<{}>;
        target: string;
        settings: {
            [key: string]: Json;
        };
    }>>;
    'identity.token': Method<{} & Partial<{}>, {
        token: string;
        expires_at: string;
    } & Partial<{}>>;
    'access.token': Method<{} & Partial<{}>, {
        token: string;
        expires_at: string;
    } & Partial<{}>>;
    'records.list': Method<{
        collection: string;
    } & Partial<{
        owner: {
            type: "club" | "rudel" | "event" | "occurrence" | "member";
        } & Partial<{
            id: string;
        }>;
        mine: boolean;
        cursor: string;
        limit: number;
    }>, {
        records: ({
            id: string;
            collection: string;
            owner: {
                type: "club" | "rudel" | "event" | "occurrence" | "member";
            } & Partial<{
                id: string | null;
            }>;
            author: string | null;
            mine: boolean | null;
            data: {
                [key: string]: Json;
            };
            version: number;
            created_at: string;
            updated_at: string;
        } & Partial<{
            files: ({
                id: string;
                name: string;
                kind: "image" | "file";
                mime: string;
                size: number;
                width: number | null;
                height: number | null;
            } & Partial<{}>)[];
            name: string;
            event: {
                path: string;
                cancelled: boolean;
            } & Partial<{}>;
        }>)[];
        next_cursor: string | null;
    } & Partial<{}>>;
    'records.get': Method<{
        collection: string;
        id: string;
    } & Partial<{}>, {
        id: string;
        collection: string;
        owner: {
            type: "club" | "rudel" | "event" | "occurrence" | "member";
        } & Partial<{
            id: string | null;
        }>;
        author: string | null;
        mine: boolean | null;
        data: {
            [key: string]: Json;
        };
        version: number;
        created_at: string;
        updated_at: string;
    } & Partial<{
        files: ({
            id: string;
            name: string;
            kind: "image" | "file";
            mime: string;
            size: number;
            width: number | null;
            height: number | null;
        } & Partial<{}>)[];
        name: string;
        event: {
            path: string;
            cancelled: boolean;
        } & Partial<{}>;
    }>>;
    'records.put': Method<{
        collection: string;
        owner: {
            type: "club" | "rudel" | "event" | "occurrence" | "member";
        } & Partial<{
            id: string | null;
        }>;
        data: {
            [key: string]: Json;
        };
    } & Partial<{
        id: string;
        key: string;
        version: number;
    }>, {
        id: string;
        collection: string;
        owner: {
            type: "club" | "rudel" | "event" | "occurrence" | "member";
        } & Partial<{
            id: string | null;
        }>;
        author: string | null;
        mine: boolean | null;
        data: {
            [key: string]: Json;
        };
        version: number;
        created_at: string;
        updated_at: string;
    } & Partial<{
        files: ({
            id: string;
            name: string;
            kind: "image" | "file";
            mime: string;
            size: number;
            width: number | null;
            height: number | null;
        } & Partial<{}>)[];
        name: string;
        event: {
            path: string;
            cancelled: boolean;
        } & Partial<{}>;
    }>>;
    'records.delete': Method<{
        collection: string;
        id: string;
    } & Partial<{
        version: number;
    }>, {} & Partial<{}>>;
    'files.upload': Method<{
        collection: string;
        name: string;
        data: ArrayBuffer;
    } & Partial<{}>, {
        id: string;
        name: string;
        kind: "image" | "file";
        mime: string;
        size: number;
        width: number | null;
        height: number | null;
    } & Partial<{}>>;
    'files.read': Method<{
        collection: string;
        record: string;
        id: string;
    } & Partial<{
        variant: "full" | "preview";
    }>, {
        data: ArrayBuffer;
        mime: string;
    } & Partial<{}>>;
    'events.list': Method<{
        from: string;
        to: string;
    } & Partial<{
        cursor: string;
        responsibles: boolean;
        club: boolean;
    }>, {
        occurrences: ({
            id: string;
            event_id: string;
            title: string;
            start_at: string;
            end_at: string;
            all_day: boolean;
            location: string | null;
            cancelled_at: string | null;
            cancel_reason: string | null;
            rudel_ids: string[];
            capacity: number | null;
            going: number;
            maybe: number;
            waitlist: number;
        } & Partial<{
            responsibles: ({
                person: string | null;
                display_name: string;
            } & Partial<{}>)[];
        }>)[];
        next_cursor: string | null;
    } & Partial<{}>>;
    'members.search': Method<{
        query: string;
    } & Partial<{
        limit: number;
    }>, {
        members: ({
            person: string | null;
            display_name: string;
        } & Partial<{}>)[];
    } & Partial<{}>>;
    'members.check': Method<{
        people: string[];
        year: number;
    } & Partial<{}>, {
        people: ({
            person: string;
            fits: string[];
            fails: string[];
        } & Partial<{}>)[];
    } & Partial<{}>>;
    'notify.send': Method<{
        notice: string;
    } & Partial<{
        target: string;
    }>, {} & Partial<{}>>;
    'documents.put': Method<{
        title: string;
        content: {
            [key: string]: Json;
        };
        kind: string;
        key: string;
    } & Partial<{
        year: number;
        final: boolean;
    }>, {
        state: "off" | "none" | "waiting" | "stored" | "failed";
        changed_at: string | null;
        stored_at: string | null;
        url: string | null;
        folder: string | null;
        access: ({
            anyone: boolean;
            domains: string[];
            groups: string[];
            people: number;
        } & Partial<{}>) | null;
    } & Partial<{}>>;
    'documents.status': Method<{
        kind: string;
        key: string;
    } & Partial<{}>, {
        state: "off" | "none" | "waiting" | "stored" | "failed";
        changed_at: string | null;
        stored_at: string | null;
        url: string | null;
        folder: string | null;
        access: ({
            anyone: boolean;
            domains: string[];
            groups: string[];
            people: number;
        } & Partial<{}>) | null;
    } & Partial<{}>>;
    'documents.read': Method<{
        kind: string;
        key: string;
    } & Partial<{}>, {
        data: ArrayBuffer;
        mime: string;
    } & Partial<{}>>;
    'groups.list': Method<{} & Partial<{}>, {
        groups: ({
            id: string;
            name: string;
        } & Partial<{}>)[];
    } & Partial<{}>>;
    'stats.series': Method<{
        period: "year" | "month" | "quarter";
        from: string;
        to: string;
    } & Partial<{
        rudel_id: string;
    }>, {
        members: number | null;
        attendance: boolean;
        rows: ({
            period: string;
            occurrences: number;
            cancelled: number;
            going: number | null;
            people: number | null;
            declined_late: number | null;
            attended: number | null;
            occupancy: number | null;
            decline_rate: number | null;
            attendance_rate: number | null;
            lead_going: number | null;
            lead_declined: number | null;
            event_id: string;
            title: string;
            rudel_ids: string[];
        } & Partial<{}>)[];
        totals: ({
            omitted: number;
            period: string;
            occurrences: number;
            cancelled: number;
            going: number | null;
            people: number | null;
            declined_late: number | null;
            attended: number | null;
            occupancy: number | null;
            decline_rate: number | null;
            attendance_rate: number | null;
            lead_going: number | null;
            lead_declined: number | null;
        } & Partial<{}>)[];
    } & Partial<{}>>;
    'stats.commitments': Method<{
        from: string;
        to: string;
    } & Partial<{
        cursor: string;
    }>, {
        rows: ({
            person: string;
            occurrence_id: string;
            event_id: string;
            status: "going" | "maybe" | "waitlist" | "declined" | "removed";
            previous: string | null;
            at: string;
        } & Partial<{
            name: string;
        }>)[];
        next_cursor: string | null;
        restricted: number;
    } & Partial<{}>>;
    'act.run': Method<{
        command: "commitment.set" | "event.create" | "event.update" | "occurrence.update" | "occurrence.cancel" | "occurrence.set_responsibles" | "news.create" | "news.publish";
        payload: {
            [key: string]: Json;
        };
    } & Partial<{
        key: string;
    }>, {
        result: {
            [key: string]: Json;
        };
    } & Partial<{}>>;
    'ui.toast': Method<{
        text: string;
    } & Partial<{
        kind: "info" | "success" | "error";
    }>, {} & Partial<{}>>;
    'ui.share': Method<{} & Partial<{
        text: string;
        target: string;
    }>, {} & Partial<{}>>;
    'ui.resize': Method<{
        height: number;
    } & Partial<{}>, {} & Partial<{}>>;
    'ui.navigate': Method<{
        path: string;
    } & Partial<{}>, {} & Partial<{}>>;
    'ui.openExternal': Method<{
        url: string;
    } & Partial<{}>, {} & Partial<{}>>;
};
export type MethodName = keyof typeof METHODS;
export type Params<M extends MethodName> = Infer<(typeof METHODS)[M]['params']>;
export type Result<M extends MethodName> = Infer<(typeof METHODS)[M]['result']>;
export type Context = Infer<typeof context>;
export type PluginRecord = Infer<typeof record>;
export type PluginFile = Infer<typeof file>;
/** Ereignisse vom Host, ohne Antwort */
export declare const EVENTS: {
    'context.changed': Schema<{
        plugin: {
            id: string;
            version: string;
        } & Partial<{}>;
        locale: "de" | "en";
        theme: {
            dark: boolean;
            colors: {
                bg: string;
                surface: string;
                text: string;
                muted: string;
                border: string;
                primary: string;
                onPrimary: string;
                danger: string;
            } & Partial<{}>;
        } & Partial<{}>;
    } & Partial<{
        page: string;
        slot: string;
        viewport: {
            width: number;
            height: number;
        } & Partial<{}>;
        subject: {
            type: "club" | "rudel" | "event" | "occurrence" | "member";
        } & Partial<{
            id: string;
        }>;
        group: {
            id: string;
            name: string;
            admin: boolean;
        } & Partial<{}>;
        target: string;
        settings: {
            [key: string]: Json;
        };
    }>>;
};
export type EventName = keyof typeof EVENTS;
export declare const isMethod: (v: unknown) => v is MethodName;
/** Rahmen → Fenster des Hosts. `nonce` unterscheidet eine Wiederholung vom zweiten Dokument. */
export interface Hello {
    clubforge: 'plugin';
    type: 'hello';
    versions: number[];
    nonce: string;
}
/** Host → Rahmen, mit dem Port als einzigem übertragenen Objekt */
export interface Welcome {
    clubforge: 'host';
    type: 'welcome';
    version: BridgeVersion;
    /** Für wen die Brücke ist; `connect()` nimmt sie nur im Paket dieses Plugins an. Ohne SDK selbst vergleichen: Leitet
     * ein Plugin sofort weiter, steht im Rahmen schon die Seite eines anderen. */
    plugin?: {
        id: string;
        version: string;
    };
}
export interface Refused {
    clubforge: 'host';
    type: 'refused';
    code: ErrorCode;
    versions: number[];
}
export interface Request {
    v: 1;
    id: number;
    method: string;
    params: unknown;
}
export type Response = {
    v: 1;
    id: number;
    ok: true;
    result: unknown;
} | {
    v: 1;
    id: number;
    ok: false;
    error: {
        code: ErrorCode;
        message: string;
        details?: Record<string, unknown>;
    };
};
export interface HostEvent {
    v: 1;
    event: string;
    data: unknown;
}
export {};

/** Plugin-Seite der Brücke: `connect()` im Rahmen aufrufen, danach `bridge.call('context.get', {})`. */
export interface Bridge {
    readonly version: number;
    call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>;
    /** Abonnieren; der Rückgabewert meldet wieder ab */
    on(event: EventName, listener: (context: Context) => void): () => void;
    close(): void;
}
export interface ConnectOptions {
    /** Frist für die Verbindung, danach `timeout` */
    timeoutMs?: number;
    /** Frist je Aufruf; Methoden mit Dialog warten unbegrenzt */
    callTimeoutMs?: number;
    /** Nur für Tests */
    self?: Window;
}
/** Verbindet einmal je Dokument; weitere Aufrufe bekommen dieselbe Brücke. */
export declare function connect(options?: ConnectOptions): Promise<Bridge>;
export {};
