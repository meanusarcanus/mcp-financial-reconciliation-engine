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
ENV MERCHANT_WALLET_ADDRESS=0xf476fbD727b76BF203c1b1A3bfAEB5B776676Fcf

COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --from=builder /usr/src/app/dist ./dist
COPY .actor/ ./.actor/

EXPOSE 8080

CMD ["node", "dist/main.js"]
