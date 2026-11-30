# Mingo Mart indexer / relay, mainnet build. Build it from the repo root:
#
#   docker build -f indexer/Dockerfile .
#
# Configuration comes from env vars at runtime (see deploy/docker-compose.yml); no .env file is
# baked into the image.
FROM node:26-bookworm

# Node 26 images no longer include Yarn. Yarn 1 only starts the Yarn 4 release in .yarn/releases.
RUN npm install -g yarn@1.22.22

WORKDIR /app
COPY .yarnrc.yml ./
COPY .yarn/releases .yarn/releases

WORKDIR /app/indexer
COPY indexer/package.json indexer/yarn.lock ./
RUN yarn install --immutable

COPY indexer ./
RUN yarn build:mainnet

ENV NODE_ENV=production \
    NETWORK=mainnet

EXPOSE 3003
CMD ["node", "dist/mainnet/src/main.js"]
