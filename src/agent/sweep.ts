import path from 'node:path';
import type { ApplicationAdapter } from './adapters/index.ts';
import { BrowserSession } from './executor.ts';
import { TargetPolicy, reviewAction } from './policy.ts';
import type { Redactor } from './redact.ts';
import { arrival, readableStep, signInSteps } from './repro.ts';
import { visibleState } from './validator.ts';
import type { AgentAction, Account, ObservedElement, Requirement, RunConfig, RunReport } from '../shared/schemas.ts';

/**
 * Control sweep: after exploration, every item on the product listing has its
 * add and remove controls actually used, and the item pictures are compared.
 * It runs without a model, so what gets exercised does not depend on what the
 * model chose to try. The rules are generic: a control must change something,
 * and different products should not all share one picture.
 */

export interface SweepProblem {
  kind: 'add-no-effect' | 'remove-no-effect' | 'shared-image';
  items: string[];
  /** Failed again in a second fresh session that followed only the written steps. */
  reproduced: boolean;
  requirementId?: string;
  url: string;
  lines: string[];
  shots: Array<{ step: number; caption: string; before?: Buffer; after?: Buffer }>;
}

interface Deps {
  adapter: ApplicationAdapter;
  policy: TargetPolicy;
  redactor: Redactor;
  artifactsDir: string;
  headless: boolean;
  executablePath?: string;
  isSandbox: boolean;
  signal: AbortSignal;
}

const MAX_ITEMS = 20;
const ADD = /^(Add to cart|Add to basket|Add) \((.+)\)$/i;
const REMOVE = /^Remove \((.+)\)$/i;

export async function sweepControls(report: RunReport, config: RunConfig, account: Account, deps: Deps): Promise<SweepProblem[]> {
  // Prefer the requirement that speaks of removing: it is the one about working the cart.
  const cart = (word: RegExp) => report.requirements.find((r: Requirement) => r.category === 'cart' && word.test(r.text));
  const removal = cart(/\bremove/i);
  const requirementFor = { 'add-no-effect': removal ?? cart(/\badd/i), 'remove-no-effect': removal, 'shared-image': undefined };
  const first = await pass(report, config, account, deps);
  const problems: SweepProblem[] = [];
  for (const found of first) {
    if (found.kind === 'shared-image') {
      problems.push(found);
      continue;
    }
    // Confirm with the shortest path: sign in, then only the first affected item.
    const again = await pass(report, config, account, deps, found.items[0]);
    const same = again.find((p) => p.kind === found.kind);
    problems.push({
      ...found,
      reproduced: !!same,
      requirementId: requirementFor[found.kind]?.id,
      lines: same?.lines ?? found.lines,
      shots: same?.shots ?? found.shots,
    });
  }
  return problems;
}

async function pass(report: RunReport, config: RunConfig, account: Account, deps: Deps, only?: string): Promise<SweepProblem[]> {
  const session = await BrowserSession.launch({
    adapter: deps.adapter,
    policy: deps.policy,
    redactor: deps.redactor,
    credentials: config.credentials,
    artifactsDir: path.join(deps.artifactsDir, 'sweep'),
    headless: deps.headless,
    executablePath: deps.executablePath,
  });
  const lines = [`Open ${config.targetUrl}`];
  const found = new Map<SweepProblem['kind'], SweepProblem>();
  try {
    await session.execute({ type: 'navigate', url: config.targetUrl, rationale: 'Open target' });
    let obs = await session.observe();
    for (const step of signInSteps(report.steps)) {
      let action: AgentAction = step.action;
      if ((action.type === 'click' || action.type === 'fill') && step.target) {
        const t = step.target;
        const el = obs.elements.find((e) => e.role === t.role && e.name === t.name);
        if (!el) return [];
        action = { ...action, ref: el.ref };
      }
      if (!(await session.execute(action)).ok) return [];
      const before = obs.url;
      obs = await session.observe();
      lines.push(readableStep(step, account, config.targetUrl) + arrival(before, obs.url, obs.headings[0]));
    }

    const names = obs.listItems.filter((n) => n && (!only || n === only)).slice(0, MAX_ITEMS);
    const listingUrl = obs.url;

    const click = async (el: ObservedElement) => {
      const action: AgentAction = { type: 'click', ref: el.ref, rationale: 'control sweep' };
      // The same safety rules as for the model apply.
      if (deps.signal.aborted || !reviewAction(action, el, deps.policy, deps.isSandbox).allowed) return undefined;
      const before = await session.capture();
      if (!(await session.execute(action)).ok) return undefined;
      const next = await session.observe();
      return { next, before, after: await session.capture() };
    };
    const fail = (kind: SweepProblem['kind'], item: string, written: string[], shot: SweepProblem['shots'][number]) => {
      const existing = found.get(kind);
      if (existing) existing.items.push(item);
      else found.set(kind, { kind, items: [item], reproduced: false, url: listingUrl, lines: written, shots: [shot] });
    };

    for (const name of names) {
      const add = obs.elements.find((e) => ADD.exec(e.name)?.[2] === name);
      if (!add) continue;
      const addLine = `Click "${ADD.exec(add.name)![1]}" for the item "${name}"`;
      const added = await click(add);
      if (!added) continue;
      const unchanged = visibleState(added.next) === visibleState(obs);
      obs = added.next;
      if (unchanged) {
        const written = [...lines, addLine, 'Verify: the item is added to the cart (the button or the cart count changes)'];
        fail('add-no-effect', name, written, { step: lines.length + 1, caption: addLine, before: added.before, after: added.after });
        continue;
      }
      const remove = obs.elements.find((e) => REMOVE.exec(e.name)?.[1] === name);
      if (!remove) continue;
      const removeLine = `Click "Remove" for the item "${name}"`;
      const removed = await click(remove);
      if (!removed) continue;
      const stuck = visibleState(removed.next) === visibleState(obs);
      obs = removed.next;
      if (stuck) {
        const written = [...lines, addLine, removeLine, 'Verify: the item is removed from the cart (the button or the cart count changes)'];
        fail('remove-no-effect', name, written, { step: lines.length + 2, caption: removeLine, before: removed.before, after: removed.after });
      }
    }

    if (!only) {
      const images = await session.itemImages();
      if (images.length >= 3 && new Set(images.map((i) => i.name)).size === images.length && new Set(images.map((i) => i.src)).size === 1) {
        const image = await session.capture();
        found.set('shared-image', {
          kind: 'shared-image',
          items: images.map((i) => i.name),
          reproduced: false,
          url: listingUrl,
          lines: [...lines, 'Verify: each product shows its own picture'],
          shots: [{ step: lines.length, caption: 'The product listing', after: image }],
        });
      }
    }
  } finally {
    await session.close();
  }
  return [...found.values()];
}
