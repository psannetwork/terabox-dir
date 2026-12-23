# TeraBox Directory FUSE

TeraBox のストレージを FUSE (Filesystem in Userspace) を使ってローカルディレクトリとして遅延マウント（Lazy Mount）するツールです。

起動時は API を一切叩かず、`ls` などでディレクトリを参照したタイミングで必要な部分のみ動的に取得・キャッシュします。

## 特徴

- **完全遅延方式 (Lazy Loading)**: 起動時 API 0回。`ls` したディレクトリのみ `fetchFileList` を1回呼び出してキャッシュ。
- **効率的なメタデータ管理**: `stat` (`getattr`) は親ディレクトリのキャッシュから子を引くため、`ls -l` などでも余計な API は走りません。
- **オンデマンドダウンロード**: ファイルは `read`（読み込み）時に初めてダウンロードされ、ローカルキャッシュされます。
- **同時ダウンロードの集約**: 同じ `fs_id` に対する並行リクエストは1回のダウンロードにまとめられます。

---

## 動作要件

- Node.js (v18+)
- FUSE が利用可能な環境（Linux / WSL2 など、要 `/dev/fuse` および `libfuse3` / `fusermount3`）
- 以下のシステムパッケージ（Debian/Ubuntu の場合）:
  ```bash
  sudo apt install fuse3 libfuse3-dev build-essential pkg-config
  ```

---

## インストールとセットアップ

1. 依存パッケージのインストール:
   ```bash
   npm install
   ```

2. 認証情報の作成 (`.env`):
   `.env-example` をもとに `.env` ファイルを作成し、TeraBox のアカウント情報を設定してください。
   ```env
   TERABOX_NDUS=xxxxx
   TERABOX_JSTOKEN=xxxxxxxx
   TERABOX_BDSTOKEN=xxxxxx
   TERABOX_BROWSERID=xxxxxxxx
   ```

3. マウントポイントの確認:
   デフォルトでは `/mnt/wsl/terabox` にマウントします。
   環境変数 `TERABOX_MOUNT_DIR` で変更できます（`root` からの相対パス、または絶対パス）。
   ```bash
   export TERABOX_MOUNT_DIR=/mnt/wsl/terabox
   ```

   **重要**: WSL2 では `/mnt/c/...` 配下（9p / drvfs）に FUSE マウントできないため、`/mnt/wsl/...` や `~/...` など WSL 内部の ext4 パスを指定してください。

---

## 使い方

### 1. ローカルでの直接実行

```bash
node src/fuse.js
```

マウント後、別ターミナルで:

```bash
ls /mnt/wsl/terabox/
cat "/mnt/wsl/terabox/TeraBox初心者ガイド.pdf" > /dev/null   # 初回アクセスでDL
cp "/mnt/wsl/terabox/TeraBox初心者ガイド.pdf" ./out.pdf
```

マウントを解除するには:
```bash
fusermount -u /mnt/wsl/terabox
```

または `node src/fuse.js` のターミナルで `Ctrl+C`。

### 2. 環境変数

| 変数 | 説明 | デフォルト |
|---|---|---|
| `TERABOX_MOUNT_DIR` | マウントポイント | `/mnt/wsl/terabox` |
| `TERABOX_NDUS` | TeraBox の ndus トークン | `.env` から読み込み |
| `TERABOX_JSTOKEN` | jsToken | `.env` から読み込み |
| `TERABOX_BDSTOKEN` | bdstoken | `.env` から読み込み |
| `TERABOX_BROWSERID` | User-Agent 用 | `.env` から読み込み |

---

## アーキテクチャ

```
src/
├── credentials.js   # .env 読み込み + credentials
├── downloader.js    # downloadLink → キャッシュ保存
├── indexer.js       # 遅延ロード（dirCache + inflight 集約）
└── fuse.js          # FUSE マウント本体（エントリポイント）
cache/               # ダウンロード済みファイルの実体
mnt/                 # マウントポイント（デフォルトは /mnt/wsl/terabox）
```

### 各モジュールの役割

- **`credentials.js`**: `.env` を読み込み、`credentials` オブジェクトと `hasCredentials()` を提供。
- **`indexer.js`**: `loadDir(uploader, dirPath)` でディレクトリ単位のキャッシュを管理。`getMeta(uploader, p)` は親ディレクトリのキャッシュから子メタデータを引く。
- **`downloader.js`**: `ensureCached(uploader, fsId, cacheDir)` でキャッシュがなければ `downloadFile` → `fetch` で保存。同時リクエストは `inflight` Map で1回に集約。
- **`fuse.js`**: `readdir` / `getattr` / `open` / `release` / `read` の FUSE ハンドラを実装。`read` 時に初めてダウンロードが走る。

