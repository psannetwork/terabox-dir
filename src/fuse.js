const fs = require('fs');
const path = require('path');
const Fuse = require('fuse-napi');
const TeraboxUploader = require('terabox-upload-tool');
const { credentials, hasCredentials, root } = require('./credentials');
const { ensureCached } = require('./downloader');
const { loadDir, getMeta, invalidateDir } = require('./indexer');

if (!hasCredentials()) {
  console.error('認証情報が未設定です。.env を設定してください。');
  process.exit(1);
}

const CACHE_DIR = path.join(root, 'cache');
const TMP_DIR = path.join(root, 'tmp');
const MNT_DIR = process.env.TERABOX_MOUNT_DIR
  ? path.resolve(root, process.env.TERABOX_MOUNT_DIR)
  : '/mnt/wsl/terabox';

fs.mkdirSync(CACHE_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(MNT_DIR, { recursive: true });

const uploader = new TeraboxUploader(credentials);

// FUSE エラーコード（負の値）
const ENOENT = -2;
const EIO = -5;
const EBADF = -9;
const EACCES = -13;
const EEXIST = -17;
const ENOTDIR = -20;
const EISDIR = -21;
const EROFS = -30;
const ENOSYS = -38;

const MODE_DIR = 0o040777;
const MODE_FILE = 0o100666;

// fd => { fsId, cachePath, writePath, tmpSub, remotePath, isNew }
const fdMap = new Map();
let nextFd = 1;

const ops = {
  // ---- 読み取り系 ----

  readdir(dirPath, cb) {
    loadDir(uploader, dirPath)
      .then(children => cb(0, Array.from(children.keys())))
      .catch(err => {
        console.error('readdir error:', dirPath, err.message);
        cb(ENOENT);
      });
  },

  getattr(p, cb) {
    getMeta(uploader, p)
      .then(meta => {
        if (meta) {
          return cb(0, {
            mode: meta.isdir ? MODE_DIR : MODE_FILE,
            size: meta.size,
            mtime: meta.mtime,
            atime: meta.mtime,
            ctime: meta.mtime,
            uid: process.getuid ? process.getuid() : 0,
            gid: process.getgid ? process.getgid() : 0
          });
        }

        // 新規作成中のファイル（まだアップロードされていない）をチェック
        for (const [, entry] of fdMap) {
          if (entry.isNew && entry.remotePath === p) {
            try {
              const stat = fs.statSync(entry.writePath);
              return cb(0, {
                mode: MODE_FILE,
                size: stat.size,
                mtime: stat.mtime,
                atime: stat.atime,
                ctime: stat.ctime,
                uid: process.getuid ? process.getuid() : 0,
                gid: process.getgid ? process.getgid() : 0
              });
            } catch (e) {
              // ignore
            }
          }
        }

        cb(ENOENT);
      })
      .catch(err => {
        console.error('getattr error:', p, err.stack || err.message);
        cb(ENOENT);
      });
  },

  open(p, flags, cb) {
    getMeta(uploader, p)
      .then(meta => {
        if (!meta) return cb(ENOENT);
        if (meta.isdir) return cb(EISDIR);
        const fd = nextFd++;
        fdMap.set(fd, {
          fsId: String(meta.fs_id),
          cachePath: path.join(CACHE_DIR, String(meta.fs_id)),
          remotePath: p,
          isNew: false
        });
        cb(0, fd);
      })
      .catch(err => {
        console.error('open error:', p, err.message);
        cb(ENOENT);
      });
  },

  async read(p, fd, buf, len, pos, cb) {
    const entry = fdMap.get(fd);
    if (!entry) return cb(EBADF);

    // 新規ファイルは一時ファイルから読む
    if (entry.isNew && entry.writePath) {
      try {
        const fh = fs.openSync(entry.writePath, 'r');
        let bytesRead = 0;
        try {
          bytesRead = fs.readSync(fh, buf, 0, len, pos);
        } finally {
          fs.closeSync(fh);
        }
        return cb(bytesRead);
      } catch (e) {
        return cb(EIO);
      }
    }

    // 既存ファイルはキャッシュ経由
    try {
      const cachePath = await ensureCached(uploader, entry.fsId, CACHE_DIR);
      const fh = fs.openSync(cachePath, 'r');
      let bytesRead = 0;
      try {
        bytesRead = fs.readSync(fh, buf, 0, len, pos);
      } finally {
        fs.closeSync(fh);
      }
      cb(bytesRead);
    } catch (e) {
      console.error('read error:', e.message);
      cb(EIO);
    }
  },

  // ---- 書き込み系 ----

  create(p, mode, cb) {
    const dir = path.posix.dirname(p);
    const name = path.posix.basename(p);

    // 親ディレクトリのチェックは省略（UNLINK 直後のキャッシュ不整合を避ける）
    const fd = nextFd++;
    // fd ごとにサブディレクトリを切り、元のファイル名で一時保存
    const tmpSub = path.join(TMP_DIR, String(fd));
    fs.mkdirSync(tmpSub, { recursive: true });
    const writePath = path.join(tmpSub, name);
    fs.writeFileSync(writePath, '');
    fdMap.set(fd, {
      fsId: null,
      cachePath: null,
      writePath,
      tmpSub,
      remotePath: p,
      isNew: true
    });
    cb(0, fd);
  },

  write(p, fd, buf, len, pos, cb) {
    const entry = fdMap.get(fd);
    if (!entry) return cb(EBADF);
    if (!entry.writePath) return cb(EROFS);

    try {
      const fh = fs.openSync(entry.writePath, 'r+');
      try {
        fs.writeSync(fh, buf, 0, len, pos);
      } finally {
        fs.closeSync(fh);
      }
      cb(len);
    } catch (e) {
      console.error('write error:', e.message);
      cb(EIO);
    }
  },

  release(p, fd, cb) {
    const entry = fdMap.get(fd);
    if (!entry) return cb(0);

    if (entry.isNew && entry.writePath) {
      const dir = path.posix.dirname(entry.remotePath);

      // uploadFile(localPath, progressCallback, remoteDir)
      // 第2引数は progressCallback なので null を渡す
      uploader.uploadFile(entry.writePath, null, dir)
        .then(res => {
          if (!res.success) console.error('upload failed:', res);
          try { invalidateDir(dir); } catch {}
          try { fs.rmSync(entry.tmpSub, { recursive: true, force: true }); } catch {}
          fdMap.delete(fd);
          cb(0);
        })
        .catch(err => {
          console.error('upload error:', err.message);
          try { fs.rmSync(entry.tmpSub, { recursive: true, force: true }); } catch {}
          fdMap.delete(fd);
          cb(EIO);
        });
      return;
    }

    fdMap.delete(fd);
    cb(0);
  },

  mkdir(p, mode, cb) {
    const dir = path.posix.dirname(p);

    getMeta(uploader, dir)
      .then(dirMeta => {
        if (!dirMeta) return cb(ENOENT);
        if (!dirMeta.isdir) return cb(ENOTDIR);

        return uploader.createDirectory(p)
          .then(res => {
            if (res.success) {
              invalidateDir(dir);
              cb(0);
            } else {
              console.error('mkdir failed:', res);
              cb(EIO);
            }
          });
      })
      .catch(err => {
        console.error('mkdir error:', p, err.message);
        cb(EIO);
      });
  },

  unlink(p, cb) {
    if (typeof uploader.deleteFiles !== 'function') {
      return cb(ENOSYS);
    }
    uploader.deleteFiles([p])
      .then(res => {
        console.log('[unlink] result:', p, res);
        if (res.success || res.errno === 0) {
          invalidateDir(path.posix.dirname(p));
          cb(0);
        } else {
          console.error('unlink failed:', res);
          cb(EIO);
        }
      })
      .catch(err => {
        console.error('unlink error:', p, err.message);
        cb(EIO);
      });
  },

  rmdir(p, cb) {
    if (typeof uploader.deleteFiles !== 'function') {
      return cb(ENOSYS);
    }
    uploader.deleteFiles([p])
      .then(res => {
        if (res.success || res.errno === 0) {
          invalidateDir(path.posix.dirname(p));
          cb(0);
        } else {
          console.error('rmdir failed:', res);
          cb(EIO);
        }
      })
      .catch(err => {
        console.error('rmdir error:', p, err.message);
        cb(EIO);
      });
  },

  rename(src, dst, cb) {
    const toDir = path.posix.dirname(dst);
    const newName = path.posix.basename(dst);

    uploader.moveFiles(src, toDir, newName)
      .then(res => {
        if (res.errno === 0 || res.success) {
          invalidateDir(path.posix.dirname(src));
          invalidateDir(toDir);
          cb(0);
        } else {
          console.error('rename failed:', res);
          cb(EIO);
        }
      })
      .catch(err => {
        console.error('rename error:', src, '->', dst, err.message);
        cb(EIO);
      });
  },

  truncate(p, size, cb) {
    for (const [, entry] of fdMap) {
      if (entry.isNew && entry.remotePath === p && entry.writePath) {
        try {
          fs.truncateSync(entry.writePath, size);
          return cb(0);
        } catch (e) {
          console.error('truncate error:', p, e.message);
          return cb(EIO);
        }
      }
    }
    cb(0);
  },

  // メタデータ操作（TeraBox にはパーミッション概念がないので無視）
  chmod(p, mode, cb) {
    cb(0);
  },

  chown(p, uid, gid, cb) {
    cb(0);
  },

  utimensWithTimespec(p, atime, mtime, cb) {
    // touch 等の UTIME_NOW / UTIME_OMIT 対応 (現在時刻への更新要求を成功扱いにする)
    cb(0);
  },

  statfs(p, cb) {
    cb(0, {
      bsize: 4096,
      frsize: 4096,
      blocks: 1024 * 1024 * 256, // 約 1TB
      bfree: 1024 * 1024 * 256,
      bavail: 1024 * 1024 * 256,
      files: 1000000,
      ffree: 1000000,
      favail: 1000000,
      fsid: 1000000,
      flag: 0,
      namemax: 255
    });
  }

};

(async () => {
  try {
    await Fuse.checkEnvironment();
    console.log('環境チェック OK');
  } catch (e) {
    console.error('環境チェック失敗:', e.code, e.message);
    process.exit(1);
  }

  const fuse = new Fuse(MNT_DIR, ops, {
    debug: true,
    mkdir: true,
    timeout: 600000,
    allowOther: true
  });

  fuse.mount(err => {
    if (err) {
      console.error('マウント失敗:', err);
      process.exit(1);
    }
    console.log(`マウント完了: ${MNT_DIR}`);
    console.log(`アンマウント: fusermount -u ${MNT_DIR}`);
  });

const keepAlive = setInterval(() => {}, 1 << 30);
  const cleanup = () => {
    clearInterval(keepAlive);
    fuse.unmount(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
})();