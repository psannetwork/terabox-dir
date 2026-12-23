const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { credentials } = require('./credentials');

// 同一 fs_id の同時ダウンロードを1回に抑える
const inflight = new Map();

async function ensureCached(uploader, fsId, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const cachePath = path.join(cacheDir, String(fsId));

  if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 0) {
    return cachePath;
  }

  if (inflight.has(fsId)) {
    return inflight.get(fsId);
  }

  const p = (async () => {
    const res = await uploader.downloadFile(fsId);
    if (!res.success) throw new Error(`downloadFile failed: ${JSON.stringify(res)}`);

    const url = res.downloadLink || res.downloadUrl;
    if (!url) throw new Error('downloadLink not found');

    const r = await fetch(url, {
      headers: {
        Cookie: `ndus=${credentials.ndus}`,
        'User-Agent': credentials.browserId || 'Mozilla/5.0',
        Referer: 'https://www.terabox.com/'
      },
      redirect: 'follow'
    });
    if (!r.ok || !r.body) throw new Error(`HTTP ${r.status} ${r.statusText}`);

    const tmpPath = cachePath + '.part';
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(tmpPath));
    fs.renameSync(tmpPath, cachePath);
    return cachePath;
  })().finally(() => inflight.delete(fsId));

  inflight.set(fsId, p);
  return p;
}

module.exports = { ensureCached };