import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import headless from '@xterm/headless';
import serializer from '@xterm/addon-serialize';
import pty from 'node-pty';
import { WebSocket, WebSocketServer } from 'ws';
import { dataDir, host, port, protocol, stateFile } from './settings.mjs';
import { windowsTerminalScrollback } from './windows-terminal-settings.mjs';

const require = createRequire(import.meta.url);
const { Terminal } = headless;
const { SerializeAddon } = serializer;
const token = randomBytes(32).toString('hex');
const sessions = new Map();
const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
const shells = {
  powershell: {
    file: join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo'],
  },
  cmd: { file: join(systemRoot, 'System32', 'cmd.exe'), args: [] },
};
const assets = new Map([
  ['/', ['text/html; charset=utf-8', join(import.meta.dirname, 'public', 'index.html')]],
  ['/app.js', ['text/javascript; charset=utf-8', join(import.meta.dirname, 'public', 'app.js')]],
  ['/app.css', ['text/css; charset=utf-8', join(import.meta.dirname, 'public', 'app.css')]],
  ['/xterm.js', ['text/javascript; charset=utf-8', require.resolve('@xterm/xterm')]],
  ['/fit.js', ['text/javascript; charset=utf-8', require.resolve('@xterm/addon-fit')]],
  ['/xterm.css', ['text/css; charset=utf-8', require.resolve('@xterm/xterm/css/xterm.css')]],
].map(([url, [type, file]]) => [url, [type, readFileSync(file)]]));

let origin;
let shuttingDown = false;
let shutdownTimer;
const sockets = new WebSocketServer({
  noServer: true,
  maxPayload: 1024 * 1024,
  handleProtocols: () => protocol,
});

function send(socket, message) {
  if (socket?.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 16 * 1024 * 1024) {
    socket.terminate();
    return;
  }
  socket.send(JSON.stringify(message));
}

function publishSessions(socket) {
  const message = {
    type: 'sessions',
    sessions: Array.from(sessions.values(), ({ id, cwd, shell, exitCode, stopping }) => ({
      id, cwd, shell, exitCode, stopping,
    })),
  };
  if (socket) send(socket, message);
  else for (const client of sockets.clients) send(client, message);
}

function terminalSize({ cols, rows }) {
  if (!Number.isInteger(cols) || !Number.isInteger(rows)) return null;
  return {
    cols: Math.max(10, Math.min(cols, 500)),
    rows: Math.max(3, Math.min(rows, 250)),
  };
}

function startSession(message) {
  if (!Object.hasOwn(shells, message.shell)) throw new Error('请选择有效的终端类型。');
  if (typeof message.cwd !== 'string') throw new Error('请输入工作目录。');
  const directory = message.cwd.trim().replace(/^"([^"]+)"$/, '$1') || homedir();
  if (!isAbsolute(directory) || !statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('工作目录不存在，请输入完整的文件夹路径。');
  }

  const cwd = resolve(directory);
  const size = terminalSize(message) ?? { cols: 100, rows: 28 };
  const shell = shells[message.shell];
  const terminal = pty.spawn(shell.file, shell.args, {
    ...size,
    cwd,
    env: process.env,
    useConpty: true,
  });
  const screen = new Terminal({
    ...size,
    scrollback: windowsTerminalScrollback(message.shell),
    allowProposedApi: true,
    windowsPty: { backend: 'conpty' },
  });
  const serialize = new SerializeAddon();
  screen.loadAddon(serialize);

  const session = {
    id: randomUUID(),
    cwd,
    shell: message.shell,
    screen,
    serialize,
    terminal,
    exitCode: null,
    stopping: false,
    viewer: null,
  };
  sessions.set(session.id, session);
  screen.onData((data) => {
    if (session.exitCode === null && !session.stopping && !session.viewer?.ready) {
      terminal.write(data);
    }
  });
  terminal.onData((data) => {
    screen.write(data, () => {
      if (session.viewer?.ready) send(session.viewer.socket, { type: 'output', id: session.id, data });
    });
  });
  terminal.onExit(({ exitCode }) => {
    session.exitCode = exitCode;
    session.stopping = false;
    publishSessions();
    finishWhenSessionsEnd();
  });
  publishSessions();
  return session;
}

function detach(socket) {
  if (socket.session?.viewer?.socket === socket) socket.session.viewer = null;
  socket.session = null;
}

