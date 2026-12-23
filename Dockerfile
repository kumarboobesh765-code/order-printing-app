# Debian slim (glibc), not Alpine: package-lock.json was generated on glibc,
# so npm ci omits musl optional deps (rollup native) and the build fails on Alpine.
FROM node:22-slim
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install all dependencies (build needs vite/@react-router/dev).
COPY package.json package-lock.json ./
RUN npm install --legacy-peer-deps --no-audit --no-fund && npm cache clean --force

# Generate Prisma client against the Postgres schema.
# DATABASE_URL is only needed at runtime; a placeholder satisfies generate.
COPY prisma ./prisma
RUN DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder" npx prisma generate

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV HOST=0.0.0.0
# Render injects PORT; react-router-serve binds $HOST:$PORT.
EXPOSE 3000

# Apply migrations to Neon Postgres, then serve.
CMD ["npm", "run", "docker-start"]
