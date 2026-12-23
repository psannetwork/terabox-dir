FROM node:22-slim

# FUSE とネイティブビルド用の依存
RUN apt-get update && apt-get install -y \
    fuse3 \
    libfuse3-dev \
    build-essential \
    python3 \
    pkg-config \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 依存インストール
COPY package.json package-lock.json* ./
RUN npm install

# アプリ本体
COPY . .

# マウントポイント
RUN mkdir -p /app/mnt /app/cache /app/tmp

CMD ["node", "src/fuse.js"]