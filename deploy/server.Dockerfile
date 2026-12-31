FROM ghcr.io/astral-sh/uv:python3.13-trixie-slim AS build
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON=/usr/local/bin/python3
WORKDIR /app
COPY pyproject.toml uv.lock ./
COPY core/python/pyproject.toml core/python/
COPY server/pyproject.toml server/
# On its own, so that a change to the code does not install every dependency again.
RUN uv sync --locked --package waypoint-server --no-default-groups --no-install-workspace
COPY core/python core/python
COPY server server
RUN uv sync --locked --package waypoint-server --no-default-groups --no-editable

FROM python:3.13-slim-trixie
RUN useradd --system --no-create-home waypoint
COPY --from=build /app/.venv /app/.venv
ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1
USER waypoint
EXPOSE 8000
CMD ["uvicorn", "--factory", "waypoint_server.app:create_app", "--host", "0.0.0.0", "--port", "8000"]
