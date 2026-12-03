import { describe, it, expect } from 'vitest';
import { isInvalidInputError } from '../src/utils/pg-error.js';

describe('isInvalidInputError', () => {
  it('detects the code on the error or its cause', () => {
    expect(isInvalidInputError({ code: '22P02' })).toBe(true);
    expect(isInvalidInputError(Object.assign(new Error('Failed query'), { cause: { code: '22P02' } }))).toBe(true);
  });
  it('ignores other errors', () => {
    expect(isInvalidInputError(new Error('boom'))).toBe(false);
    expect(isInvalidInputError({ code: '23505' })).toBe(false);
    expect(isInvalidInputError(null)).toBe(false);
  });
});
