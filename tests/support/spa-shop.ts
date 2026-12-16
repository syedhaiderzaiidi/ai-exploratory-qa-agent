import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A tiny client-rendered shop with the same markup hooks the SauceDemo adapter
 * reads: views re-render after a delay, titles are not headings, the cart is not
 * a <table> and every item has an identically labelled button. It lets the
 * adapter be tested offline; `bugs` switches on wrong sorting and a wrong total,
 * `deadControls` two buttons that do nothing and one picture for every product.
 */
const page = (bugs: boolean, dead: boolean) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>SPA shop</title><link rel="icon" href="data:,"></head><body><div id="app"></div>
<script>
const BUGS = ${bugs};
const DEAD = ${dead};
const picture = (p) => '<img alt="" width="8" height="8" src="data:image/svg+xml,' + (DEAD ? 'same' : encodeURIComponent(p.name)) + '">';
const PRODUCTS = [{ name: 'Alpha Mug', price: 1500 }, { name: 'Beta Lamp', price: 900 }, { name: 'Gamma Pack', price: 2500 }];
const cart = [];
let sort = 'az';
const money = (c) => '$' + (c / 100).toFixed(2);
const app = document.getElementById('app');
const later = (view) => setTimeout(view, 400);
const header = (title) => '<span data-test="title">' + title + '</span><button id="cart" aria-label="Cart, ' + cart.length + ' items">' + cart.length + '</button>';
const item = (p, control, cls) => '<div data-test="inventory-item"' + (cls ? ' class="' + cls + '"' : '') + '>' + picture(p) + '<div data-test="item-quantity">1</div><div data-test="inventory-item-name">' + p.name + '</div><div data-test="inventory-item-price">' + money(p.price) + '</div>' + control + '</div>';
function wire() { const c = document.getElementById('cart'); if (c) c.onclick = () => later(cartView); }
function login() {
  app.innerHTML = '<form><input placeholder="Username" id="u"><input placeholder="Password" id="p" type="password"><input type="submit" value="Login" data-test="login-button"></form>';
  app.querySelector('form').onsubmit = (e) => { e.preventDefault(); later(list); };
}
function list() {
  const by = { az: (a, b) => a.name.localeCompare(b.name), lohi: (a, b) => (BUGS ? b.price - a.price : a.price - b.price) }[sort];
  app.innerHTML = header('Products') + '<select data-test="sort"><option value="az">Name</option><option value="lohi">Price (low to high)</option></select>' +
    [...PRODUCTS].sort(by).map((p) => item(p, cart.includes(p) ? '<button data-r="' + p.name + '">Remove</button>' : '<button data-n="' + p.name + '">Add to cart</button>')).join('');
  const s = app.querySelector('select');
  s.value = sort;
  s.onchange = () => { sort = s.value; later(list); };
  app.querySelectorAll('[data-n]').forEach((b) => (b.onclick = () => { if (DEAD && b.dataset.n === 'Gamma Pack') return; cart.push(PRODUCTS.find((p) => p.name === b.dataset.n)); later(list); }));
  app.querySelectorAll('[data-r]').forEach((b) => (b.onclick = () => { if (DEAD && b.dataset.r === 'Alpha Mug') return; cart.splice(cart.findIndex((p) => p.name === b.dataset.r), 1); later(list); }));
  wire();
}
function cartView() {
  app.innerHTML = header('Your Cart') + cart.map((p, i) => item(p, '<button data-i="' + i + '">Remove</button>', 'cart_item')).join('') + '<button id="go">Checkout</button>';
  app.querySelectorAll('[data-i]').forEach((b) => (b.onclick = () => { cart.splice(Number(b.dataset.i), 1); later(cartView); }));
  document.getElementById('go').onclick = () => later(overview);
  wire();
}
function overview() {
  const sum = cart.reduce((s, p) => s + p.price, 0);
  app.innerHTML = header('Overview') + cart.map((p) => item(p, '', 'cart_item')).join('') +
    '<div data-test="subtotal-label">Item total: ' + money(sum) + '</div><div data-test="tax-label">Tax: $1.00</div><div data-test="total-label">Total: ' + money(sum + (BUGS ? 0 : 100)) + '</div>';
  wire();
}
login();
</script></body></html>`;

export async function startSpaShop(bugs = false, deadControls = false) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page(bugs, deadControls));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
