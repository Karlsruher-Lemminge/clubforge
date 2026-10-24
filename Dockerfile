# clubforge – ein Image für Server, Web-App und Betriebsdateien (unabhängig vom Verein).
#   /app                  Server (FastAPI, Worker, Alembic, Tests)
#   /opt/clubforge/web    statischer Web-Export; der Compose-Dienst `web` kopiert ihn in das Volume für Caddy
#   /opt/clubforge/deploy Compose-Dateien, Caddy, Zitadel, PowerSync, Skripte: so kommt ein Server ohne Git zu ihnen
# Vereinsname, Farben und Logo stehen nicht im Image: Server und Web-App lesen sie zur Laufzeit (Instanz-Manifest).
# Bauen (Repo-Wurzel):  docker build -t clubforge:dev .

# Der Web-Export ist reines JavaScript/HTML und für beide Architekturen gleich: er wird einmal auf der Bauplattform
# erzeugt (kein Expo/pnpm unter Emulation) und in jedes Plattform-Image kopiert.
FROM --platform=$BUILDPLATFORM node:22.20.0-bookworm-slim AS web
RUN corepack enable && corepack prepare pnpm@10.18.0 --activate
WORKDIR /repo
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/core/package.json packages/core/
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

FROM python:3.13.8-slim-trixie

COPY --from=ghcr.io/astral-sh/uv:0.8.22 /uv /uvx /bin/
# pdftoppm (poppler-utils) für die PDF-Vorschau im Worker; nur das Programm, ohne empfohlene Pakete
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils && rm -rf /var/lib/apt/lists/*
# Ohne uv-Cache: er bliebe sonst als ungenutzter Ballast im Layer (rund 300 MB)
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/venv PATH="/venv/bin:$PATH" UV_NO_CACHE=1 \
    PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1

WORKDIR /app
COPY server/pyproject.toml server/uv.lock ./
RUN uv sync --frozen --no-install-project --group dev
COPY server/ .
RUN uv sync --frozen --group dev
# clubforge-Symbol für das Web-App-Manifest, wenn die Vereinsmarke kein Rasterbild hat (webapp.py); Quelle bleibt
# apps/mobile/assets/brand (scripts/build-brand-assets.sh)
COPY apps/mobile/assets/brand/icon.png clubforge/brand/icon.png

COPY --from=web /repo/apps/mobile/dist /opt/clubforge/web
COPY deploy /opt/clubforge/deploy
COPY VERSION /opt/clubforge/deploy/VERSION

RUN useradd --system --uid 10001 clubforge && mkdir -p /keys && chown clubforge /keys
USER clubforge

# Version und Commit-Kurz-ID des Builds (CI: --build-arg; ohne Angabe gilt VERSION aus dem Quelltext)
ARG CF_VERSION=
ARG CF_BUILD=
ENV CF_VERSION=$CF_VERSION CF_BUILD=$CF_BUILD
