FROM ghcr.io/astral-sh/uv:python3.15-trixie-slim

WORKDIR /app/backend

ENV UV_LINK_MODE=copy
ENV PATH="/app/backend/.venv/bin:$PATH"

COPY backend/pyproject.toml backend/uv.lock ./

RUN uv sync --frozen --no-dev --no-install-project

COPY backend/app ./app
COPY backend/alembic ./alembic
COPY backend/alembic.ini ./alembic.ini

RUN groupadd --system app && \
    useradd --system --gid app --home-dir /app/backend app && \
    mkdir -p /app/backend/media && \
    chown -R app:app /app/backend

USER app

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]