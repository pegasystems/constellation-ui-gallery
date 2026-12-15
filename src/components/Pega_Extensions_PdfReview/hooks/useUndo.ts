import { useCallback, useState } from 'react';
import type { ReviewOperation } from '../review-model';

/*
 * Undo for the current operator's own highlights in this session. Each entry creates the
 * inverse operations when it is undone (with a new timestamp), so the undo is saved and
 * merged like any other change. Posted comments are permanent and cannot be undone.
 */
export type UndoEntry = {
  label: string;
  highlightIds: string[];
  inverse: (highlightId: string) => ReviewOperation;
};

const LIMIT = 20;

export const useUndo = (dispatch: (operation: ReviewOperation) => boolean) => {
  const [entries, setEntries] = useState<UndoEntry[]>([]);

  const record = useCallback((entry: UndoEntry) => {
    setEntries((current) => [...current.slice(-(LIMIT - 1)), entry]);
  }, []);

  /* A highlight that has a comment can no longer be removed, so its creation cannot be undone. */
  const forget = useCallback((highlightId: string) => {
    setEntries((current) =>
      current
        .map((entry) => ({ ...entry, highlightIds: entry.highlightIds.filter((id) => id !== highlightId) }))
        .filter((entry) => entry.highlightIds.length > 0),
    );
  }, []);

  const undo = useCallback(() => {
    const entry = entries[entries.length - 1];
    if (!entry) return null;
    if (!entry.highlightIds.map((id) => dispatch(entry.inverse(id))).some(Boolean)) return null;
    setEntries(entries.slice(0, -1));
    return entry.label;
  }, [dispatch, entries]);

  const reset = useCallback(() => setEntries([]), []);

  return { record, forget, undo, reset, lastLabel: entries[entries.length - 1]?.label ?? '' };
};
