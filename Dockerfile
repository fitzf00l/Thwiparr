FROM node:22-alpine
LABEL org.opencontainers.image.title="Leafarr" \
      org.opencontainers.image.description="Request and download ebooks and audiobooks" \
      org.opencontainers.image.licenses="MIT"
RUN apk add --no-cache su-exec
WORKDIR /app
COPY package.json server.mjs docker-entrypoint.sh ./
COPY src ./src
COPY public ./public
RUN sed -i 's/\r$//' /app/docker-entrypoint.sh && chmod +x /app/docker-entrypoint.sh
ENV NODE_ENV=production PORT=5058 DATA_DIR=/data LIBRARY_DIR=/books AUDIOBOOK_DIR=/audiobooks PUID=1000 PGID=1000
EXPOSE 5058
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:${PORT}/api/health >/dev/null || exit 1
ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["node", "server.mjs"]
