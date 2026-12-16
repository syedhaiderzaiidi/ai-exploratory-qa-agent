import { useEffect, useRef, useState } from 'react';
import { api, type RunEvent, type RunReport } from './api.ts';

/** Load a run, then follow it live over Server-Sent Events while it is running. */
export function useRun(runId: string | null) {
  const [report, setReport] = useState<RunReport | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const pending = useRef<number | null>(null);

  useEffect(() => {
    setEvents([]);
    if (!runId) {
      setReport(null);
      return;
    }
    let closed = false;
    const load = () => api.run(runId).then((r) => !closed && setReport(r), () => {});
    void load();
    const es = new EventSource(`/api/runs/${runId}/events`);
    es.onmessage = (m) => {
      const evt = JSON.parse(m.data) as RunEvent;
      setEvents((prev) => [...prev.slice(-499), evt]);
      if (pending.current === null) {
        pending.current = window.setTimeout(() => {
          pending.current = null;
          void load();
        }, 400);
      }
    };
    es.onerror = () => {
      es.close();
      void load();
    };
    return () => {
      closed = true;
      es.close();
      if (pending.current !== null) window.clearTimeout(pending.current);
      pending.current = null;
    };
  }, [runId]);

  return { report, events };
}
