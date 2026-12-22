import { describe, expect, test } from '@jest/globals';
import { ALPHABET, CODE_LENGTH, generateCode } from '../src/lib/idGenerator.js';

describe('generateCode', () => {
  test('returns a 7-character code by default', () => {
    expect(CODE_LENGTH).toBe(7);
    expect(generateCode()).toHaveLength(7);
  });

  test('respects a custom length', () => {
    expect(generateCode(6)).toHaveLength(6);
  });

  test('uses only base62 characters', () => {
    expect(ALPHABET).toHaveLength(62);
    for (let i = 0; i < 200; i++) {
      expect(generateCode()).toMatch(/^[0-9A-Za-z]{7}$/);
    }
  });

  test('produces different codes on each call', () => {
    const codes = new Set(Array.from({ length: 1000 }, () => generateCode()));
    expect(codes.size).toBe(1000);
  });
});
