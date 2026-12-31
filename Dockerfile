# clubforge – ein Image für Server, Web-App und Betriebsdateien (unabhängig vom Verein).
#   /app                  Server (FastAPI, Worker, Alembic)
#   /opt/clubforge/web    statischer Web-Export; der Compose-Dienst `web` kopiert ihn in das Volume für Caddy
#   /opt/clubforge/deploy Compose-Dateien, Caddy, Zitadel, PowerSync, Skripte: so kommt ein Server ohne Git zu ihnen
# Vereinsname, Farben und Logo stehen nicht im Image: Server und Web-App lesen sie zur Laufzeit (Instanz-Manifest).
# Bauen (Repo-Wurzel):  docker build -t clubforge:dev .
# Testabhängigkeiten (pytest, hypothesis, ruff) stehen nur im Ziel `test` (Compose-Dienst tests), nie im Laufzeit-Image.
# Basis-Images mit Tag und Digest der Manifestliste (amd64 und arm64); aktualisieren mit docker buildx imagetools inspect.

# Der Web-Export ist reines JavaScript/HTML und für beide Architekturen gleich: er wird einmal auf der Bauplattform
# erzeugt (kein Expo/pnpm unter Emulation) und in jedes Plattform-Image kopiert.
FROM --platform=$BUILDPLATFORM node:22.20.0-bookworm-slim@sha256:b21fe589dfbe5cc39365d0544b9be3f1f33f55f3c86c87a76ff65a02f8f5848e AS web
RUN corepack enable && corepack prepare pnpm@10.18.0 --activate
WORKDIR /repo
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/plugin-host/package.json packages/plugin-host/
COPY packages/plugin-sdk/package.json packages/plugin-sdk/
COPY apps/mobile/package.json apps/mobile/
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps/mobile apps/mobile
WORKDIR /repo/apps/mobile
# Commit-Kurz-ID für „Über die App“. Vereinsmarke: nur als Rückfall für lokale Entwicklung (EXPO_PUBLIC_CLUB_*), nicht
# für Images, die Vereinen ausgeliefert werden.
ARG CF_BUILD=
ENV EXPO_PUBLIC_BUILD=$CF_BUILD EXPO_NO_TELEMETRY=1 CI=1
RUN pnpm run export:web
# Skript der Seite /plugins/open, die der Server ausliefert (clubforge/plugins/handoff.py)
RUN node scripts/build-plugin-open.mjs /repo/plugin-open.js

FROM ghcr.io/astral-sh/uv:0.8.22@sha256:9874eb7afe5ca16c363fe80b294fe700e460df29a55532bbfea234a0f12eddb1 AS uv

# Server ohne Web-Export: Grundlage für das Laufzeit-Image und für das Testziel
FROM python:3.13.8-slim-trixie@sha256:087a9f3b880e8b2c7688debb9df2a5106e060225ebd18c264d5f1d7a73399db0 AS server

COPY --from=uv /uv /uvx /bin/
# pdftoppm (poppler-utils) für die PDF-Vorschau im Worker, age für die Kopie der Einstellungen (config_history.py);
# nur die Programme, ohne empfohlene Pakete
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils age && rm -rf /var/lib/apt/lists/*
# Ohne uv-Cache: er bliebe sonst als ungenutzter Ballast im Layer (rund 300 MB)
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/venv PATH="/venv/bin:$PATH" UV_NO_CACHE=1 \
    PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
# onnxruntime meldet sonst ab Werk Nutzungsdaten an Microsoft (semantische Suche, Gesichtsprüfung)
ENV ORT_DISABLE_TELEMETRY=1

WORKDIR /app
COPY server/pyproject.toml server/uv.lock ./
RUN uv sync --frozen --no-install-project --no-dev
COPY server/ .
RUN uv sync --frozen --no-dev
# clubforge-Symbol für das Web-App-Manifest, wenn die Vereinsmarke kein Rasterbild hat (webapp.py); Quelle bleibt
# apps/mobile/assets/brand (scripts/build-brand-assets.sh)
COPY apps/mobile/assets/brand/icon.png clubforge/brand/icon.png

# /pushgw: Volume des Push-Gateways (Compose-Dienst push-gateway), übernimmt beim Anlegen den Eigentümer
# /video: Austausch zwischen Worker (uid 10001) und Dienst video (uid 10003); das Volume übernimmt die Rechte. Ohne
# Sticky-Bit, weil jede Seite die Dateien der anderen löscht
RUN useradd --system --uid 10001 clubforge && mkdir -p /keys /pushgw /video && chown clubforge /keys /pushgw \
    && chmod 0777 /video
USER clubforge

# Version und Commit-Kurz-ID des Builds (CI: --build-arg; ohne Angabe gilt VERSION aus dem Quelltext)
ARG CF_VERSION=
ARG CF_BUILD=
ENV CF_VERSION=$CF_VERSION CF_BUILD=$CF_BUILD

# Umwandeln von Videos (Compose-Dienst video, Profil video; Tag `…-video`): Server plus ffmpeg. Eigenes Image, weil ffmpeg
# mit seinen Bibliotheken rund 430 MB braucht und die meisten Vereine ohne Videos auskommen.
FROM server AS video
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
USER clubforge

# Server-Tests (Compose-Dienst tests): Server mit ffmpeg plus Gruppe dev. Der uv-Cache liegt nur im Build-Cache.
FROM video AS test
USER root
RUN --mount=type=cache,id=clubforge-uv,target=/uv-cache env -u UV_NO_CACHE UV_CACHE_DIR=/uv-cache uv sync --frozen
USER clubforge

# Laufzeit-Image (Standardziel): Server, Web-Export, Betriebsdateien
FROM server AS runtime
COPY --from=web /repo/apps/mobile/dist /opt/clubforge/web
COPY --from=web /repo/plugin-open.js clubforge/plugins/open.js
COPY deploy /opt/clubforge/deploy
COPY VERSION /opt/clubforge/deploy/VERSION
