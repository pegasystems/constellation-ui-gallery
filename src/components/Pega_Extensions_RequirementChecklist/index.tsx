import { useEffect, useMemo, useState } from 'react';
import { Text, withConfiguration } from '@pega/cosmos-react-core';
import { getMappedKey } from '../shared/utils';
import {
  ChecklistBox,
  ChecklistDescription,
  ChecklistHeader,
  ChecklistItem,
  ChecklistItems,
  ChecklistLabel,
  ChecklistProgress,
  ChecklistProgressTrack,
  ChecklistProgressValue,
  ChecklistShell,
  ChecklistTick,
  ChecklistTitle,
} from './styles';
import '../shared/create-nonce';

export type RequirementChecklistProps = {
  title?: string;
  description?: string;
  items: string;
  completedItemsProperty?: string;
  persistCompletion?: boolean;
  disabled?: boolean;
  getPConnect: () => typeof PConnect;
};

const getPropertyReference = (value: string) => {
  const trimmed = value.trim();
  if (trimmed.startsWith('@P ')) return trimmed.slice(3).trim();
  return trimmed.startsWith('.') ? trimmed : '';
};

const parseItems = (items: string) =>
  items
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((label, index) => ({ id: `${index}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, label }));

const parseCompletedItems = (value: unknown) => {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
};

export const PegaExtensionsRequirementChecklist = (props: RequirementChecklistProps) => {
  const {
    title = 'Requirements checklist',
    description = 'Complete each item before moving the case forward.',
    items = '',
    completedItemsProperty = '',
    persistCompletion = true,
    disabled = false,
    getPConnect,
  } = props;
  const checklistItems = useMemo(() => parseItems(items), [items]);
  const [completedIds, setCompletedIds] = useState<string[]>([]);

  useEffect(() => {
    if (!completedItemsProperty) return;
    const pConnect = getPConnect();
    const propertyReference = getPropertyReference(completedItemsProperty);
    const propertyKey = propertyReference || getMappedKey(completedItemsProperty.trim());
    setCompletedIds(parseCompletedItems(pConnect.getValue(propertyKey)));
  }, [completedItemsProperty, getPConnect]);

  const completedSet = useMemo(() => new Set(completedIds), [completedIds]);
  const completedCount = checklistItems.filter((item) => completedSet.has(item.id)).length;
  const progress = checklistItems.length ? Math.round((completedCount / checklistItems.length) * 100) : 0;

  const updateCompletion = (nextIds: string[]) => {
    setCompletedIds(nextIds);
    if (!persistCompletion || !completedItemsProperty) return;
    const pConnect = getPConnect();
    const propertyReference = getPropertyReference(completedItemsProperty);
    const propertyKey = propertyReference || getMappedKey(completedItemsProperty.trim());
    pConnect.getActionsApi().updateFieldValue(propertyKey, nextIds.join(','));
  };

  return (
    <ChecklistShell aria-label={title}>
      <ChecklistHeader>
        <div>
          <ChecklistTitle>{title}</ChecklistTitle>
          {description && <ChecklistDescription>{description}</ChecklistDescription>}
        </div>
        <ChecklistProgress aria-label={`${completedCount} of ${checklistItems.length} complete`}>
          {completedCount}/{checklistItems.length}
          <ChecklistProgressTrack>
            <ChecklistProgressValue progress={progress} />
          </ChecklistProgressTrack>
        </ChecklistProgress>
      </ChecklistHeader>
      <ChecklistItems>
        {checklistItems.map((item) => {
          const checked = completedSet.has(item.id);
          return (
            <ChecklistItem
              key={item.id}
              type='button'
              role='checkbox'
              aria-checked={checked}
              checked={checked}
              disabled={disabled}
              onClick={() => {
                const nextIds = checked ? completedIds.filter((id) => id !== item.id) : [...completedIds, item.id];
                updateCompletion(nextIds);
              }}
            >
              <ChecklistBox checked={checked} aria-hidden='true'>
                <ChecklistTick checked={checked} />
              </ChecklistBox>
              <ChecklistLabel checked={checked}>{item.label}</ChecklistLabel>
            </ChecklistItem>
          );
        })}
        {!checklistItems.length && (
          <Text variant='secondary'>Add one requirement per line to configure this checklist.</Text>
        )}
      </ChecklistItems>
    </ChecklistShell>
  );
};

export default withConfiguration(PegaExtensionsRequirementChecklist);
