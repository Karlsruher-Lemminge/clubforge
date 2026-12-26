# Der Dienst als Container neben clubforge (docs/plugins/betrieb.md#dienst-neben-clubforge):
#   docker build -t merkzettel:1.0.0 .
# clubforge gibt HOST, PORT, DATA_DIR und den Zugang mit. Nur /data und /tmp sind beschreibbar.
FROM python:3.14-alpine
WORKDIR /app
COPY clubforge_api.py dienst.py ed25519.py ./
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
CMD ["python", "dienst.py", "start"]
