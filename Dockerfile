FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates curl tzdata && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/dist ./dist
COPY --from=build /app/engine ./engine
COPY --from=build /app/workers ./workers
COPY --from=build /app/collector ./collector
COPY --from=build /app/tools ./tools
COPY --from=build /app/seed ./seed
COPY --from=build /app/requirements.txt ./requirements.txt
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN python3 -m venv /app/.venv && /app/.venv/bin/pip install --no-cache-dir -r /app/requirements.txt && npx playwright install --with-deps chromium && mkdir -p /app/storage && chown -R node:node /app/storage && chmod -R a+rX /ms-playwright
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3401
USER node
EXPOSE 3401
CMD ["node","dist/main.js"]
