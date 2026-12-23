FROM node:20-slim

# FUSEパッケージ（libfuse3, fuse3）のインストール
RUN apt-get update && apt-get install -y \
    fuse3 \
    libfuse3-3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install

COPY . .

RUN mkdir -p cache mnt

CMD ["node", "src/fuse.js"]
