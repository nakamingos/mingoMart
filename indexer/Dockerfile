# Mingo Mart indexer / relay, mainnet build.
# Configuration comes from env vars at runtime (see deploy/docker-compose.yml); no .env file is
# baked into the image.
FROM node:26-bookworm

# Node 26 images no longer include Yarn
RUN npm install -g yarn@1.22.22

WORKDIR /app

COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --network-timeout 600000

COPY . .
RUN yarn build:mainnet

ENV NODE_ENV=production \
    NETWORK=mainnet

EXPOSE 3003
CMD ["node", "dist/mainnet/src/main.js"]
