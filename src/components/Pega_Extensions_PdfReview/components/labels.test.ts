import { formatLocation } from './ReviewPanel';
import { MAX_SCALE, MIN_SCALE, zoomStep } from './ViewerToolbar';
import { createTranslate } from '../localization';

test('formats page and line references compactly, and says when the line is unavailable', () => {
  const t = createTranslate(null);
  expect(formatLocation(t, undefined, 4)).toBe('p. 4 · line number unavailable');
  expect(formatLocation(t, { page: 4 }, 4)).toBe('p. 4 · line number unavailable');
  expect(formatLocation(t, { page: 4, startLine: 9 }, 4)).toBe('p. 4 · line 9');
  expect(formatLocation(t, { page: 4, startLine: 9, endLine: 9 }, 4)).toBe('p. 4 · line 9');
  expect(formatLocation(t, { page: 4, startLine: 9, endLine: 12 }, 4)).toBe('p. 4 · lines 9–12');
});

test('uses the localized text from Pega and fills in the values', () => {
  const pConnect = { getLocalizedValue: (text: string) => (text === 'p. {0} · line {1}' ? 'S. {0}, Z. {1}' : text) };
  expect(formatLocation(createTranslate(pConnect as unknown as typeof PConnect), { page: 2, startLine: 5 }, 2)).toBe(
    'S. 2, Z. 5',
  );
});

test('zooms in fixed steps within the limits', () => {
  expect(zoomStep(1, 1)).toBe(1.1);
  expect(zoomStep(1, -1)).toBe(0.9);
  expect(zoomStep(1.33, 1)).toBe(1.5);
  expect(zoomStep(MAX_SCALE, 1)).toBe(MAX_SCALE);
  expect(zoomStep(MIN_SCALE, -1)).toBe(MIN_SCALE);
});
