FROM node:26-slim
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: the husky hook is a dev tool and isn't installed here.
RUN npm ci --omit=dev --ignore-scripts
COPY server ./server
COPY public ./public
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