---

## Docker での実行

Docker コンテナ内で FUSE を利用してマウントする場合、`--privileged` または `--device /dev/fuse --cap-add SYS_ADMIN` が必要です。

1. イメージのビルド:
   ```bash
   docker build -t terabox-dir .
   ```

2. コンテナの起動（特権モード / デバイスマウント）:
   ```bash
   docker run -d --name terabox-mnt \
     --device /dev/fuse \
     --cap-add SYS_ADMIN \
     -v $(pwd)/.env:/app/.env \
     -v $(pwd)/mnt:/app/mnt \
     terabox-dir
   ```

---

## systemd サービスとしての登録（Linux / WSL2）

システム起動時やバックグラウンドで常時マウントし続けたい場合の systemd 設定手順です。

1. サービスファイルの作成 (`/etc/systemd/system/terabox-dir.service`):
   ※ ユーザー名 (`your_username`) やパス (`/path/to/terabox-dir`) は実際の環境に合わせて書き換えてください。

   ```ini
   [Unit]
   Description=TeraBox FUSE Directory Mount
   After=network-online.target
   Wants=network-online.target

   [Service]
   Type=simple
   User=%u
   WorkingDirectory=%h/terabox-dir
   EnvironmentFile=%h/terabox-dir/.env
   ExecStartPre=-/usr/bin/fusermount -uz /mnt/wsl/terabox
   ExecStart=/usr/bin/node src/fuse.js
   Restart=always
   RestartSec=5s
   StandardOutput=journal
   StandardError=journal

   [Install]
   WantedBy=multi-user.target
   ```

2. サービスの有効化と起動:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable terabox-dir.service
   sudo systemctl start terabox-dir.service
   ```

3. 状態確認:
   ```bash
   sudo systemctl status terabox-dir.service
   ```

---

## トラブルシューティング

### `EFUSEMOUNT` でマウントに失敗する

WSL2 では、`/mnt/c/...` 配下（9p / drvfs）に FUSE マウントを重ねることがカーネルに禁止されています。マウントポイントを `/mnt/wsl/terabox` や `~/terabox-mnt` など WSL 内部の ext4 パスに変更してください。

```bash
sudo mkdir -p /mnt/wsl/terabox
sudo chown $USER:$USER /mnt/wsl/terabox
```

### マウント後にプロセスが終了してしまう

`fuse.mount()` のコールバック後、Node.js のイベントループが空になるとプロセスが終了し、マウントも解除されます。`process.stdin.resume()` でイベントループを維持しています。コードを変更した場合はこの行を消さないでください。

### `ls` で日本語ファイル名が `$'\345\210\235...'` と表示される

ファイルシステム上のバイト列は正しい UTF-8 ですが、`ls` が現在のロケールで非 ASCII 文字をエスケープしています。UTF-8 ロケールを設定してください。

一時的に適用する場合：
```bash
export LANG=ja_JP.UTF-8
export LC_ALL=ja_JP.UTF-8
```

**永続的に設定する場合**：
`~/.bashrc`（または `~/.zshrc`）の末尾に以下を追加してください：
```bash
export LANG=ja_JP.UTF-8
export LC_ALL=ja_JP.UTF-8
```
追加後、以下のコマンドで反映させます：
```bash
source ~/.bashrc
```

### `ls: cannot access '...': Input/output error` になる

存在しないパスへのアクセスで `ENOENT` ではなく `EIO` が返っている場合、`getattr` の `catch` が `cb(EIO)` を返していないか確認してください。`cb(ENOENT)` を返すようにすると `No such file or directory` になります。

### ビルド時に `Package 'fuse' not found` が出る

`@cocalc/fuse-native` は FUSE 2 の `fuse.pc` を探すため、FUSE 3 環境ではビルドに失敗します。`fuse-napi` を使用してください（FUSE 3 + Node.js 26 対応）。

```bash
npm install fuse-napi
```

### `/dev/fuse` の権限エラー

```bash
ls -l /dev/fuse
# crw-rw-rw- ならOK。そうでなければ:
sudo chmod 666 /dev/fuse
```

---

## 制限事項

- **キャッシュは無期限**: `cache/` にダウンロード済みファイルが溜まり続けます。容量管理が必要な場合は LRU 削除を追加してください。
- **部分ダウンロード未対応**: 初回 `read` でファイル全体をダウンロードします。大きな動画のシークなどでは全DLが走ります。
- **起動時の API 0回**: ただし `ls` したディレクトリはその都度1回 `fetchFileList` を呼びます。同じディレクトリはキャッシュされるので2回目以降は API 0回です。
- **削除・書き込み未対応**: 読み取り専用のマウントです。

---

## ライセンス

MIT
