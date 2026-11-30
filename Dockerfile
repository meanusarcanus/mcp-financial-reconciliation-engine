# Build stage
FROM node:20-alpine AS builder

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build

# Production runtime stage
FROM node:20-alpine AS runner

WORKDIR /usr/src/app

ENV NODE_ENV=production
ENV PORT=8080
ENV ACTOR_STANDBY_PORT=8080
# Optimize V8 garbage collection aggressively for 128MB RAM container
ENV NODE_OPTIONS="--max-old-space-size=96"

COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --from=builder /usr/src/app/dist ./dist
COPY .actor/ ./.actor/
COPY openapi.json ./openapi.json

EXPOSE 8080

CMD ["node", "dist/main.js"]

