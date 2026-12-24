# Paperpilot runs TypeScript directly on Node (type stripping): the image is
# the source plus an optional install of the Anthropic SDK.
FROM node:26-slim

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund || true

COPY shared ./shared
COPY server ./server
COPY scripts ./scripts
COPY web ./web
RUN node scripts/build.ts

ENV HOST=0.0.0.0 \
    PORT=4400 \
    PAPERPILOT_DB=/data/paperpilot.db \
    PAPERPILOT_FILES=/data/files
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME ["/data"]
EXPOSE 4400

HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:4400/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/main.ts"]
