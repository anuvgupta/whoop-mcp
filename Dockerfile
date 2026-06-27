# ─── Build stage ───────────────────────────────────────────────────────────
FROM node:20-alpine AS build
WORKDIR /app

# better-sqlite3 needs build toolchain for its native addon.
RUN apk add --no-cache python3 make g++

COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build && npm prune --production

# ─── Runtime stage ─────────────────────────────────────────────────────────
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./

# Data directory for the SQLite database (mount a volume here in production).
RUN mkdir -p /data && chown -R node:node /data

USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
