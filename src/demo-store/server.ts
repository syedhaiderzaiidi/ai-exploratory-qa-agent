import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { PRODUCTS, formatCents, type Product } from './catalog.ts';
import { parseDefects, type DefectId } from './defects.ts';

export interface DemoStoreOptions {
  port?: number;
  host?: string;
  defects?: Set<DefectId>;
  username?: string;
  password?: string;
}

interface Session {
  user: string | null;
  cart: Map<string, number>;
  flash: string | null;
}

interface CartLine {
  product: Product;
  qty: number;
  subtotalCents: number;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const POSTAL_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{2,9}$/;

export const DEMO_DEFAULT_USERNAME = 'shopper';
export const DEMO_DEFAULT_PASSWORD = 'demo-pass-123';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const STYLE = `
*{box-sizing:border-box}body{margin:0;font-family:system-ui,Segoe UI,Arial,sans-serif;color:#1d2433;background:#f6f7fb}
header{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:12px 20px;background:#1f3a5f;color:#fff}
header a{color:#fff}nav{display:flex;gap:16px;flex-wrap:wrap}main{max-width:960px;margin:0 auto;padding:20px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:16px}
article.product{background:#fff;border:1px solid #d8dce6;border-radius:8px;padding:14px;display:flex;flex-direction:column;gap:8px}
article.product h2{font-size:1.05rem;margin:0}.price{font-weight:700}
button,input,select{font:inherit}button{background:#1f5fbf;color:#fff;border:0;border-radius:6px;padding:8px 12px;cursor:pointer}
button.secondary{background:#5a6478}input{padding:7px 9px;border:1px solid #9aa3b5;border-radius:6px;max-width:100%}
table{width:100%;border-collapse:collapse;background:#fff}th,td{padding:8px;border-bottom:1px solid #e1e4ec;text-align:left}
tfoot td{font-weight:700}[role=alert]{background:#fdecec;border:1px solid #e0a3a3;color:#8a1c1c;padding:10px;border-radius:6px;margin-bottom:12px}
.notice{background:#e8f4ea;border:1px solid #9bc9a4;padding:10px;border-radius:6px;margin-bottom:12px}
form.stack{display:flex;flex-direction:column;gap:12px;max-width:420px}label{display:flex;flex-direction:column;gap:4px}
.table-wrap{overflow-x:auto;position:relative}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
`;

function page(title: string, body: string, session: Session | null, extraHead = ''): string {
  const count = session ? [...session.cart.values()].reduce((a, b) => a + b, 0) : 0;
  const nav = session?.user
    ? `<nav aria-label="Main"><a href="/catalog">Catalog</a><a href="/cart">Cart (${count})</a><a href="/logout">Log out</a></nav>`
    : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Demo Shop</title><style>${STYLE}</style>${extraHead}</head>
<body><header><strong>Demo Shop</strong>${nav}</header><main>${body}</main></body></html>`;
}

export function createDemoStore(options: DemoStoreOptions = {}) {
  const defects = options.defects ?? new Set<DefectId>();
  const username = options.username ?? DEMO_DEFAULT_USERNAME;
  const password = options.password ?? DEMO_DEFAULT_PASSWORD;
  const sessions = new Map<string, Session>();
  const orders = new Map<string, { totalCents: number; name: string }>();
  const has = (d: DefectId) => defects.has(d);

  function cartLines(s: Session): CartLine[] {
    const lines: CartLine[] = [];
    for (const [id, qty] of s.cart) {
      const product = PRODUCTS.find((p) => p.id === id);
      if (!product) continue;
      const billedQty = has('bulk-quantity-subtotal') && qty >= 3 ? qty - 1 : qty;
      lines.push({ product, qty, subtotalCents: product.priceCents * billedQty });
    }
    return lines;
  }

  function cartTotal(lines: CartLine[]): number {
    const counted = has('cart-total-drops-line') && lines.length >= 2 ? lines.slice(0, -1) : lines;
    return counted.reduce((sum, l) => sum + l.subtotalCents, 0);
  }

  function parseQty(raw: string): { ok: true; qty: number } | { ok: false } {
    if (!/^-?\d+$/.test(raw.trim())) return { ok: false };
    const qty = Number(raw.trim());
    if (has('quantity-bounds-unchecked')) return qty >= 0 ? { ok: true, qty } : { ok: false };
    return qty >= 1 && qty <= 10 ? { ok: true, qty } : { ok: false };
  }

  function getSession(req: http.IncomingMessage, res: http.ServerResponse): Session {
    const cookie = req.headers.cookie ?? '';
    const sid = /(?:^|;\s*)sid=([a-f0-9]{32})/.exec(cookie)?.[1];
    if (sid && sessions.has(sid)) return sessions.get(sid)!;
    const id = randomBytes(16).toString('hex');
    const s: Session = { user: null, cart: new Map(), flash: null };
    sessions.set(id, s);
    res.setHeader('Set-Cookie', `sid=${id}; HttpOnly; SameSite=Lax; Path=/`);
    return s;
  }

  async function readForm(req: http.IncomingMessage): Promise<URLSearchParams> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > 64_000) throw new Error('Body too large');
      chunks.push(c as Buffer);
    }
    return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  }

  function send(res: http.ServerResponse, status: number, html: string) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
  }
  function redirect(res: http.ServerResponse, to: string) {
    res.writeHead(303, { Location: to });
    res.end();
  }

  function loginPage(s: Session, error?: string) {
    return page(
      'Log in',
      `<h1>Log in</h1>${error ? `<div role="alert">${esc(error)}</div>` : ''}
<form class="stack" method="post" action="/login">
<label>Username<input name="username" autocomplete="username"></label>
<label>Password<input name="password" type="password" autocomplete="current-password"></label>
<button type="submit">Log in</button></form>`,
      s,
    );
  }

  function catalogPage(s: Session, q: string) {
    const query = q.trim();
    const matches = PRODUCTS.filter((p) =>
      query === ''
        ? true
        : has('search-case-sensitive')
          ? p.name.includes(query)
          : p.name.toLowerCase().includes(query.toLowerCase()),
    );
    const items = matches
      .map(
        (p) => `<article class="product"><h2>${esc(p.name)}</h2><p>${esc(p.description)}</p>
<p class="price">${formatCents(p.priceCents)}</p>
<form method="post" action="/cart/add"><input type="hidden" name="id" value="${p.id}"><button type="submit" aria-label="Add ${esc(p.name)} to cart">Add to cart</button></form></article>`,
      )
      .join('');
    const flash = s.flash ? `<div class="notice" role="status">${esc(s.flash)}</div>` : '';
    s.flash = null;
    return page(
      'Catalog',
      `<h1>Products</h1>${flash}
<form role="search" method="get" action="/catalog"><label>Search products<input name="q" value="${esc(query)}"></label> <button type="submit">Search</button></form>
${query ? `<p>Showing results for “${esc(query)}”</p>` : ''}
${matches.length ? `<section class="grid" aria-label="Product list">${items}</section>` : '<p>No products found.</p>'}`,
      s,
    );
  }

  function cartPage(s: Session, error?: string) {
    const lines = cartLines(s);
    const rows = lines
      .map(
        (l) => `<tr><td>${esc(l.product.name)}</td><td>${formatCents(l.product.priceCents)}</td>
<td><form method="post" action="/cart/update"><input type="hidden" name="id" value="${l.product.id}">
<input name="qty" inputmode="numeric" value="${l.qty}" aria-label="Quantity for ${esc(l.product.name)}" size="4"> <button type="submit" aria-label="Update quantity for ${esc(l.product.name)}">Update</button></form></td>
<td>${formatCents(l.subtotalCents)}</td>
<td><form method="post" action="/cart/remove"><input type="hidden" name="id" value="${l.product.id}"><button class="secondary" type="submit" aria-label="Remove ${esc(l.product.name)}">Remove</button></form></td></tr>`,
      )
      .join('');
    const script = has('cart-script-error')
      ? `<script>document.addEventListener('DOMContentLoaded',function(){var w=window.cartWidget;w.highlight(document.querySelectorAll('tbody tr'));});</script>`
      : `<script>document.addEventListener('DOMContentLoaded',function(){var rows=document.querySelectorAll('tbody tr');rows.forEach(function(r){r.dataset.ready='1';});});</script>`;
    const body = lines.length
      ? `<h1>Your cart</h1>${error ? `<div role="alert">${esc(error)}</div>` : ''}
<div class="table-wrap"><table><caption class="sr-only">Cart contents</caption><thead><tr><th scope="col">Product</th><th scope="col">Unit price</th><th scope="col">Quantity</th><th scope="col">Subtotal</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
<tbody>${rows}</tbody><tfoot><tr><td colspan="3">Total</td><td>${formatCents(cartTotal(lines))}</td><td></td></tr></tfoot></table></div>
<p><a href="/checkout">Proceed to checkout</a></p>`
      : `<h1>Your cart</h1>${error ? `<div role="alert">${esc(error)}</div>` : ''}<p>Your cart is empty.</p><p><a href="/catalog">Continue shopping</a></p>`;
    return page('Cart', body, s, script);
  }

  function checkoutPage(s: Session, values: Record<string, string> = {}, errors: string[] = []) {
    const v = (k: string) => esc(values[k] ?? '');
    return page(
      'Checkout',
      `<h1>Checkout</h1>${errors.length ? `<div role="alert"><p>Please fix the following:</p><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
<form class="stack" method="post" action="/checkout" novalidate>
<label>Full name<input name="fullName" value="${v('fullName')}" autocomplete="name"></label>
<label>Email<input name="email" value="${v('email')}" autocomplete="email"></label>
<label>Address<input name="address" value="${v('address')}" autocomplete="street-address"></label>
<label>Postal code<input name="postalCode" value="${v('postalCode')}" autocomplete="postal-code"></label>
<button type="submit">Place order</button></form>`,
      s,
    );
  }

