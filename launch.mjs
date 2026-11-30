import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { dataDir, host, port, stateFile } from './settings.mjs';

async function connect() {
  try {
    const { origin, token } = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (origin !== 'http://' + host + ':' + port || !/^[a-f0-9]{64}$/.test(token)) {
      return null;
    }
    const response = await fetch(origin + '/health', {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(500),
    });
    if (response.status === 204) return origin + '/#' + token;
  } catch {
    // The service may still be starting or the saved connection may have expired.
  }
  return null;
}

function startService() {
  const log = openSync(join(dataDir, 'service.log'), 'a');
  try {
    return spawn(process.execPath, [join(import.meta.dirname, 'server.mjs')], {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', log, log],
    });
  } finally {
    closeSync(log);
  }
}

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows is required.');
  let address = await connect();
  if (!address) {
    mkdirSync(dataDir, { recursive: true });
    const service = startService();
    let startError;
    service.on('error', (error) => { startError = error; });
    service.unref();
    for (let attempt = 0; attempt < 40 && !address; attempt++) {
      if (startError) throw startError;
      await delay(150);
      address = await connect();
    }
  }
  if (!address) throw new Error('Service did not start. See ' + join(dataDir, 'service.log'));

  if (process.argv.includes('--url')) {
    console.log(address);
    return;
  }
  const browser = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe'), [address], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  await new Promise((resolve, reject) => {
    browser.once('spawn', resolve);
    browser.once('error', reject);
  });
  browser.unref();
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
