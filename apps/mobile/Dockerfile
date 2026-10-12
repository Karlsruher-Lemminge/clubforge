# Statischer Web-Export der App (SPEC-v2 § 3.1). Ergebnis landet in /out (Volume, ausgeliefert von Caddy).
FROM node:22.20.0-bookworm-slim AS build
RUN corepack enable && corepack prepare pnpm@10.18.0 --activate
WORKDIR /repo
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/core/package.json packages/core/
COPY apps/mobile/package.json apps/mobile/
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps/mobile apps/mobile
# Logo und weitere Markenwerte des Vereins (EXPO_PUBLIC_CLUB_LOGO=/branding/<datei>)
COPY deploy/branding apps/mobile/public/branding
WORKDIR /repo/apps/mobile
ENV EXPO_NO_TELEMETRY=1 CI=1
RUN pnpm run export:web

FROM busybox:1.37.0
COPY --from=build /repo/apps/mobile/dist /dist
# Beim Start den Export ins Volume kopieren (alte Dateien zuerst entfernen)
CMD ["sh", "-c", "rm -rf /out/* && cp -a /dist/. /out/ && echo Web-Export bereit"]
