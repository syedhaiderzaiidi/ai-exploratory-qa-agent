import type { Finding, RunConfigInput, RunEvent, RunReport } from '../../src/shared/schemas.ts';
import type { EvidenceRef, HybridReport, Limits, Mode, Review } from '../../src/shared/hybrid.ts';
import type { QueueEntry, ReviewedCandidate, ReviewedDefect } from '../../src/agent/hybrid/review.ts';

export type { Finding, RunEvent, RunReport };

export interface ServerConfig {
  authorizedTargets: string[];
  sandboxOrigins: string[];
  defaults: { maxSteps: number; budgetUsd: number; provider: string };
  live: { available: boolean; model: string; reasons: string[]; remainingAggregateUsd: number };
  pricing: { description: string; url: string; recordedOn: string };
  demoRequirements: string;
}

export type RunListItem = Omit<RunReport, 'steps' | 'checks' | 'findings' | 'requirements' | 'plan'> & {
  stepCount: number;
  findingCounts: Record<string, number>;
};

export interface UsageSummary {
  live: { actualUsd: number; committedUsd: number; remainingAggregateUsd: number; aggregateCapUsd: number; requests: number };
  deterministicRuns: number;
  liveRuns: number;
}

export interface HybridListItem {
  id: string;
  mode: Mode;
  status: HybridReport['status'];
  label?: string;
  targetUrl: string;
  account: HybridReport['account'];
  createdAt: string;
  costUsd: number;
  confirmed: number;
  suspected: number;
  running: boolean;
}

export interface HybridData {
  report: HybridReport;
  reviews: Review[];
  queue: QueueEntry[];
  defects: ReviewedDefect[];
  candidates: ReviewedCandidate[];
  running: boolean;
  progress: string[];
}

export interface HybridStart {
  mode: Mode;
  config?: RunConfigInput;
  limits?: Partial<Limits>;
  label?: string;
  appVersion?: string;
  aiRunId?: string;
  deterministicIds?: string[];
  parentId?: string;
  only?: string[];
}

export class ApiError extends Error {
  status: number;
  details: string[];
  constructor(status: number, message: string, details: string[] = []) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const details = [
      ...((body.reasons as string[] | undefined) ?? []),
      ...(((body.issues as Array<{ path: string; message: string }> | undefined) ?? []).map((i) => `${i.path}: ${i.message}`)),
    ];
    throw new ApiError(res.status, String(body.error ?? `Request failed (${res.status})`), details);
  }
  return body as T;
}

export const api = {
  config: () => request<ServerConfig>('/api/config'),
  runs: () => request<RunListItem[]>('/api/runs'),
  run: (id: string) => request<RunReport>(`/api/runs/${id}`),
  usage: () => request<UsageSummary>('/api/usage'),
  start: (config: RunConfigInput) => request<{ id: string }>('/api/runs', { method: 'POST', body: JSON.stringify(config) }),
  cancel: (id: string) => request<{ cancelled: boolean }>(`/api/runs/${id}/cancel`, { method: 'POST', body: '{}' }),
  exportUrl: (id: string, format: 'json' | 'md' | 'html') => `/api/runs/${id}/export?format=${format}`,
  screenshotUrl: (id: string, file: string) => `/api/runs/${id}/screenshots/${file}`,
  hybridList: () => request<HybridListItem[]>('/api/hybrid'),
  hybrid: (id: string) => request<HybridData>(`/api/hybrid/${id}`),
  hybridStart: (body: HybridStart) => request<{ id: string }>('/api/hybrid', { method: 'POST', body: JSON.stringify(body) }),
  hybridCancel: (id: string) => request<{ cancelled: boolean }>(`/api/hybrid/${id}/cancel`, { method: 'POST', body: '{}' }),
  hybridReview: (id: string, review: Omit<Review, 'at'>) => request<HybridData>(`/api/hybrid/${id}/review`, { method: 'POST', body: JSON.stringify(review) }),
  hybridPromote: (id: string, candidateId: string) => request<{ file: string; note: string }>(`/api/hybrid/${id}/candidates/${candidateId}/promote`, { method: 'POST', body: '{}' }),
  hybridExportUrl: (id: string, format: 'json' | 'md' | 'html') => `/api/hybrid/${id}/export?format=${format}`,
  evidenceUrl: (e: EvidenceRef) => `/api/${e.store}/${e.executionId}/screenshots/${e.file}`,
};
