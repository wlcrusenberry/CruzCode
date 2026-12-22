# CruzCode in a container: the engine and the window (in your browser), with no desktop app.
#   docker run -d --name cruzcode -p 127.0.0.1:47317:47317 \
#     -v cruzcode-data:/data -v "$HOME/CruzCode Projects:/projects" \
#     --add-host=host.docker.internal:host-gateway ghcr.io/wlcrusenberry/cruzcode
#   docker logs cruzcode        # prints the address to open
# Built by .github/workflows/docker.yml for linux/amd64 and linux/arm64.

# ---- build: the window (Vite) and the engine as one JavaScript file (the same for every platform, so built once) ----
FROM --platform=$BUILDPLATFORM node:26-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build:ui && node scripts/build-engine.mjs --bundle-only

# ---- run ----
FROM node:26-slim
# what the AI's commands need most in Code mode: git, Python, a shell, curl, zip, search
RUN apt-get update \
 && apt-get install -y --no-install-recommends git python3 python3-venv python3-pip bash curl ca-certificates zip unzip ripgrep procps tini \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /src/dist/cruz-engine.cjs /app/cruz-engine.cjs
COPY --from=build /src/app/dist /app/ui
COPY --from=build /src/engine/skills /app/skills
COPY --from=build /src/engine/templates /app/templates
RUN mkdir -p /data/home /projects && chown -R node:node /data /projects
ENV CRUZ_IN_DOCKER=1 \
    CRUZ_RESOURCES=/app \
    CRUZ_DATA=/data \
    CRUZ_HOME=/data/home \
    HOME=/data/home \
    CRUZ_PROJECTS_DIR=/projects \
    CRUZ_VAULT=file \
    CRUZ_LISTEN_HOST=0.0.0.0 \
    CRUZ_GUI_PORT=47317 \
    CRUZ_DOCKER_IMAGE=ghcr.io/wlcrusenberry/cruzcode
# runs as an ordinary user, not root
USER node
VOLUME ["/data"]
EXPOSE 47317
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fsS -o /dev/null http://127.0.0.1:47317/ || exit 1
LABEL org.opencontainers.image.title="CruzCode" \
      org.opencontainers.image.description="AI chat and coding with your own models, in your browser" \
      org.opencontainers.image.url="https://github.com/wlcrusenberry/CruzCode-releases" \
      org.opencontainers.image.licenses="MIT"
ENTRYPOINT ["tini", "--", "node", "/app/cruz-engine.cjs", "--serve"]
