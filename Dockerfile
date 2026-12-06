FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3197 \
    DATA_DIR=/data

RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app /data \
    && chown node:node /app /data

WORKDIR /app
COPY --chown=node:node package.json server.mjs ./
COPY --chown=node:node server ./server
COPY --chown=node:node public ./public
COPY --chown=node:node integrations ./integrations
COPY --chown=node:node deploy/initialize.mjs ./deploy/initialize.mjs
COPY --chown=node:node deploy/verify-embedding.mjs ./deploy/verify-embedding.mjs
COPY --chown=node:node deploy/rag-admin.mjs ./deploy/rag-admin.mjs

USER node
EXPOSE 3197
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3197/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
