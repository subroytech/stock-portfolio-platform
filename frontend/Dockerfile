# Railway-only build for the static frontend. Local dev (`npm run dev`) never uses this file.
FROM node:20-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# Vite bakes this into the bundle at build time, so it has to be a build arg (not a runtime
# variable). Left empty it falls back to the code's own default of http://localhost:4000.
ARG VITE_API_BASE_URL
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
RUN npm run build

FROM caddy:2-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