function attach(socket, session) {
  detach(socket);
  if (session.viewer) {
    send(session.viewer.socket, { type: 'taken', id: session.id });
    detach(session.viewer.socket);
  }
  socket.session = session;
  const viewer = { socket, ready: false };
  session.viewer = viewer;

  // Queue the snapshot behind output already received by the terminal parser.
  session.screen.write('', () => {
    if (session.viewer !== viewer) return;
    send(socket, {
      type: 'snapshot',
      id: session.id,
      cols: session.screen.cols,
      rows: session.screen.rows,
      scrollback: session.screen.options.scrollback,
      data: session.serialize.serialize({ scrollback: session.screen.options.scrollback }),
    });
    viewer.ready = true;
  });
}

function stopSession(session) {
  if (session.exitCode !== null || session.stopping) return;
  session.stopping = true;
  try {
    session.terminal.kill();
  } catch (error) {
    session.stopping = false;
    throw error;
  }
}

function finishShutdown() {
  clearTimeout(shutdownTimer);
  shutdownTimer = undefined;
  const exitTimer = setTimeout(() => process.exit(), 1000);
  for (const client of sockets.clients) {
    send(client, { type: 'shutdown' });
    client.close(4001);
  }
  sockets.close(() => {
    clearTimeout(exitTimer);
    process.exit();
  });
}

function finishWhenSessionsEnd() {
  if (shutdownTimer && Array.from(sessions.values()).every(({ exitCode }) => exitCode !== null)) {
    finishShutdown();
  }
}

function shutdown() {
  shuttingDown = true;
  server.close();
  for (const client of sockets.clients) send(client, { type: 'shutting-down' });
  shutdownTimer = setTimeout(finishShutdown, 7000);
  for (const session of sessions.values()) {
    try {
      stopSession(session);
    } catch (error) {
      console.error('Could not stop session ' + session.id, error);
    }
  }
  finishWhenSessionsEnd();
}

function handle(socket, message) {
  if (shuttingDown) return;
  switch (message.type) {
    case 'shutdown':
      shutdown();
      return;
    case 'create': {
      const session = startSession(message);
      send(socket, { type: 'created', id: session.id });
      return;
    }
    case 'attach': {
      const session = sessions.get(message.id);
      if (session) attach(socket, session);
      return;
    }
    case 'remove': {
      const session = sessions.get(message.id);
      if (!session || session.exitCode === null) return;
      if (session.viewer) detach(session.viewer.socket);
      sessions.delete(session.id);
      session.screen.dispose();
      publishSessions();
      return;
    }
  }

  const session = socket.session;
  if (!session || session.id !== message.id || !session.viewer?.ready
      || session.exitCode !== null || session.stopping) return;

  if (message.type === 'input' && typeof message.data === 'string') {
    session.terminal.write(message.data);
  }
  if (message.type === 'resize') {
    const size = terminalSize(message);
    if (!size || (size.cols === session.screen.cols && size.rows === session.screen.rows)) return;
    session.terminal.resize(size.cols, size.rows);
    session.screen.resize(size.cols, size.rows);
  }
  if (message.type === 'stop') {
    stopSession(session);
    publishSessions();
  }
}

sockets.on('connection', (socket) => {
  publishSessions(socket);
  socket.on('close', () => detach(socket));
  socket.on('error', () => socket.terminate());
  socket.on('message', (data) => {
    let message;
    try {
      message = JSON.parse(data.toString());
      if (message && typeof message === 'object') handle(socket, message);
    } catch (error) {
      send(socket, { type: 'error', action: message?.type, message: error.message });
    }
  });
});

function validHost(request) {
  return origin && request.headers.host === origin.slice('http://'.length);
}

const server = createServer((request, response) => {
  if (!validHost(request) || request.method !== 'GET') {
    response.writeHead(403).end();
    return;
  }
  if (request.url === '/health') {
    response.writeHead(request.headers.authorization === 'Bearer ' + token ? 204 : 403, {
      'Cache-Control': 'no-store',
    }).end();
    return;
  }
  const asset = assets.get(request.url);
  if (!asset) {
    response.writeHead(404).end();
    return;
  }
  const [type, content] = asset;
  response.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' "
      + origin.replace('http:', 'ws:') + "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  }).end(content);
});

server.on('upgrade', (request, socket, head) => {
  const offered = request.headers['sec-websocket-protocol']?.split(',').map((value) => value.trim());
  if (shuttingDown || request.url !== '/terminal' || !validHost(request) || request.headers.origin !== origin
      || offered?.length !== 2 || offered[0] !== protocol || offered[1] !== token) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  sockets.handleUpgrade(request, socket, head, (client) => sockets.emit('connection', client));
});

server.listen(port, host, () => {
  origin = 'http://' + host + ':' + server.address().port;
  mkdirSync(dataDir, { recursive: true });
  const pending = stateFile + '.' + process.pid;
  writeFileSync(pending, JSON.stringify({ origin, token, pid: process.pid }));
  renameSync(pending, stateFile);
});
