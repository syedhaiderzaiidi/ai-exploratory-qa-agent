import { api, type InsightsOverview, type ReportFormat, type ReportType } from '../api.ts';
import { when } from '../fmt.ts';

type Item = InsightsOverview['executions'][number];

/** Executions as the dashboard counts them: the runs inside a hybrid execution are shown once, as the hybrid. */
export const topLevel = (list: Item[]): Item[] => list.filter((e) => !e.supersededBy);

export const executionName = (e: Pick<Item, 'label' | 'id' | 'kind' | 'startedAt'>): string => `${e.label ?? `${e.kind === 'hybrid' ? 'Hybrid' : 'Run'} ${e.id.slice(0, 8)}`} · ${when(e.startedAt)}`;

export function ExecutionPicker({ executions, value, onChange, includeSuperseded }: { executions: Item[]; value: string | null; onChange: (key: string) => void; includeSuperseded?: boolean }) {
  const list = includeSuperseded ? executions : topLevel(executions);
  return (
    <label className="field picker">
      <span>Execution</span>
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        {list.map((e) => (
          <option key={e.key} value={e.key}>{executionName(e)}</option>
        ))}
      </select>
    </label>
  );
}

const TYPE_LABEL: Record<ReportType, string> = {
  executive: 'Executive summary',
  execution: 'Full defect report',
  defect: 'Defect report',
  jira: 'Jira import',
};

const FORMATS: Record<ReportType, Array<{ format: ReportFormat; label: string; include?: 'accepted' | 'standing' }>> = {
  executive: [{ format: 'html', label: 'HTML' }, { format: 'pdf', label: 'PDF' }, { format: 'md', label: 'Markdown' }, { format: 'json', label: 'JSON' }],
  execution: [{ format: 'html', label: 'HTML' }, { format: 'pdf', label: 'PDF' }, { format: 'md', label: 'Markdown' }, { format: 'json', label: 'JSON' }],
  defect: [{ format: 'html', label: 'HTML' }, { format: 'pdf', label: 'PDF' }, { format: 'md', label: 'Markdown' }, { format: 'json', label: 'JSON' }],
  jira: [{ format: 'csv', label: 'CSV: all standing', include: 'standing' }, { format: 'csv', label: 'CSV: accepted only', include: 'accepted' }],
};

/** Download links for the reports of one execution, or one defect. Plain links, so they work without scripting. */
export function ExportMenu({ executionKey, defect, kinds, label = 'Export' }: { executionKey: string; defect?: string; kinds: ReportType[]; label?: string }) {
  return (
    <details className="menu">
      <summary className="button ghost small">{label}</summary>
      <div className="menu-body">
        {kinds.map((type) => (
          <div key={type} className="menu-group">
            <span className="menu-title">{TYPE_LABEL[type]}</span>
            <span className="menu-links">
              {FORMATS[type].map((f) => (
                <a key={`${f.format}-${f.include ?? ''}`} href={api.reportUrl(type, { execution: executionKey, defect, format: f.format, include: f.include })} target={f.format === 'html' ? '_blank' : undefined} rel="noreferrer" download={f.format === 'html' ? undefined : ''}>{f.label}</a>
              ))}
            </span>
          </div>
        ))}
      </div>
    </details>
  );
}
