import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A small, generic web application for offline validation of the version-2
 * oracles. Every page exists in a correct form and, with `faulty`, in a broken
 * form that exercises one failure class:
 *
 *   /subscribe  refusal shown only as a red banner with no ARIA role (misread outcome)
 *   /contact    a "Sending…" state that never finishes (async outcome, loading limit)
 *   /basket     a "+" control that removes one, a counter that is not updated,
 *               a total that leaves out delivery (state transition, calculation)
 *   /profile    a name silently cut to 12 characters on blur, notes wiped by
 *               "Preview" (data loss)
 *   /layout     a fixed-width table, unlabelled image, low contrast, cramped tiny
 *               buttons and no visible focus (visual, accessibility, mobile)
 *   /stuck      a button that never does anything (unproductive loops)
 *
 * It names no real product and has no relation to any benchmark application.
 */

const shell = (title: string, body: string, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="icon" href="data:,">
<style>body{font-family:system-ui,sans-serif;margin:16px;color:#1b1b1b}button,input,textarea{font:inherit;padding:8px 12px;min-height:40px}nav a,li a{display:inline-block;padding:10px 8px}label{display:block;margin-top:8px}</style></head>
<body><nav aria-label="Main"><a href="/">Home</a> <a href="/basket">Basket <span id="count">(3)</span></a></nav><main><h1>${title}</h1>${body}</main><script>${script}</script></body></html>`;

function page(path: string, faulty: boolean): string | null {
  switch (path) {
    case '/':
      return shell('Lab home', '<ul><li><a href="/subscribe">Newsletter</a></li><li><a href="/contact">Contact</a></li><li><a href="/profile">Profile</a></li><li><a href="/layout">Layout</a></li></ul>');
    case '/subscribe':
      return shell(
        'Newsletter',
        '<form id="f"><label for="email">Email address</label><input id="email" name="email" type="email" required><button type="submit">Subscribe</button></form><div id="out"></div>',
        `document.getElementById('f').onsubmit = (e) => { e.preventDefault(); setTimeout(() => {
          const out = document.getElementById('out');
          ${faulty ? `out.innerHTML = '<div class="banner" style="background:#fde2e2;color:#a40000;padding:8px">Sorry, we could not subscribe you right now.</div>';` : `document.getElementById('f').remove(); out.innerHTML = '<p role="status" style="color:#0a6b2d">Thanks, you are subscribed.</p>';`}
        }, 200); };`,
      );
    case '/contact':
      return shell(
        'Contact',
        '<form id="f"><label for="msg">Message</label><textarea id="msg" name="msg" required></textarea><button id="send" type="submit">Send</button></form><div id="out" role="status"></div>',
        `document.getElementById('f').onsubmit = (e) => { e.preventDefault(); const b = document.getElementById('send'); b.textContent = 'Sending…'; b.setAttribute('aria-busy', 'true'); b.disabled = true;
          ${faulty ? '' : `setTimeout(() => { document.getElementById('f').remove(); document.getElementById('out').textContent = 'Message sent. Thank you!'; }, 500);`} };`,
      );
    case '/basket':
      return shell(
        'Your basket',
        `<table><thead><tr><th scope="col">Item</th><th scope="col">Price</th><th scope="col">Quantity</th></tr></thead><tbody>
<tr class="item"><td class="name">Blue cup</td><td>$4.00</td><td><button aria-label="Decrease quantity of Blue cup" data-d="0">−</button> <span class="qty">2</span> <button aria-label="Increase quantity of Blue cup" data-i="0">+</button></td></tr>
<tr class="item"><td class="name">Red pen</td><td>$1.50</td><td><button aria-label="Decrease quantity of Red pen" data-d="1">−</button> <span class="qty">1</span> <button aria-label="Increase quantity of Red pen" data-i="1">+</button></td></tr>
</tbody></table>
<div id="sum"><p>Subtotal: <span id="sub">$9.50</span></p><p>Delivery: <span>$2.00</span></p><p>Total: <span id="tot">$11.50</span></p></div>`,
        `const prices = [400, 150]; const q = [2, 1]; const FAULTY = ${faulty};
        const money = (c) => '$' + (c / 100).toFixed(2);
        function render() {
          document.querySelectorAll('.qty').forEach((el, i) => (el.textContent = String(q[i])));
          const sub = q.reduce((s, n, i) => s + n * prices[i], 0);
          document.getElementById('sub').textContent = money(sub);
          document.getElementById('tot').textContent = money(FAULTY ? sub : sub + 200);
          if (!FAULTY) document.getElementById('count').textContent = '(' + q.reduce((a, b) => a + b, 0) + ')';
        }
        document.querySelectorAll('[data-i]').forEach((b) => (b.onclick = () => { const i = Number(b.dataset.i); q[i] = FAULTY && i === 0 ? q[i] - 1 : q[i] + 1; render(); }));
        document.querySelectorAll('[data-d]').forEach((b) => (b.onclick = () => { const i = Number(b.dataset.d); q[i] = Math.max(1, q[i] - 1); render(); }));
        render();`,
      );
    case '/profile':
      return shell(
        'Profile',
        '<form id="f"><label for="name">Display name</label><input id="name" name="name"><label for="notes">Delivery notes</label><textarea id="notes" name="notes"></textarea><button type="button" id="preview">Preview</button></form><div id="pv"></div>',
        `const FAULTY = ${faulty};
        document.getElementById('name').addEventListener('blur', (e) => { if (FAULTY) e.target.value = e.target.value.slice(0, 12); });
        document.getElementById('preview').onclick = () => { const n = document.getElementById('notes'); document.getElementById('pv').textContent = 'Preview: ' + n.value; if (FAULTY) n.value = ''; };`,
      );
    case '/layout':
      return faulty
        ? shell(
            'Layout',
            `<style>button:focus{outline:none}.tiny{width:14px;height:14px;min-height:0;padding:0;margin:0}</style>
<p style="color:#b5b5b5">Prices include tax.</p><img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40'/%3E" width="40" height="40">
<table style="width:900px"><tr><td>Wide row that does not fit a phone</td><td>more</td><td>more</td></tr></table>
<div><button class="tiny" aria-label="Previous">‹</button><button class="tiny" aria-label="Next">›</button></div><button>Continue</button>`,
          )
        : shell(
            'Layout',
            `<p>Prices include tax.</p><img alt="Product photo" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40'/%3E" width="40" height="40">
<table style="max-width:100%"><tr><td>Row that fits</td></tr></table><div><button aria-label="Previous">‹</button> <button aria-label="Next">›</button></div><button>Continue</button>`,
          );
    case '/stuck':
      return shell('Stuck', '<button id="go">Load more</button><p>Results: 3</p>', faulty ? '' : `document.getElementById('go').onclick = () => document.querySelector('p').textContent = 'Results: 6';`);
    default:
      return null;
  }
}

export async function startLab(faulty: boolean) {
  const server = createServer((req, res) => {
    const html = page(new URL(req.url ?? '/', 'http://x').pathname, faulty);
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html ?? 'Not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

export const LAB_REQUIREMENTS = [
  'REQ-NEWS-01: A visitor can subscribe to the newsletter with a valid email address and is told that it worked.',
  'REQ-CONT-01: Sending the contact form confirms that the message was sent.',
  'REQ-CART-01: The quantity controls change an item quantity by one.',
  'REQ-CART-02: The basket total equals the subtotal plus delivery.',
  'REQ-PROF-01: The profile form keeps what the user typed.',
  'REQ-UI-01: Pages are usable on a phone-sized screen.',
].join('\n');
