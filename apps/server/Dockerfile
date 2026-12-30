FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public

ENV HOST=0.0.0.0
ENV TRAILLOG_DATA_DIR=/data
EXPOSE 3000

CMD ["node", "src/index.js"]
