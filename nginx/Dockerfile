# syntax=docker/dockerfile:1
# Build context: the repository root (see docker-compose.yml).

# --- 1. Build the React app ---------------------------------------------------
FROM node:24-alpine AS frontend
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY frontend/ ./
RUN npm run build

# --- 2. nginx: serves the app and load-balances /api and /ws to the backends ---
FROM nginx:1.29-alpine
COPY nginx/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=frontend /src/dist /usr/share/nginx/html
EXPOSE 80
