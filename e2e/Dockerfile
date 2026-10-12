# End-to-End-Tests gegen den laufenden Stack (Browser im Container, arm64-fähig)
FROM mcr.microsoft.com/playwright:v1.55.0-noble
WORKDIR /e2e
COPY package.json ./
RUN npm install --no-audit --no-fund
COPY . .
CMD ["npx", "playwright", "test"]
