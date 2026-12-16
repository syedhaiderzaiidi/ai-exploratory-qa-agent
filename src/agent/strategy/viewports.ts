/**
 * Viewport coverage planning. Mobile testing is a reserved share of the run's
 * steps, not a single resize at the end, and coverage is reported per viewport.
 */

export type ViewportName = 'desktop' | 'tablet' | 'mobile';

export interface ViewportProfile {
  name: ViewportName;
  width: number;
  height: number;
}

export const VIEWPORTS: Record<ViewportName, ViewportProfile> = {
  desktop: { name: 'desktop', width: 1280, height: 800 },
  tablet: { name: 'tablet', width: 768, height: 1024 },
  mobile: { name: 'mobile', width: 375, height: 812 },
};

export function viewportClass(width: number): ViewportName {
  return width < 600 ? 'mobile' : width < 1024 ? 'tablet' : 'desktop';
}

export interface ViewportSlice {
  viewport: ViewportProfile;
  /** First step index (inclusive) of this slice. */
  fromStep: number;
  /** Last step index (exclusive). */
  toStep: number;
}

/**
 * Split a step budget between viewports. Desktop goes first; the narrower
 * viewports get a fixed share each (default 25 % mobile, 10 % tablet) with a
 * minimum of a few steps so a critical path can actually be repeated.
 */
export function planViewports(maxSteps: number, names: ViewportName[] = ['desktop', 'mobile'], shares: Partial<Record<ViewportName, number>> = {}): ViewportSlice[] {
  const share = { tablet: 0.1, mobile: 0.25, ...shares };
  const others = names.filter((n) => n !== 'desktop');
  const reserved = others.map((n) => (maxSteps < 8 ? 0 : Math.max(3, Math.round(maxSteps * (share[n as 'tablet' | 'mobile'] ?? 0.2)))));
  const desktopSteps = Math.max(1, maxSteps - reserved.reduce((a, b) => a + b, 0));
  const out: ViewportSlice[] = [];
  let at = 0;
  if (names.includes('desktop')) {
    out.push({ viewport: VIEWPORTS.desktop, fromStep: 0, toStep: desktopSteps });
    at = desktopSteps;
  }
  others.forEach((n, i) => {
    if (!reserved[i]) return;
    out.push({ viewport: VIEWPORTS[n], fromStep: at, toStep: Math.min(maxSteps, at + reserved[i]!) });
    at += reserved[i]!;
  });
  return out;
}

export function sliceAt(plan: ViewportSlice[], step: number): ViewportSlice | undefined {
  return plan.find((s) => step >= s.fromStep && step < s.toStep);
}
