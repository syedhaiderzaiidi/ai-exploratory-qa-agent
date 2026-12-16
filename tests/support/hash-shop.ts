import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A tiny hash-routed shop with none of the markup the older fixtures rely on: no
 * tables, no test ids, no add button on the list, icon-only quantity buttons,
 * inline field errors without role="alert" and a currency other than dollars.
 * `bugs` makes the basket total wrong.
 */
const page = (bugs: boolean) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Hash shop</title><link rel="icon" href="data:,"></head><body>
<header><a href="#/">Home of tea</a><a href="#/cart">Basket</a></header><main></main>
<footer><p id="said"></p></footer>
<script>
const BUGS = ${bugs};
const TEAS = [{ id: 'a', name: 'Assam Gold', price: 1100 }, { id: 'b', name: 'Bai Mu Dan', price: 1450 }, { id: 'c', name: 'Ceylon Dawn', price: 900 }];
const money = (c) => '€' + (c / 100).toFixed(2);
const read = () => JSON.parse(localStorage.getItem('basket') || '{}');
const write = (b) => localStorage.setItem('basket', JSON.stringify(b));
const main = document.querySelector('main');
const picture = (t) => '<img alt="' + t.name + '" width="8" height="8" src="data:image/svg+xml,' + t.id + '">';
const icon = '<svg width="8" height="8"></svg>';
function list(query) {
  const shown = TEAS.filter((t) => t.name.toLowerCase().includes(query.toLowerCase()));
  document.getElementById('results').innerHTML = shown.map((t) => '<a class="card" href="#/tea/' + t.id + '">' + picture(t) + '<div class="card-body"><h3>' + t.name + '</h3><p>Loose leaf.</p><div class="card-price">' + money(t.price) + ' <span>per 100g</span></div></div></a>').join('') || '<p>Nothing found</p>';
}
function view() {
  const [, route, id] = location.hash.split('/');
  const basket = read();
  if (route === 'tea') {
    const t = TEAS.find((x) => x.id === id);
    main.innerHTML = picture(t) + '<h1>' + t.name + '</h1><p>' + money(t.price) + '</p><button id="add">Add to bag</button>';
    document.getElementById('add').onclick = () => { const b = read(); b[id] = (b[id] || 0) + 1; write(b); };
  } else if (route === 'cart') {
    const lines = TEAS.filter((t) => basket[t.id]);
    const total = lines.reduce((s, t) => s + t.price * basket[t.id], 0) + (BUGS ? 100 : 0);
    main.innerHTML = '<h1>Basket</h1><ul>' + lines.map((t) => '<li class="cart-line">' + picture(t) + '<a href="#/tea/' + t.id + '">' + t.name + '</a><span>' + money(t.price) + ' each</span><div><button data-d="' + t.id + '">' + icon + '</button><span>' + basket[t.id] + '</span><button data-i="' + t.id + '">' + icon + '</button></div><strong>' + money(t.price * basket[t.id]) + '</strong></li>').join('') + '</ul>' +
      '<div class="summary"><span>Total</span><strong>' + money(total) + '</strong></div><a href="#/checkout">Continue to checkout</a>';
  } else if (route === 'checkout') {
    main.innerHTML = '<h1>Checkout</h1><form novalidate>' + ['First name', 'City'].map((p) => '<div><input placeholder="' + p + '"></div>').join('') + '<button>Continue</button></form>';
    main.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      let ok = true;
      main.querySelectorAll('input').forEach((i) => {
        i.parentElement.querySelector('.field-error')?.remove();
        if (!i.value) { ok = false; i.insertAdjacentHTML('afterend', '<span class="field-error">This field is required</span>'); }
      });
      if (!ok) return;
      const b = read();
      const lines = TEAS.filter((t) => b[t.id]);
      const sum = lines.reduce((s, t) => s + t.price * b[t.id], 0);
      main.innerHTML = '<h1>Review</h1><ul>' + lines.map((t) => '<li><span>' + b[t.id] + ' × ' + t.name + '</span><span>' + money(t.price * b[t.id]) + '</span></li>').join('') + '</ul>' +
        '<div><div><span>Subtotal</span><span>' + money(sum) + '</span></div><div><span>Shipping</span><span>' + money(500) + '</span></div><div><span>Total</span><span>' + money(sum + 500) + '</span></div></div><button id="place">Place order</button>';
      document.getElementById('place').onclick = (ev) => {
        ev.target.disabled = true;
        ev.target.textContent = 'Placing order…';
        setTimeout(() => { write({}); main.innerHTML = '<h1>Thank you</h1><p>Order placed.</p>'; }, 1200);
      };
    };
  } else {
    main.innerHTML = '<h1>Teas</h1><input type="search" placeholder="Search teas"><div id="results"></div>';
    main.querySelector('input').oninput = (e) => setTimeout(() => list(e.target.value), 800);
    // The catalogue arrives after a still placeholder, later than any quiet window.
    document.getElementById('results').innerHTML = '<div class="card skeleton">&nbsp;</div>';
    setTimeout(() => list(''), 900);
  }
}
onhashchange = view;
view();
</script></body></html>`;

export async function startHashShop(bugs = false) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page(bugs));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
