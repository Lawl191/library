FROM python:3.12-slim-bookworm
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_DISABLE_TELEMETRY=1 \
    HF_HUB_DISABLE_PROGRESS_BARS=1 \
    TOKENIZERS_PARALLELISM=false \
    HF_HOME=/models \
    EMBEDDING_CACHE_DIR=/models \
    EMBEDDING_HOST=0.0.0.0 \
    EMBEDDING_PORT=8080
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libgomp1 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 embedding \
    && useradd --uid 1000 --gid 1000 --no-create-home --shell /usr/sbin/nologin embedding \
    && mkdir -p /app /models \
    && chown embedding:embedding /app /models
WORKDIR /app
COPY embeddings/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir torch==2.10.0 --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir -r requirements.txt \
    && pip check
COPY --chown=embedding:embedding embeddings/service.py ./service.py
COPY --chown=embedding:embedding embeddings/download.py ./download.py
USER 1000:1000
EXPOSE 8080
VOLUME ["/models"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=600s --retries=4 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/readyz', timeout=3)"
CMD ["python", "service.py"]
