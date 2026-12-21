FROM docker:27-cli
# docker:cli's entrypoint reroutes any arg that is a docker subcommand (and "node" is one:
# `docker node` = Swarm) through `docker`. Clear it so CMD runs Node.js directly.
RUN apk add --no-cache nodejs docker-cli-compose git
COPY webhook.js /webhook.js
ENTRYPOINT []
CMD ["node", "/webhook.js"]
