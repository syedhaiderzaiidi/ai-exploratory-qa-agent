import { DISCOVERY_LABEL, LIFECYCLE_STATES, VERIFICATION_LABEL, type Discovery, type LifecycleState, type VerificationStatus } from './lifecycle.ts';
import type { DefectRecord } from './records.ts';
import { RISK_SEVERITIES, type RiskSeverity } from './severity.ts';

/** Defect Management filters. Pure, so the dashboard and the tests share one implementation. */

export interface DefectFilter {
  text?: string;
  severities?: Array<RiskSeverity | 'unrated'>;
  states?: LifecycleState[];
  verifications?: VerificationStatus[];
  discoveries?: Discovery[];
  kinds?: Array<DefectRecord['kind']>;
  executionId?: string;
  requirementId?: string;
}

const hay = (r: DefectRecord) => [r.id, r.title, r.requirementId, r.expected, r.actual, r.execution.label, r.execution.id, r.discoveryDetail].join(' ').toLowerCase();

export function filterDefects(list: DefectRecord[], f: DefectFilter): DefectRecord[] {
  const words = (f.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((r) => {
    if (f.severities?.length && !f.severities.includes(r.severity ?? 'unrated')) return false;
    if (f.states?.length && !f.states.includes(r.state)) return false;
    if (f.verifications?.length && !f.verifications.includes(r.verification)) return false;
    if (f.discoveries?.length && !f.discoveries.includes(r.discovery)) return false;
    if (f.kinds?.length && !f.kinds.includes(r.kind)) return false;
    if (f.executionId && r.execution.id !== f.executionId) return false;
    if (f.requirementId && r.requirementId !== f.requirementId) return false;
    if (words.length) {
      const h = hay(r);
      if (!words.every((w) => h.includes(w))) return false;
    }
    return true;
  });
}

const SEVERITY_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, unrated: 4 };

/** Most severe first, then the ones still needing a person, then newest. */
export function sortDefects(list: DefectRecord[]): DefectRecord[] {
  const open = (r: DefectRecord) => (r.state === 'awaiting-review' ? 0 : r.state === 'rejected' || r.state === 'duplicate' ? 2 : 1);
  return [...list].sort((a, b) => SEVERITY_ORDER[a.severity ?? 'unrated']! - SEVERITY_ORDER[b.severity ?? 'unrated']! || open(a) - open(b) || (b.foundAt ?? '').localeCompare(a.foundAt ?? '') || a.id.localeCompare(b.id));
}

export interface DefectGroup {
  group: string;
  /** The record shown for the group: most severe, then most reliable. */
  lead: DefectRecord;
  members: DefectRecord[];
  /** Reports behind the group: members plus repeats merged into them. */
  reports: number;
}

export function groupDefects(list: DefectRecord[]): DefectGroup[] {
  const map = new Map<string, DefectRecord[]>();
  for (const r of list) map.set(r.duplicateGroup, [...(map.get(r.duplicateGroup) ?? []), r]);
  return [...map.entries()].map(([group, members]) => {
    const sorted = sortDefects(members);
    return { group, lead: sorted[0]!, members: sorted, reports: members.reduce((s, m) => s + Math.max(1, m.occurrences), 0) };
  });
}

/** Counts for the filter chips, computed on the list before the chip's own filter is applied. */
const VERIFICATION_KEYS = Object.keys(VERIFICATION_LABEL) as VerificationStatus[];
const DISCOVERY_KEYS = Object.keys(DISCOVERY_LABEL) as Discovery[];

export function facetCounts(list: DefectRecord[]) {
  const count = <T extends string>(keys: readonly T[], pick: (r: DefectRecord) => T) => Object.fromEntries(keys.map((k) => [k, list.filter((r) => pick(r) === k).length])) as Record<T, number>;
  return {
    severity: count([...RISK_SEVERITIES, 'unrated'] as const, (r) => r.severity ?? 'unrated'),
    state: count(LIFECYCLE_STATES, (r) => r.state),
    verification: count(VERIFICATION_KEYS, (r) => r.verification),
    discovery: count(DISCOVERY_KEYS, (r) => r.discovery),
  };
}
