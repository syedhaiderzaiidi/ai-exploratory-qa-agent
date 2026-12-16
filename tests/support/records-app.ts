import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

/**
 * A local, synthetic "signed-in records" application for guided regression tests.
 * All names, people and figures are invented.
 */
export const APP_LOGIN = { email: 'tester@example.test', password: 'mock-pass-123' };

export interface AppState {
  /** Writes that reached the server. */
  writes: string[];
  rateLimited: boolean;
  /** The next data request answers 401 and drops the session. */
  expireOnce: boolean;
}

const RECORDS = [
  { name: 'Orchid Labs', industry: 'Robotics', value: '$12,000,000', contact: 'ada@example.test' },
  { name: 'Orchard Foods', industry: 'Farming', value: '$4,000,000', contact: 'bo@example.test' },
  { name: 'Quartz Health', industry: 'Health', value: '', contact: 'cy@example.test' },
];

const PAGE = `<!doctype html><html><head><title>Records</title></head><body><main>
<h1>Records</h1><p>Signed in as ${APP_LOGIN.email}</p>
<input type="search" aria-label="Search records" id="q">
<div id="filter" style="cursor:pointer">Industries</div>
<ul role="listbox" id="options" hidden><li role="option">Robotics</li><li role="option">Health</li><li role="option">Farming</li></ul>
<button id="add">Add to Pipeline</button> <button id="send">Send intro</button>
<table><thead><tr><th>Name</th><th>Industry</th><th>Value</th><th>Contact</th></tr></thead><tbody></tbody></table>
<p id="msg" role="status"></p>
</main><script>
let all = [], industry = '';
const body = document.querySelector('tbody');
function draw() {
  const q = document.getElementById('q').value.trim().toLowerCase();
  // Seeded defect: the Robotics filter also lets Farming through.
  const rows = all.filter((r) => r.name.toLowerCase().includes(q) && (!industry || r.industry === industry || (industry === 'Robotics' && r.industry === 'Farming')));
  body.innerHTML = rows.map((r) => '<tr><td>' + r.name + '</td><td>' + r.industry + '</td><td>' + r.value + '</td><td>' + r.contact + '</td></tr>').join('');
  document.getElementById('msg').textContent = rows.length ? '' : 'No records found';
}
async function load() {
  const res = await fetch('/api/records');
  if (res.status === 401) { location.href = '/login'; return; }
  if (!res.ok) return;
  all = await res.json(); draw();
}
document.getElementById('q').addEventListener('input', draw);
document.getElementById('filter').addEventListener('click', () => { document.getElementById('options').hidden = false; });
for (const o of document.querySelectorAll('[role=option]')) o.addEventListener('click', () => { industry = o.textContent; document.getElementById('options').hidden = true; draw(); });
document.getElementById('add').addEventListener('click', () => fetch('/api/pipeline', { method: 'POST', body: '{}' }).then(() => { document.getElementById('msg').textContent = 'Added'; }).catch(() => {}));
document.getElementById('send').addEventListener('click', () => fetch('/api/intro', { method: 'POST' }));
fetch('/api/telemetry', { method: 'POST', body: '{}' }).catch(() => {});
load();
</script></body></html>`;

const LOGIN = `<!doctype html><html><head><title>Sign in</title></head><body><main><h1>Sign in</h1>
<form method="post" action="/session"><label>Email <input name="email" type="email"></label><label>Password <input name="password" type="password"></label><button>Sign in</button></form>
</main></body></html>`;

export async function startRecordsApp() {
  const state: AppState = { writes: [], rateLimited: false, expireOnce: false };
  const signedIn = (req: IncomingMessage) => (req.headers.cookie ?? '').includes('sid=ok');
  const send = (res: ServerResponse, status: number, type: string, body: string, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
    res.end(body);
  };
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (path === '/login') return send(res, 200, 'text/html', LOGIN);
      if (path === '/session' && req.method === 'POST') {
        const form = new URLSearchParams(body);
        const ok = form.get('email') === APP_LOGIN.email && form.get('password') === APP_LOGIN.password;
        return send(res, 302, 'text/plain', '', ok ? { location: '/records', 'set-cookie': 'sid=ok; Path=/; HttpOnly' } : { location: '/login' });
      }
      if (!signedIn(req)) return path.startsWith('/api/') ? send(res, 401, 'application/json', '{}') : send(res, 302, 'text/plain', '', { location: '/login' });
      if (path === '/api/records') {
        if (state.rateLimited) return send(res, 429, 'application/json', '{}');
        if (state.expireOnce) {
          state.expireOnce = false;
          return send(res, 401, 'application/json', '{}', { 'set-cookie': 'sid=; Path=/; Max-Age=0' });
        }
        return send(res, 200, 'application/json', JSON.stringify(RECORDS));
      }
      if (req.method === 'POST') {
        if (path !== '/api/telemetry') state.writes.push(path);
        return send(res, 200, 'application/json', '{}');
      }
      if (path === '/records') return send(res, 200, 'text/html', PAGE);
      return send(res, 404, 'text/plain', 'not found');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, state, close: () => new Promise<void>((r) => server.close(() => r())) };
}
