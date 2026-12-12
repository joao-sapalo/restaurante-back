# Imagem de produção da API.
#   docker build -t mesaviva-api .
#   docker run --env-file .env -p 3001:3001 mesaviva-api
# As migrações correm como passo de release, com a mesma imagem:
#   docker run --env-file .env mesaviva-api pnpm db:deploy

FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app

# 1. Compilar
FROM base AS build
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY prisma ./prisma
COPY src ./src
RUN pnpm db:generate && pnpm build

# 2. Só o necessário para correr
FROM base AS runtime
ENV NODE_ENV=production PORT=3001
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod
COPY prisma ./prisma
RUN pnpm db:generate
COPY --from=build /app/dist ./dist
# Média local (em produção use armazenamento na nuvem ou um volume persistente)
RUN mkdir -p uploads && chown -R node:node /app
USER node
EXPOSE 3001
CMD ["node", "dist/main.js"]
