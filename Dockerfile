FROM node:20-slim
WORKDIR /app

ENV NODE_ENV=production
ENV BOT_TARGET=main

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY . .

CMD ["sh", "-c", "if [ \"$BOT_TARGET\" = \"kuma\" ]; then exec npm run kuma; else exec npm start; fi"]
