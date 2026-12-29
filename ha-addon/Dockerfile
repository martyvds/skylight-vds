# syntax=docker/dockerfile:1
# Build context: the REPOSITORY ROOT, e.g.
#   docker build -f ha-addon/Dockerfile -t skylight-dashboard .
# Multi-arch: docker buildx build --platform linux/amd64,linux/arm64 -f ha-addon/Dockerfile .
ARG NODE_IMAGE=node:22-alpine

# The compiled output is platform-independent JavaScript.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY apps apps
RUN npm run build

FROM ${NODE_IMAGE} AS runtime
# Add-on version for the io.hass.version label. CI passes the released
# version (.github/workflows/addon-image.yml); local builds can pass
# --build-arg BUILD_VERSION=x.y.z, else the label says "dev".
ARG BUILD_VERSION=dev
# /api/health reads apps/server/package.json (copied below); BUILD_VERSION is
# only its fallback.
ENV NODE_ENV=production \
    BUILD_VERSION=${BUILD_VERSION} \
    PORT=8099 \
    HOST=0.0.0.0 \
    WEB_DIST=/app/web
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --no-audit --no-fund -w apps/server \
 && npm cache clean --force
COPY --from=build /src/apps/server/dist apps/server/dist
# Generic stand-in 3D model served in demo mode (house3d/source.ts: ../../demo).
COPY --from=build /src/apps/server/demo apps/server/demo
COPY --from=build /src/apps/web/dist web
COPY ha-addon/run.sh /run.sh
RUN chmod +x /run.sh

LABEL io.hass.type="addon" \
      io.hass.name="Skylight Dashboard" \
      io.hass.version="${BUILD_VERSION}"

EXPOSE 8099
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:8099/api/health >/dev/null || exit 1
CMD ["/run.sh"]
