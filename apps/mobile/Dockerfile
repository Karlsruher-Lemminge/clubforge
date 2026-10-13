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
# Vereinsmarke der Web-App (Build-Argumente, Werte aus deploy/.env); Logo und Favicon liegen unter deploy/branding
ARG CLUB_NAME=Clubforge
ARG CLUB_LOGO=
ARG CLUB_FAVICON=
ARG CLUB_PRIMARY=
ARG CLUB_DARK=
ARG CLUB_ACCENT=
ARG CLUB_SIGNAL=
ARG CF_BUILD=
ENV EXPO_PUBLIC_BUILD=$CF_BUILD
ENV EXPO_NO_TELEMETRY=1 CI=1 EXPO_PUBLIC_CLUB_NAME=$CLUB_NAME EXPO_PUBLIC_CLUB_LOGO=$CLUB_LOGO \
    EXPO_PUBLIC_CLUB_PRIMARY=$CLUB_PRIMARY EXPO_PUBLIC_CLUB_DARK=$CLUB_DARK EXPO_PUBLIC_CLUB_ACCENT=$CLUB_ACCENT \
    EXPO_PUBLIC_CLUB_SIGNAL=$CLUB_SIGNAL
RUN pnpm run export:web
# Favicon: Expo kennt für Web nur PNG, ein SVG aus deploy/branding hängt der Build in den Kopf der Seite
RUN if [ -n "$CLUB_FAVICON" ]; then sed -i "s#</head>#<link rel=\"icon\" href=\"$CLUB_FAVICON\">\n</head>#" dist/index.html; fi

FROM busybox:1.37.0
COPY --from=build /repo/apps/mobile/dist /dist
# Beim Start den Export ins Volume kopieren (alte Dateien zuerst entfernen)
CMD ["sh", "-c", "rm -rf /out/* && cp -a /dist/. /out/ && echo Web-Export bereit"]
