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
# Where browsers find the office server, if there is one. Written to /run, because nothing else can be written to.
COPY infrastructure/docker/office.conf.template /etc/nginx/templates/office.conf.template
ENV NGINX_ENVSUBST_OUTPUT_DIR=/run OFFICE_ADDRESS=""
COPY --from=builder /workspace/apps/web/dist/browser /usr/share/nginx/html
COPY licenses /usr/share/licenses/6dainas
COPY LICENSE /usr/share/licenses/6dainas/LICENSE
COPY --from=builder /workspace/apps/web/dist/3rdpartylicenses.txt /usr/share/licenses/6dainas/
EXPOSE 80 9980
