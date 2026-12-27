FROM node:22-bookworm-slim AS builder
WORKDIR /workspace

COPY package.json package-lock.json .npmrc tsconfig.base.json ./
COPY packages/ packages/
COPY apps/web/ apps/web/
COPY scripts/ scripts/

RUN npm ci --ignore-scripts
RUN npm run build:packages && npm run build:web

FROM nginx:1.27-alpine
COPY infrastructure/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /workspace/apps/web/dist/browser /usr/share/nginx/html
COPY licenses /usr/share/licenses/6dainas
COPY LICENSE /usr/share/licenses/6dainas/LICENSE
COPY --from=builder /workspace/apps/web/dist/3rdpartylicenses.txt /usr/share/licenses/6dainas/
EXPOSE 80
