import { formatProgressNumber, getPercentage, toFiniteNumber } from './utils';

describe('getPercentage', () => {
  test('rounds to a whole percentage', () => {
    expect(getPercentage(0, 0, 100)).toBe(0);
    expect(getPercentage(42, 0, 100)).toBe(42);
    expect(getPercentage(42, 20, 100)).toBe(28);
  });

  test('only a value at the maximum reads 100', () => {
    expect(getPercentage(1200, 0, 1200)).toBe(100);
    expect(getPercentage(1199, 0, 1200)).toBe(99);
    expect(getPercentage(995, 0, 1000)).toBe(99);
    expect(getPercentage(99.6, 0, 100)).toBe(99);
  });

  test('an empty or inverted range reads 0', () => {
    expect(getPercentage(5, 10, 10)).toBe(0);
    expect(getPercentage(5, 10, 0)).toBe(0);
  });
});

describe('toFiniteNumber', () => {
  test('reads numbers and numeric text', () => {
    expect(toFiniteNumber(30)).toBe(30);
    expect(toFiniteNumber('30')).toBe(30);
    expect(toFiniteNumber('0')).toBe(0);
    expect(toFiniteNumber(-2.5)).toBe(-2.5);
  });

  test('treats missing, null, empty, and non-numeric values as no value', () => {
    expect(toFiniteNumber(undefined)).toBeUndefined();
    expect(toFiniteNumber(null)).toBeUndefined();
    expect(toFiniteNumber('')).toBeUndefined();
    expect(toFiniteNumber('   ')).toBeUndefined();
    expect(toFiniteNumber('abc')).toBeUndefined();
    expect(toFiniteNumber(Number.NaN)).toBeUndefined();
    expect(toFiniteNumber(Infinity)).toBeUndefined();
  });
});

describe('formatProgressNumber', () => {
  test('hides floating-point noise and keeps up to two decimals', () => {
    expect(formatProgressNumber(0.1 + 0.2)).toBe('0.3');
    expect(formatProgressNumber(3.14159)).toBe('3.14');
    expect(formatProgressNumber(12.5)).toBe('12.5');
    expect(formatProgressNumber(1200)).toBe('1200');
  });
});
