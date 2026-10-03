# DocVault Python worker: LibreOffice (DOCX → PDF, ADR-0004) + Tesseract (OCR fallback).
# Runs as non-root; no shell needed at runtime beyond the healthcheck.
FROM ghcr.io/astral-sh/uv:0.12 AS uv

FROM python:3.12-slim-trixie AS build
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY src ./src
RUN uv sync --frozen --no-dev

FROM python:3.12-slim-trixie
# libreoffice-writer-nogui keeps the image smaller than full LibreOffice; fonts improve DOCX
# layout fidelity (R-03). tesseract-ocr-eng is the default OCR language pack.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui tesseract-ocr tesseract-ocr-eng \
      fonts-dejavu-core fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 worker
WORKDIR /app
COPY --from=build --chown=worker:worker /app /app
USER worker
ENV PATH="/app/.venv/bin:$PATH" PYTHONUNBUFFERED=1 HEARTBEAT_FILE=/tmp/docvault-worker.heartbeat
# Healthy while the heartbeat file was written in the last 60 s.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD python -c "import os,sys,time; p=os.environ['HEARTBEAT_FILE']; sys.exit(0 if os.path.exists(p) and time.time()-os.path.getmtime(p)<60 else 1)"
# Exec form: Python is PID 1 and receives SIGTERM directly (graceful close, see runtime.py).
CMD ["python", "-m", "docvault_worker.main"]
