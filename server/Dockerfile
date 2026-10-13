FROM python:3.13.8-slim-trixie

COPY --from=ghcr.io/astral-sh/uv:0.8.22 /uv /uvx /bin/
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/venv PATH="/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1

WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-install-project --group dev
COPY . .
RUN uv sync --frozen --group dev

RUN useradd --system --uid 10001 clubforge && mkdir -p /keys && chown clubforge /keys
USER clubforge

# Version und Commit-Kurz-ID des Builds (CI: --build-arg; ohne Angabe gilt VERSION aus dem Quelltext)
ARG CF_VERSION=
ARG CF_BUILD=
ENV CF_VERSION=$CF_VERSION CF_BUILD=$CF_BUILD
