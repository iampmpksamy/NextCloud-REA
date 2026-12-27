FROM node:22-bookworm-slim AS builder
WORKDIR /workspace

COPY package.json package-lock.json .npmrc tsconfig.base.json ./
COPY packages/ packages/
COPY apps/api/ apps/api/
COPY scripts/ scripts/

RUN npm ci --ignore-scripts
RUN npm run build:packages && npm run build:api
# Tools for building and testing are not delivered. The second step brings back our own packages, which npm does not know.
RUN npm prune --omit=dev --ignore-scripts && node scripts/link-internal-packages.mjs

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN mkdir /data && chown node:node /data
USER node

COPY --from=builder /workspace/node_modules ./node_modules
COPY --from=builder /workspace/packages ./packages
COPY --from=builder /workspace/apps/api/dist ./apps/api/dist
COPY --from=builder /workspace/apps/api/package.json ./apps/api/package.json
COPY licenses ./licenses
COPY LICENSE ./LICENSE

VOLUME /data
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
