ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY deploy/configure-apt.cjs /configure-apt.cjs
ARG DEBIAN_MIRROR=https://deb.debian.org/debian
ARG DEBIAN_SECURITY_MIRROR=https://deb.debian.org/debian-security
RUN node /configure-apt.cjs && apt-get update && apt-get install -y --no-install-recommends python3 make g++ git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
ARG NPM_REGISTRY=https://registry.npmjs.org
# Compile SQLite with the trusted Node image's bundled headers, avoiding GitHub downloads.
RUN node -e 'const u=new URL(process.argv[1]);if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash||u.port||!["registry.npmjs.org","mirror-npm.runflare.com"].includes(u.hostname))throw Error("Unapproved HTTPS npm registry")' "$NPM_REGISTRY" \
 && test -f /usr/local/include/node/node.h \
 && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm_config_build_from_source=true npm_config_nodedir=/usr/local npm ci --registry="$NPM_REGISTRY" --strict-ssl=true --no-audit --no-fund --fetch-retries=3 --fetch-timeout=90000
COPY . .
RUN npm run build && node --test --test-concurrency=1 test/*.test.mjs && python3 -m unittest discover -s test -p 'actions_test.py'

FROM ${NODE_IMAGE}
WORKDIR /app
COPY deploy/configure-apt.cjs /configure-apt.cjs
ARG DEBIAN_MIRROR=https://deb.debian.org/debian
ARG DEBIAN_SECURITY_MIRROR=https://deb.debian.org/debian-security
# Chromium comes from Debian's signed archive instead of a separate browser CDN.
RUN node /configure-apt.cjs && apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates curl tzdata chromium && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/engine ./engine
COPY --from=build --chown=node:node /app/workers ./workers
COPY --from=build --chown=node:node /app/collector ./collector
COPY --from=build --chown=node:node /app/tools ./tools
COPY --from=build --chown=node:node /app/seed ./seed
COPY --from=build --chown=node:node /app/docs ./docs
COPY --from=build --chown=node:node /app/releases ./releases
COPY --from=build --chown=node:node /app/requirements.txt ./requirements.txt
ARG PYPI_INDEX_URL=https://pypi.org/simple
RUN node -e 'const u=new URL(process.argv[1]);if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash||u.port||!["pypi.org","mirror-pypi.runflare.com"].includes(u.hostname))throw Error("Unapproved HTTPS Python index")' "$PYPI_INDEX_URL" \
 && python3 -m venv /app/.venv \
 && env -u PIP_TRUSTED_HOST -u PIP_EXTRA_INDEX_URL PIP_CONFIG_FILE=/dev/null /app/.venv/bin/pip install --no-cache-dir --require-hashes --only-binary=:all: --index-url "$PYPI_INDEX_URL" -r /app/requirements.txt \
 && mkdir -p /app/storage && chown -R node:node /app/storage
ARG SOURCE_COMMIT=unknown
RUN node -e 'const s=process.argv[1];if(s!=="unknown"&&!/^[a-f0-9]{40}$/.test(s))throw Error("Invalid release commit")' "$SOURCE_COMMIT"
LABEL org.opencontainers.image.revision=$SOURCE_COMMIT
ENV APP_REVISION=$SOURCE_COMMIT
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3401 BROWSER_EXECUTABLE_PATH=/usr/bin/chromium PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
USER node
RUN node -e 'const {chromium}=require("playwright");(async()=>{const b=await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE_PATH,headless:true});try{const p=await b.newPage();await p.setContent("<p>Chart browser runtime</p>");if(await p.textContent("p")!=="Chart browser runtime")throw Error("Browser check failed")}finally{await b.close()}})().catch(()=>{console.error("Chromium runtime self-test failed");process.exit(1)})'
EXPOSE 3401
CMD ["node","dist/main.js"]
