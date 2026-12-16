import type { Criterion, Feature, PageKind } from '../../shared/hybrid.ts';
import type { Requirement } from '../../shared/schemas.ts';

/**
 * Splits requirements into acceptance criteria, from their wording only. Both
 * sources are compared against these, so neither one defines what "tested" means.
 */

/** Criterion for checks that no requirement asks for (picture consistency). */
export const GENERIC_REQUIREMENT = 'GENERIC';

interface Extra {
  variants?: string[];
  cases?: string[];
  everyItem?: boolean;
  multiPath?: boolean;
}

export function deriveCriteria(requirements: Requirement[]): Criterion[] {
  const out: Criterion[] = [];
  for (const r of requirements) {
    const t = r.text.toLowerCase();
    const found: Criterion[] = [];
    const add = (feature: Feature, text: string, extra: Extra = {}) =>
      found.push({ id: `${r.id}#${feature}`, requirementId: r.id, feature, text, variants: [], cases: [], everyItem: false, multiPath: false, ...extra });

    // Creating an account or subscribing is not signing in, even though both mention passwords or emails.
    const signUp = /creat\w*\s+(an?\s+)?account|sign(ing)?[ -]?up|regist|newsletter|subscri/.test(t) && !/log ?in|sign ?in/.test(t);
    if (!signUp && (r.category === 'auth' || /log ?out|logging out|sign ?out/.test(t))) {
      if (/log(ging|ged)? ?out|sign(ing|ed)? ?out/.test(t)) add('auth.logout-protection', 'Protected pages need a new sign-in after signing out');
      else if (/invalid|wrong|incorrect|reject/.test(t))
        add('auth.rejects-invalid', 'Bad credentials are refused with a message', { cases: ['wrong password', ...(/missing|empty|blank/.test(t) ? ['missing username', 'missing password'] : [])] });
      else add('auth.valid-login', 'Valid credentials sign the user in');
    }
    if (/lists? (every|all)/.test(t)) add('listing.completeness', 'Every listed item shows its name, price and add control', { everyItem: true });
    if (/\bsort/.test(t)) {
      const variants = [
        /a to z|a-z|ascending name/.test(t) && 'name_asc',
        /z to a|z-a/.test(t) && 'name_desc',
        /low to high|cheapest first/.test(t) && 'price_asc',
        /high to low/.test(t) && 'price_desc',
      ].filter(Boolean) as string[];
      add('listing.sort', 'Sorting orders the list', { variants });
    }
    if (/(opening|open|details?)\b.*\b(name|price)/.test(t)) add('detail.consistency', 'Item details match the list', { everyItem: true });
    const commerce = /cart|basket/.test(t);
    if (commerce && !/lists? (every|all)/.test(t)) {
      if (/\badd/.test(t)) add('cart.add', 'Adding puts the chosen item in the cart', { everyItem: true, multiPath: true });
      if (/\bremov/.test(t)) add('cart.remove', 'Removing takes the item out of the cart', { everyItem: true, multiPath: true });
      if (/keeps?\b|persist|remembers?/.test(t)) add('cart.persistence', 'The cart keeps its contents across pages and reloads');
    }
    if (/line subtotal/.test(t) && !/sum of/.test(t)) add('cart.line-subtotal', 'Line subtotal is unit price × quantity');
    if (/cart total.*sum|sum of all line/.test(t)) add('cart.total', 'Cart total is the sum of the lines');
    if (/quantit/.test(t) && /\d+\s*(to|-|–)\s*\d+/.test(t))
      add('cart.quantity-bounds', 'Quantities outside the range are refused', { cases: ['below minimum', 'above maximum', 'not a whole number', 'minimum', 'maximum'] });
    // "requires a valid email" is a format rule, not a list of fields.
    const listed = /checkout requires?\s+(.+?)(?:[.;]|$)/.exec(t)?.[1];
    const required = listed && !/valid|format/.test(listed) ? listed : undefined;
    if (required) {
      const cases = required.split(/,|\band\b/).map((s) => s.replace(/^\s*(a|an|the)\s+/, '').trim()).filter(Boolean);
      add('checkout.required-fields', 'Each missing required field is refused', { cases });
      add('checkout.accepts-valid', 'Complete, valid details are accepted');
    }
    if (!signUp && r.category === 'checkout' && /email/.test(t) && /valid|format/.test(t) && !required) add('checkout.email-format', 'A malformed email address is refused');
    if (/item total|order summary/.test(t)) add('checkout.totals', 'Order summary totals add up');
    if (/confirmation/.test(t)) add('order.confirmation', 'Finishing the order shows a confirmation');
    if (/order total equals/.test(t)) add('order.total', 'Order total equals the cart total');
    if (/search/.test(t)) {
      if (/no matching|no results|no products|not found/.test(t)) add('search.empty', 'A search without matches says so');
      else add('search.match', 'Search shows exactly the matching items');
    }
    if (/console|network request/.test(t)) add('health.console', 'No console errors or failed requests');
    if (/mobile|viewport|horizontal scroll|responsive/.test(t)) add('layout.responsive', 'No horizontal scrolling on a small screen', { multiPath: true });

    if (found.length === 0) add('other', r.text);
    out.push(...found);
  }
  return out;
}

export function imageCriterion(): Criterion {
  return { id: `${GENERIC_REQUIREMENT}#listing.images`, requirementId: GENERIC_REQUIREMENT, feature: 'listing.images', text: 'Different items show their own pictures', variants: [], cases: [], everyItem: true, multiPath: false };
}

/** Coarse page type from the address, shared by both sources so paths can be matched. */
export function pageKind(url: string): PageKind {
  let p: string;
  try {
    const u = new URL(url);
    // Hash-routed applications keep the page in the fragment.
    p = (u.hash.startsWith('#/') ? u.hash.slice(1) : u.pathname).toLowerCase();
  } catch {
    return 'other';
  }
  if (/complete|confirm|\/order\//.test(p)) return 'confirmation';
  if (/checkout/.test(p)) return 'checkout';
  if (/cart|basket/.test(p)) return 'cart';
  if (/(item|product|detail)s?([-_.]|\/.+)/.test(p)) return 'detail';
  if (/inventory|catalog|products|shop/.test(p)) return 'listing';
  if (p === '/' || /log-?in|sign-?in/.test(p)) return 'login';
  return 'other';
}

/** The item a control belongs to, from "Add to cart (Blue Mug)" or "Remove Blue Mug". */
export function controlItem(name: string): { action: 'add' | 'remove' | 'view'; item: string } | undefined {
  const tagged = /^(add to cart|add to basket|add to bag|add|remove|view details|view)\s*\((.+)\)$/i.exec(name);
  const labelled = tagged ?? /^(add|remove)\s+(.+?)(?:\s+to\s+(?:cart|basket|bag))?$/i.exec(name) ?? /^(view details) for (.+)$/i.exec(name);
  if (!labelled) return undefined;
  const verb = labelled[1]!.toLowerCase();
  const item = labelled[2]!.trim();
  if (/^(to (cart|basket|bag)|item)$/i.test(item)) return undefined;
  return { action: verb.startsWith('add') ? 'add' : verb.startsWith('remove') ? 'remove' : 'view', item };
}
