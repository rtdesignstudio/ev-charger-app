FROM node:25-alpine
WORKDIR /app
COPY . .
ENV DATA_DIR=/data LOG_DIR=/data/logs PORT=8380 NODE_ENV=production
VOLUME /data
EXPOSE 8380
USER node
CMD ["node", "server.mjs"]
