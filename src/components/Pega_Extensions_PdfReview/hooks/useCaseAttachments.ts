import { useCallback, useEffect, useRef, useState } from 'react';
import { downloadPdf, listCaseAttachments, type CaseAttachment } from '../attachments';

type ListState = { status: 'idle' | 'loading' | 'ready' | 'error'; items: CaseAttachment[] };

/* Lists the case attachments. Pass an empty caseId to skip loading. */
export const useCaseAttachments = (caseId: string, context: string) => {
  const [state, setState] = useState<ListState>({ status: 'idle', items: [] });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!caseId) {
      setState({ status: 'idle', items: [] });
      return undefined;
    }
    let active = true;
    // A reload keeps showing the current list until the new one arrives.
    setState((current) => (current.status === 'ready' ? current : { ...current, status: 'loading' }));
    listCaseAttachments(caseId, context)
      .then((items) => {
        if (active) setState({ status: 'ready', items });
      })
      .catch(() => {
        if (active) setState({ status: 'error', items: [] });
      });
    return () => {
      active = false;
    };
  }, [caseId, context, version]);

  const reload = useCallback(() => setVersion((value) => value + 1), []);
  return { ...state, reload };
};

type BytesState = { id: string; bytes: Uint8Array | null; status: 'idle' | 'loading' | 'ready' | 'error' };

/*
 * Downloads the PDF for an attachment ID. Only the most recent file is kept in memory;
 * `remember` lets a just-uploaded file be shown without downloading it again.
 */
export const usePdfBytes = (id: string, context: string) => {
  const cacheRef = useRef<{ id: string; bytes: Uint8Array } | null>(null);
  const [state, setState] = useState<BytesState>({ id: '', bytes: null, status: 'idle' });

  useEffect(() => {
    if (!id) {
      setState({ id: '', bytes: null, status: 'idle' });
      return undefined;
    }
    if (cacheRef.current?.id === id) {
      setState({ id, bytes: cacheRef.current.bytes, status: 'ready' });
      return undefined;
    }
    let active = true;
    setState({ id, bytes: null, status: 'loading' });
    downloadPdf(id, context)
      .then((bytes) => {
        if (!active) return;
        cacheRef.current = { id, bytes };
        setState({ id, bytes, status: 'ready' });
      })
      .catch(() => {
        if (active) setState({ id, bytes: null, status: 'error' });
      });
    return () => {
      active = false;
    };
  }, [id, context]);

  const remember = useCallback((rememberedId: string, bytes: Uint8Array) => {
    cacheRef.current = { id: rememberedId, bytes };
  }, []);

  return { ...state, remember };
};
