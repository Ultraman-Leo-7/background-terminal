import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { protocol } from '../settings.mjs';

const project = join(import.meta.dirname, '..');
const exec = promisify(execFile);

async function waitFor(probe, description) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = probe();
    if (value) return value;
    await delay(50);
  }
  assert.fail('Timed out waiting for ' + description);
}

async function unusedPort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const closed = once(server, 'close');
  server.close();
  await closed;
  return port;
}

async function connect(origin, token) {
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/terminal', [protocol, token], { origin });
  const messages = [];
  ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
  await once(ws, 'open');
  return {
    messages,
    send: (type, fields) => ws.send(JSON.stringify({ type, ...fields })),
    close: async () => {
      if (ws.readyState === WebSocket.CLOSED) return;
      const closed = once(ws, 'close');
      ws.close();
      await closed;
    },
  };
}

test('the detached Windows terminal keeps running and accepts input after reconnect', {
  skip: process.platform !== 'win32',
  timeout: 25000,
}, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), '后台 terminal test '));
  const connectionFile = join(directory, 'connection.json');
  const logFile = join(directory, 'service.log');
  const settingsDir = join(directory, 'Microsoft', 'Windows Terminal');
  const terminalSettings = join(settingsDir, 'settings.json');
  const historySize = 37;
  const port = await unusedPort();
  const env = {
    ...process.env,
    BACKGROUND_TERMINAL_HOME: directory,
    BACKGROUND_TERMINAL_PORT: String(port),
    LOCALAPPDATA: directory,
  };
  let pid;
  let first;
  let second;
  t.after(async () => {
    await first?.close();
    await second?.close();
    if (pid) process.kill(pid);
    for (const file of [connectionFile, logFile]) {
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          unlinkSync(file);
          break;
        } catch (error) {
          if (error.code === 'ENOENT') break;
          if (attempt === 29 || !['EBUSY', 'EPERM'].includes(error.code)) throw error;
          await delay(50);
        }
      }
    }
    unlinkSync(terminalSettings);
    rmdirSync(settingsDir);
    rmdirSync(join(directory, 'Microsoft'));
    rmdirSync(directory);
  });
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(terminalSettings, [
    '\uFEFF{',
    '  // CMD overrides the shared default.',
    '  "profiles": {',
    '    "defaults": { "historySize": 50 },',
    '    "list": [{ "guid": "{0CAA0DAD-35BE-5F56-A8FF-AFCEEEAA6101}", "historySize": ' + historySize + ' }],',
    '  },',
    '}',
  ].join('\n'));
  const launcher = join(project, 'launch.mjs');
  const { stdout } = await exec(process.execPath, [launcher, '--url'], { env, windowsHide: true });
  const { origin, token, pid: servicePid } = JSON.parse(readFileSync(connectionFile, 'utf8'));
  pid = servicePid;
  assert.equal(stdout.trim(), origin + '/#' + token);
  const health = await fetch(origin + '/health');
  assert.equal(health.status, 403);
  assert.equal((await fetch(origin + '/')).status, 200);

  first = await connect(origin, token);
  first.send('create', { cwd: directory, shell: 'cmd', cols: 100, rows: 28 });
  const created = await waitFor(() => first.messages.find(({ type }) => type === 'created'), 'session');
  const { id } = created;
  const current = first.messages.flatMap((message) => message.sessions ?? []).find((session) => session.id === id);
  assert.equal(current.cwd, directory);
  first.send('attach', { id });
  await waitFor(() => first.messages.find(({ type }) => type === 'snapshot'), 'first snapshot');
  const output = () => first.messages.map(({ data }) => data ?? '').join('');
  await waitFor(() => output().includes('>'), 'CMD prompt');

  const interactive = "const rl = require('node:readline').createInterface({input:process.stdin}); "
    + "console.log('FIXTURE_' + 'READY'); "
    + "rl.once('line', v => { console.log('REPLY_' + v); rl.close(); }); "
    + "setTimeout(() => console.log('BACKGROUND_' + 'TICK'), 1800);";
  first.send('input', { id, data: 'node -e "' + interactive + '"\r' });
  await waitFor(() => output().includes('FIXTURE_READY'), 'interactive child process');
  assert.ok(!output().includes('BACKGROUND_TICK'));
  await first.close();

  await delay(1900);
  const reopened = await exec(process.execPath, [launcher, '--url'], { env, windowsHide: true });
  assert.equal(reopened.stdout, stdout);
  second = await connect(origin, token);
  second.send('attach', { id });
  const snapshot = await waitFor(() => second.messages.find(({ type }) => type === 'snapshot'), 'reconnected snapshot');
  assert.equal(snapshot.scrollback, historySize);
  assert.match(snapshot.data, /BACKGROUND_TICK/);

  second.send('input', { id, data: 'still-here\r' });
  await waitFor(() => second.messages.filter(({ type }) => type === 'output')
    .map(({ data }) => data).join('').includes('REPLY_still-here'), 'output after reattaching');
  second.send('input', { id, data: 'exit\r' });
  await waitFor(() => second.messages.some(({ sessions }) =>
    sessions?.some((session) => session.id === id && session.exitCode === 0)), 'shell exit');
});
