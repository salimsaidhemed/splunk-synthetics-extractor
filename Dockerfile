FROM node:22-slim
ENV NODE_ENV=production TZ=UTC DATA_DIR=/data CONFIG_FILE=/config/config.json
WORKDIR /app
# The headless service has no runtime dependencies: only the shared core library is copied (no Electron).
COPY package.json ./
COPY src ./src
RUN mkdir -p /data /config && chown -R node:node /data /config
USER node
VOLUME ["/data"]
HEALTHCHECK --interval=5m --timeout=10s CMD node src/service/cli.js check >/dev/null || exit 1
CMD ["node", "src/service/cli.js", "serve"]
