const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

if (fs.existsSync(path.join(root, '.env'))) {
  const envFile = fs.readFileSync(path.join(root, '.env'), 'utf8');
  envFile.split('\n').forEach(line => {
    const [key, ...valueParts] = line.split('=');
    if (key && valueParts.length > 0) {
      const value = valueParts.join('=').trim();
      process.env[key.trim()] = value;
      if (value.includes('ndus=')) {
        const match = value.match(/ndus=([^;]+)/);
        if (match && match[1]) process.env.ndus = match[1];
      }
    }
  });
}

const credentials = {
  ndus: process.env.TERABOX_NDUS || process.env.ndus || 'YOUR_NDUS',
  appId: process.env.TERABOX_APPID || process.env.appId || '250528',
  jsToken: process.env.TERABOX_JSTOKEN || process.env.jsToken || 'YOUR_JS_TOKEN',
  bdstoken: process.env.TERABOX_BDSTOKEN || process.env.bdstoken || '',
  browserId: process.env.TERABOX_BROWSERID || process.env.browserId || ''
};

function hasCredentials() {
  return credentials.ndus !== 'YOUR_NDUS' && credentials.jsToken !== 'YOUR_JS_TOKEN';
}

module.exports = { credentials, hasCredentials, root };