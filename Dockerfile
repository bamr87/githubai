# syntax=docker/dockerfile:1
#
# githubai: the hostable core and the web UI in a container (ADR 0007 decision 2).
#
#   docker build -t githubai .
#   docker run --rm -p 127.0.0.1:4400:4400 githubai serve --demo --host 0.0.0.0   # fixtures, no token
#   docker run --rm -p 4400:4400 -v githubai-data:/data githubai                  # bring-your-own-token (default)
#   docker run --rm -p 4400:4400 -e GH_TOKEN -e GITHUBAI_ACCESS_KEY githubai serve --host 0.0.0.0
#
# On a server, or behind a TLS proxy that passes the Host header on, add the name people open it by:
#   docker run --rm -p 4400:4400 -v githubai-data:/data -e GITHUBAI_ALLOWED_HOSTS=githubai.example.com githubai
# The core answers only the Host names it knows (its DNS-rebinding defence): localhost on any port, the
# container's own address, and GITHUBAI_ALLOWED_HOSTS (comma-separated host or host:port). Any other name
# gets 421.
#
# Two stages. `build` installs the workspace from the committed packages/package-lock.json with
# `npm ci` and builds the web UI and the CLI bundle; it runs on the build platform, because its
# output is platform-independent JavaScript. `runtime` is node:24-alpine, flattened without npm,
# yarn, corepack or the C headers, with only that bundle (packages/cli/dist: githubai.mjs and the
# web assets), as the non-root `node` user, with state in /data. No GitHub token is ever baked in: tokens arrive per request (bring-your-own-token)
# or from the environment at run time. The core speaks plain HTTP; on a network, put it behind TLS.

# Literal tags, so Dependabot's docker updates can read and move them.
FROM --platform=$BUILDPLATFORM node:24 AS build
WORKDIR /src
# The web UI serves the fleet's feedback widget from public/; LICENSE and README.md go into the
# published package. .dockerignore keeps everything else (node_modules, dist, .git) out.
COPY LICENSE README.md ./
COPY public/ ./public/
COPY packages/ ./packages/
WORKDIR /src/packages
# Install scripts stay off: the lockfile was resolved without them, and nothing in the build needs one.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund --ignore-scripts
RUN npm run build -w web && npm run build -w cli \
    && test -f cli/dist/githubai.mjs

# The runtime's base: node:24-alpine without the package managers and the C headers (nothing to fetch or
# compile code with), and with /data given to the unprivileged user. It is flattened into the runtime
# stage below, so the removed files leave the image rather than hiding under a later layer.
FROM node:24-alpine AS node
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* /usr/local/include/node \
    && mkdir -p /app /data \
    && chown node:node /data

FROM scratch AS runtime
COPY --from=node / /
LABEL org.opencontainers.image.title="githubai" \
      org.opencontainers.image.description="GitHub and AI across the SDLC: the githubai core and web UI. Every write is a plan a person confirms." \
      org.opencontainers.image.source="https://github.com/bamr87/githubai" \
      org.opencontainers.image.licenses="MIT"
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NODE_ENV=production
WORKDIR /app
COPY --from=build /src/packages/cli/dist/ /app/
USER node
VOLUME /data
EXPOSE 4400
# /health needs no key and says only status, name and version. It reads the default port: a container
# started with another --port should set its own health check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4400/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["node", "/app/githubai.mjs"]
CMD ["serve", "--host", "0.0.0.0", "--port", "4400", "--data", "/data"]
