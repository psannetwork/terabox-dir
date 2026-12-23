const path = require('path');

function extractFiles(res) {
  return res.files || res.list || res.data?.list || [];
}

function fixEncoding(str) {
  if (typeof str !== 'string') return str;
  if (/[\u3040-\u30FF\u4E00-\u9FFF]/.test(str)) return str;

  try {
    const buf = Buffer.from(str, 'latin1');
    const decoded = buf.toString('utf8');
    if (!decoded.includes('\uFFFD')) {
      return decoded;
    }
  } catch (e) {
    // ignore
  }
  return str;
}

function pickName(f) {
  const raw = f.server_filename || f.filename || f.name || '(不明)';
  let fixed = fixEncoding(raw);
  fixed = fixed.replace(/\u001a/g, '：');
  return fixed;
}

// Terabox の isdir は数値 0/1 で返る。文字列 "0" も falsy 扱いにする
function isDir(f) {
  return f.isdir === 1 || f.isdir === true || f.isdir === '1';
}

const dirCache = new Map();
const inflight = new Map();

function invalidateDir(dirPath) {
  dirCache.delete(dirPath);
}

async function loadDir(uploader, dirPath) {
  const cached = dirCache.get(dirPath);
  if (cached && cached.loaded) return cached.children;
  if (inflight.has(dirPath)) return inflight.get(dirPath);

  const p = (async () => {
    const res = await uploader.fetchFileList(dirPath);
    const children = new Map();

    if (res.success) {
      for (const f of extractFiles(res)) {
        const name = pickName(f);
        children.set(name, {
          fs_id: f.fs_id,
          size: f.size || 0,
          mtime: f.server_mtime ? new Date(f.server_mtime * 1000) : new Date(),
          isdir: isDir(f)
        });
      }
    } else {
      console.error(`fetchFileList failed: ${dirPath}`, res);
    }

    dirCache.set(dirPath, { loaded: true, children });
    return children;
  })().finally(() => inflight.delete(dirPath));

  inflight.set(dirPath, p);
  return p;
}

async function getMeta(uploader, p) {
  if (p === '/') {
    return { isdir: true, size: 4096, mtime: new Date() };
  }
  const dir = path.posix.dirname(p);
  const name = path.posix.basename(p);
  const children = await loadDir(uploader, dir);
  return children.get(name) || null;
}

module.exports = { loadDir, getMeta, invalidateDir, extractFiles, pickName, isDir };