  function validateCheckout(f: URLSearchParams): string[] {
    const errors: string[] = [];
    const get = (k: string) => (f.get(k) ?? '').trim();
    if (!get('fullName')) errors.push('Full name is required.');
    if (!get('email')) errors.push('Email is required.');
    else if (!has('checkout-accepts-invalid-email') && !EMAIL_RE.test(get('email'))) errors.push('Enter a valid email address.');
    if (!get('address')) errors.push('Address is required.');
    if (!has('checkout-postal-optional')) {
      if (!get('postalCode')) errors.push('Postal code is required.');
      else if (!POSTAL_RE.test(get('postalCode'))) errors.push('Enter a valid postal code.');
    }
    return errors;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      if (path === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
        return;
      }
      if (path === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      const s = getSession(req, res);
      if (path === '/' ) return redirect(res, s.user ? '/catalog' : '/login');
      if (path === '/login' && req.method === 'GET') return send(res, 200, loginPage(s));
      if (path === '/login' && req.method === 'POST') {
        const f = await readForm(req);
        if (f.get('username') === username && f.get('password') === password) {
          s.user = username;
          return redirect(res, '/catalog');
        }
        return send(res, 200, loginPage(s, 'Invalid username or password.'));
      }
      if (path === '/logout') {
        s.user = null;
        s.cart.clear();
        return redirect(res, '/login');
      }
      if (!s.user) return redirect(res, '/login');
      if (path === '/catalog') return send(res, 200, catalogPage(s, url.searchParams.get('q') ?? ''));
      if (path === '/cart' && req.method === 'GET') return send(res, 200, cartPage(s));
      if (path === '/cart/add' && req.method === 'POST') {
        const f = await readForm(req);
        const p = PRODUCTS.find((x) => x.id === f.get('id'));
        if (p) {
          s.cart.set(p.id, Math.min((s.cart.get(p.id) ?? 0) + 1, 10));
          s.flash = `${p.name} added to cart.`;
        }
        return redirect(res, '/catalog');
      }
      if (path === '/cart/update' && req.method === 'POST') {
        const f = await readForm(req);
        const id = f.get('id') ?? '';
        if (!s.cart.has(id)) return redirect(res, '/cart');
        const parsed = parseQty(f.get('qty') ?? '');
        if (!parsed.ok) return send(res, 422, cartPage(s, 'Quantity must be a whole number between 1 and 10.'));
        s.cart.set(id, parsed.qty);
        return redirect(res, '/cart');
      }
      if (path === '/cart/remove' && req.method === 'POST') {
        const f = await readForm(req);
        s.cart.delete(f.get('id') ?? '');
        return redirect(res, '/cart');
      }
      if (path === '/checkout' && req.method === 'GET') {
        if (s.cart.size === 0) return redirect(res, '/cart');
        return send(res, 200, checkoutPage(s));
      }
      if (path === '/checkout' && req.method === 'POST') {
        const f = await readForm(req);
        if (s.cart.size === 0) return redirect(res, '/cart');
        const errors = validateCheckout(f);
        if (errors.length) return send(res, 422, checkoutPage(s, Object.fromEntries(f), errors));
        const id = randomBytes(4).toString('hex').toUpperCase();
        orders.set(id, { totalCents: cartTotal(cartLines(s)), name: (f.get('fullName') ?? '').trim() });
        s.cart.clear();
        return redirect(res, `/order/${id}`);
      }
      const orderMatch = /^\/order\/([A-F0-9]{8})$/.exec(path);
      if (orderMatch) {
        const o = orders.get(orderMatch[1]!);
        if (!o) return send(res, 404, page('Not found', '<h1>Order not found</h1>', s));
        return send(
          res,
          200,
          page('Order confirmed', `<h1>Order confirmed</h1><p>Thank you, ${esc(o.name)}.</p><p>Order number ${orderMatch[1]}</p><p>Order total: <strong>${formatCents(o.totalCents)}</strong></p><p><a href="/catalog">Back to catalog</a></p>`, s),
        );
      }
      send(res, 404, page('Not found', '<h1>Page not found</h1>', s));
    } catch {
      if (!res.headersSent) send(res, 500, '<h1>Server error</h1>');
    }
  });

  return {
    server,
    listen(): Promise<string> {
      return new Promise((resolve) => {
        server.listen(options.port ?? 4310, options.host ?? '127.0.0.1', () => {
          const addr = server.address();
          const port = typeof addr === 'object' && addr ? addr.port : options.port;
          resolve(`http://127.0.0.1:${port}`);
        });
      });
    },
    close(): Promise<void> {
      return new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const defects = parseDefects(process.env.DEMO_DEFECTS);
  const store = createDemoStore({ port: Number(process.env.DEMO_PORT || 4310), defects });
  store.listen().then((url) => {
    // Never print defect names: logs may be captured into evidence.
    console.log(`Demo store listening on ${url} (configuration: ${defects.size ? 'seeded' : 'clean'})`);
  });
}
