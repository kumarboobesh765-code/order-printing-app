FROM node:22-alpine
RUN apk add --no-cache openssl

WORKDIR /app

# Install all dependencies (build needs vite/@react-router/dev).
COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force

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
