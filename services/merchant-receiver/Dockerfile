# syntax=docker/dockerfile:1

FROM node:20.19.6-alpine3.22 AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY src ./src

USER node
EXPOSE 4001

HEALTHCHECK --interval=10s --timeout=5s --start-period=5s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4001) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
