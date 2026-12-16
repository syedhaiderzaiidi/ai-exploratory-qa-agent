import type { LayoutIssue, RawLayout } from './layout.ts';

/**
 * Layer 2 visual analysis (optional). A vision model is shown small, targeted
 * regions (one product card, one dialog) rather than every full screenshot, and
 * only when it is explicitly enabled. Its answers are suspicions or usability
 * concerns: a model's visual opinion never becomes a confirmed defect on its own.
 *
 * Disabled by default. Development and tests use `MockVision`; no paid call is
 * made unless VISION_ENABLED=1 and the live-mode gates in the provider pass.
 */

export interface Region {
  /** Why this region was chosen. */
  purpose: 'item-image-match' | 'layout-anomaly' | 'state-feedback' | 'dialog';
  url: string;
  /** Page coordinates to crop. */
  clip: { x: number; y: number; width: number; height: number };
  /** What the page itself says is in the region (item name, message text). */
  context: string;
}

export interface VisionFinding {
  region: Region;
  kind: 'mismatch' | 'inconsistency' | 'missing-feedback' | 'confusing-state' | 'none';
  description: string;
  /** Subjective findings are never promoted beyond a usability concern. */
  subjective: boolean;
}

export interface VisionAnalyzer {
  readonly enabled: boolean;
  readonly label: string;
  analyze(regions: Array<Region & { png: Buffer }>, signal?: AbortSignal): Promise<{ findings: VisionFinding[]; costUsd: number }>;
}

export class DisabledVision implements VisionAnalyzer {
  readonly enabled = false;
  readonly label = 'Vision analysis disabled';
  async analyze() {
    return { findings: [], costUsd: 0 };
  }
}

/** Returns pre-set findings; used to test orchestration without any API call. */
export class MockVision implements VisionAnalyzer {
  readonly enabled = true;
  readonly label = 'Mock vision (no API)';
  calls = 0;
  private readonly answer: (r: Region) => VisionFinding | null;
  constructor(answer: (r: Region) => VisionFinding | null = () => null) {
    this.answer = answer;
  }
  async analyze(regions: Array<Region & { png: Buffer }>) {
    this.calls += 1;
    return { findings: regions.map((r) => this.answer(r)).filter((f): f is VisionFinding => !!f), costUsd: 0 };
  }
}

/**
 * Pick a few regions worth a model's look: product cards (picture against name),
 * places where the deterministic audit already saw something odd, and open dialogs.
 * Bounded so one page never sends more than `max` crops.
 */
export function selectRegions(layout: RawLayout, issues: LayoutIssue[], max = 4): Region[] {
  const out: Region[] = [];
  const pad = 8;
  const imgs = layout.images.filter((i) => i.item && i.width > 40 && i.height > 40);
  // Pictures shared between items, or any item picture when there are few of them.
  const shared = new Set(issues.filter((i) => i.rule === 'shared-image').flatMap((i) => i.element.split(', ')));
  for (const img of [...imgs.filter((i) => shared.has(i.item)), ...imgs.filter((i) => !shared.has(i.item))]) {
    if (out.length >= max) break;
    // The picture and the space below it, where a card usually names the item.
    out.push({ purpose: 'item-image-match', url: layout.url, clip: { x: Math.max(0, img.x - pad), y: Math.max(0, img.y - pad), width: img.width + pad * 2, height: img.height + 80 }, context: `Item named "${img.item}"` });
  }
  for (const i of issues.filter((x) => x.rule === 'clipped-text' || x.rule === 'overlapping-controls').slice(0, Math.max(0, max - out.length))) {
    out.push({ purpose: 'layout-anomaly', url: layout.url, clip: { x: 0, y: 0, width: layout.viewport.width, height: Math.min(400, layout.viewport.height) }, context: `${i.rule}: ${i.detail}` });
  }
  return out.slice(0, max);
}

/**
 * The live implementation is deliberately not wired in: paid vision calls are a
 * separate, budgeted decision. VISION_ENABLED is read so the report can say it
 * was requested and refused.
 */
export function visionFromEnv(env: NodeJS.ProcessEnv): { analyzer: VisionAnalyzer; note?: string } {
  if (env.VISION_ENABLED === '1') return { analyzer: new DisabledVision(), note: 'VISION_ENABLED=1 was set, but no paid vision provider is wired in this version.' };
  return { analyzer: new DisabledVision() };
}
