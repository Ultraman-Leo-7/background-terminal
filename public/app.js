'use strict';

const $ = (id) => document.getElementById(id);
const directory = $('directory');
const shell = $('shell');
const list = $('session-list');
const terminalElement = $('terminal');
const token = location.hash.slice(1);
const shellNames = { powershell: 'PowerShell', cmd: 'CMD' };
const term = new Terminal({
  fontFamily: 'Consolas, "Microsoft YaHei Mono", "Microsoft YaHei UI", monospace',
  fontSize: 15,
  lineHeight: 1.24,
  scrollback: 0,
  disableStdin: true,
  windowsPty: { backend: 'conpty' },
  theme: {
    background: '#10141d',
    foreground: '#e8edf7',
    cursor: '#b7cbff',
    selectionBackground: '#405d8d',
  },
});
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);

let socket;
let sessions = [];
let selected = null;
let ready = false;
let opened = false;
let creating = false;
let viewVersion = 0;
let previousSize = '';
directory.value = localStorage.getItem('directory') ?? '';
shell.value = localStorage.getItem('shell') ?? 'powershell';

function connected() {
  return socket?.readyState === WebSocket.OPEN;
}

function send(type, details = {}) {
  if (connected()) socket.send(JSON.stringify({ type, ...details }));
}

function showNotice(message = '') {
  const notice = $('notice');
  notice.textContent = message;
  notice.hidden = !message;
}

function sessionStatus(session) {
  if (session.stopping) return '正在结束';
  return session.exitCode === null ? '运行中' : '已结束 · ' + session.exitCode;
}

function folderName(path) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

function render() {
  $('create').disabled = !connected() || creating;
  list.replaceChildren();
  for (const session of sessions) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'session-button';
    button.title = session.cwd;
    if (session.id === selected) button.setAttribute('aria-current', 'true');

    const dot = document.createElement('span');
    dot.className = session.exitCode === null ? 'dot' : 'dot ended';
    dot.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'label';
    const name = document.createElement('span');
    name.className = 'folder';
    name.textContent = folderName(session.cwd);
    const detail = document.createElement('small');
    detail.textContent = shellNames[session.shell] + ' · ' + sessionStatus(session);
    label.append(name, detail);
    button.append(dot, label);
    button.addEventListener('click', () => selectSession(session.id));
    item.append(button);
    list.append(item);
  }

  const session = sessions.find(({ id }) => id === selected);
  $('terminal-bar').hidden = !session;
  $('empty').hidden = Boolean(session);
  terminalElement.hidden = !session;
  if (!session) return;
  $('session-title').textContent = shellNames[session.shell];
  $('session-path').textContent = session.cwd;
  $('session-path').title = session.cwd;
  $('session-status').textContent = sessionStatus(session);
  $('session-status').dataset.running = String(session.exitCode === null);
  $('stop').hidden = session.exitCode !== null;
  $('stop').disabled = !connected() || !ready || session.stopping;
  $('remove').hidden = session.exitCode === null;
  $('remove').disabled = !connected();
}

function setReady(value) {
  ready = value;
  term.options.disableStdin = !value;
}

function selectSession(id, focus = true) {
  if (selected === id && ready) {
    if (focus) term.focus();
    return;
  }
  selected = id;
  viewVersion++;
  previousSize = '';
  setReady(false);
  showNotice();
  render();
  if (!id) {
    localStorage.removeItem('session');
    return;
  }
  if (!opened) {
    term.open(terminalElement);
    opened = true;
  }
  localStorage.setItem('session', id);
  term.reset();
  send('attach', { id });
  if (focus) term.focus();
}

function resizeTerminal() {
  if (!ready || terminalElement.hidden || !connected()) return;
  fit.fit();
  const size = term.cols + 'x' + term.rows;
  if (size === previousSize) return;
  previousSize = size;
  send('resize', { id: selected, cols: term.cols, rows: term.rows });
}

function receive({ data }) {
  const message = JSON.parse(data);
  switch (message.type) {
    case 'sessions': {
      sessions = message.sessions;
      if (sessions.some(({ id }) => id === selected)) {
        render();
      } else {
        const saved = localStorage.getItem('session');
        const next = sessions.find(({ id }) => id === saved) ?? sessions[0];
        selectSession(next?.id ?? null, false);
      }
      return;
    }
    case 'created':
      creating = false;
      localStorage.setItem('directory', directory.value);
      localStorage.setItem('shell', shell.value);
      selectSession(message.id);
      return;
    case 'error':
      if (message.action === 'create') creating = false;
      render();
      showNotice(message.message);
      return;
  }
  if (message.id !== selected) return;
  switch (message.type) {
    case 'snapshot': {
      const version = viewVersion;
      term.options.scrollback = message.scrollback;
      term.resize(message.cols, message.rows);
      term.write('\x1bc' + message.data, () => {
        if (version !== viewVersion) return;
        setReady(true);
        render();
        resizeTerminal();
      });
      break;
    }
    case 'output':
      term.write(message.data);
      break;
    case 'taken':
      viewVersion++;
      setReady(false);
      render();
      showNotice('会话已在另一个窗口打开。点击侧栏中的会话可重新连接。');
      break;
  }
}

function connectionStatus(text, active = false) {
  const status = $('connection');
  status.textContent = text;
  status.dataset.connected = String(active);
}

function connect() {
  socket = new WebSocket('ws://' + location.host + '/terminal', ['background-terminal', token]);
  socket.addEventListener('open', () => {
    connectionStatus('已连接到本机后台', true);
    showNotice();
    if (selected) send('attach', { id: selected });
    render();
  });
  socket.addEventListener('message', receive);
  socket.addEventListener('close', () => {
    connectionStatus('连接断开，正在重连');
    viewVersion++;
    creating = false;
    previousSize = '';
    setReady(false);
    if (opened) term.reset();
    render();
    showNotice('如果后台已退出，请重新双击 start.cmd。');
    setTimeout(connect, 1500);
  });
}

$('new-session').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!connected() || creating) return;
  showNotice();
  creating = true;
  render();
  send('create', {
    cwd: directory.value,
    shell: shell.value,
    cols: term.cols,
    rows: term.rows,
  });
});

$('stop').addEventListener('click', () => {
  if (confirm('结束此会话及其正在运行的任务？')) send('stop', { id: selected });
});

$('remove').addEventListener('click', () => send('remove', { id: selected }));
term.onData((data) => { if (ready) send('input', { id: selected, data }); });
term.attachCustomKeyEventHandler((event) => {
  if (!event.ctrlKey || !event.shiftKey || event.altKey) return true;
  const key = event.key.toLowerCase();
  if (key !== 'c' && key !== 'v') return true;
  if (event.type === 'keydown') {
    event.preventDefault();
    if (key === 'c' && term.hasSelection()) {
      navigator.clipboard.writeText(term.getSelection()).catch(() => showNotice('无法访问剪贴板。'));
    }
    if (key === 'v' && ready) {
      navigator.clipboard.readText().then((text) => term.paste(text))
        .catch(() => showNotice('无法访问剪贴板。'));
    }
  }
  return false;
});
new ResizeObserver(resizeTerminal).observe(terminalElement);

if (/^[a-f0-9]{64}$/.test(token)) connect();
else {
  connectionStatus('未连接');
  showNotice('请双击 start.cmd 打开后台终端。');
}
