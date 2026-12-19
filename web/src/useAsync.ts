import { useCallback, useEffect, useRef, useState } from 'react';

export interface Async<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/** Loads on mount and whenever `key` changes. A newer request always wins over an older one. */
export function useAsync<T>(load: () => Promise<T>, key: string | null): Async<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: key !== null });
  const seq = useRef(0);
  const loader = useRef(load);
  loader.current = load;

  const run = useCallback(() => {
    if (key === null) {
      setState({ data: null, error: null, loading: false });
      return;
    }
    const mine = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    loader.current().then(
      (data) => {
        if (mine === seq.current) setState({ data, error: null, loading: false });
      },
      (e: unknown) => {
        if (mine === seq.current) setState({ data: null, error: e instanceof Error ? e.message : String(e), loading: false });
      },
    );
  }, [key]);

  useEffect(() => {
    run();
    return () => {
      seq.current++;
    };
  }, [run]);

  return { ...state, reload: run };
}
