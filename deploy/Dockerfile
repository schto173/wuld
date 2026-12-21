FROM docker:27-cli
RUN apk add --no-cache nodejs docker-cli-compose
COPY webhook.js /webhook.js
CMD ["node", "/webhook.js"]
