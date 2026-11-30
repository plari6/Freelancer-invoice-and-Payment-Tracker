FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production INVTRACK_DIR=/data
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY bin ./bin
COPY src ./src
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/health || exit 1
# First run: docker run --rm -v invtrack:/data image node bin/invtrack.js init --name "Your Studio"
CMD ["node", "bin/invtrack.js", "serve"]
