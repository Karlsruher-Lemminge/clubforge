#!/bin/sh
# Erzeugt die PNGs der clubforge-Marke aus den SVGs in assets/brand/ (macOS: rsvg-convert aus librsvg, sips).
# Aufruf: apps/mobile/scripts/build-brand-assets.sh
set -eu
cd "$(dirname "$0")/../assets/brand"
png() { rsvg-convert -w "$2" -h "$2" "$1" -o "$3"; }
# iOS-Icon: 1024 px, ganzflächig, ohne Alphakanal (Umweg über JPEG entfernt ihn)
png icon.svg 1024 icon.tmp.png
sips -s format jpeg -s formatOptions 100 icon.tmp.png --out icon.tmp.jpg >/dev/null
sips -s format png icon.tmp.jpg --out icon.png >/dev/null
rm -f icon.tmp.png icon.tmp.jpg
png icon-foreground.svg 1024 icon-foreground.png
png icon-monochrome.svg 1024 icon-monochrome.png
# Startbild: Kachel mit Logo, Hintergrund setzt expo-splash-screen (hell/dunkel in app.config.ts)
png logo.svg 512 splash.png
