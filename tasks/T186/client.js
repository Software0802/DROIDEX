const storageKey = 'droidex-cross-pc-probe-token';
const status = document.querySelector('#status');
const list = document.querySelector('#sessions');
const log = document.querySelector('#events');
let token = localStorage.getItem(storageKey);
let socket;
let cursor = 0;
let session;
let retry;
const messages = [];
const outbox = new Map();

function write(message) {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ v: 1, ...message }));
  }
}

function connect() {
  clearTimeout(retry);
  const url = new URL('/cross-pc-probe/socket', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const link = new WebSocket(url);
  const previous = socket;
  socket = link;
  previous?.close();
  status.textContent = '连接中';
  link.onopen = () => {
    if (socket !== link) return;
    status.textContent = '已连接，等待配对';
    write({ type: 'resume', token, after: cursor });
  };
  link.onclose = ({ code }) => {
    if (socket !== link) return;
    status.textContent = `连接关闭 (${code})`;
    if (code !== 4403) retry = setTimeout(connect, 1200);
  };
  link.onmessage = ({ data }) => {
    if (socket !== link) return;
    const message = JSON.parse(data);
    if (message.type === 'paired') {
      token = message.token;
      localStorage.setItem(storageKey, token);
      status.textContent = '已配对';
      write({ type: 'list' });
      return;
    }
    messages.push(message);
    if (message.type === 'revoked') {
      status.textContent = '授权已失效';
      session = undefined;
      list.replaceChildren();
      log.textContent = '';
      outbox.clear();
      return;
    }
    if (message.type === 'ready' && message.authenticated) {
      status.textContent = '已连接 A';
      write({ type: 'list' });
      for (const pending of outbox.values()) write(pending);
    }
    if (message.type === 'pending') status.textContent = `等待 A 批准 ${message.id}`;
    if (message.type === 'sessions') {
      session = message.items[0]?.sessionId;
      if (!session) log.textContent = '';
      list.replaceChildren(
        ...message.items.map(({ title }) => {
          const row = document.createElement('li');
          row.textContent = title;
          return row;
        }),
      );
    }
    if (message.type === 'accepted') outbox.delete(message.clientMessageId);
    if (message.type === 'event') {
      if (message.seq <= cursor) return;
      if (message.seq !== cursor + 1) {
        status.textContent = '事件序号出现缺口';
        link.close(4403);
        return;
      }
      cursor = message.seq;
      log.textContent += `${message.seq} ${message.kind} ${message.text ?? ''}\n`;
    }
    if (message.type === 'error') log.textContent += `${message.code}\n`;
  };
}

function send(sessionId, text, clientMessageId = crypto.randomUUID()) {
  const message = { type: 'sendText', sessionId, text, clientMessageId };
  outbox.set(clientMessageId, message);
  write(message);
  return clientMessageId;
}

document.querySelector('#pair').onclick = () => {
  token = null;
  cursor = 0;
  localStorage.removeItem(storageKey);
  write({ type: 'pair' });
};
document.querySelector('#list').onclick = () => write({ type: 'list' });
document.querySelector('#reconnect').onclick = connect;
document.querySelector('#compose').onsubmit = (event) => {
  event.preventDefault();
  if (session) send(session, document.querySelector('#text').value);
};
window.probe = { write, send, connect, messages, cursor: () => cursor };
connect();
