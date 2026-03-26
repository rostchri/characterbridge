FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
USER node
EXPOSE 2333 8080
HEALTHCHECK --interval=15s --timeout=5s --retries=3 \
  CMD wget -q -O- http://127.0.0.1:8080/health || exit 1
CMD ["node", "server.js"]
