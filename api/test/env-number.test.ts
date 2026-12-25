import { afterEach, describe, expect, it, vi } from 'vitest';
import { envNumber } from '../src/env/number.js';

const attempts = (set?: string) => envNumber('AUTH_MAX_LOGIN_ATTEMPTS', { min: 1 }, set === undefined ? {} : { AUTH_MAX_LOGIN_ATTEMPTS: set });
afterEach(() => { vi.restoreAllMocks(); });

describe('a number set in .env', () => {
  it('is used when it is one', () => { expect(attempts('8')).toBe(8); });
  it('blank or absent is the default, without a word', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect([attempts(), attempts(''), attempts('  ')]).toEqual([5, 5, 5]);
    expect(said).not.toHaveBeenCalled();
  });
  it('a mistyped one never turns the limit off: the default, and it is said', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(['five', '0', '-1', '2.5', '5 times'].map(attempts)).toEqual([5, 5, 5, 5, 5]);
    expect(said).toHaveBeenCalledTimes(5);
  });
});
