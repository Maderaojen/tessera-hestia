import { describe, expect, it } from 'vitest';
import { sessionName } from '../../src/contract/sessionName.js';

describe('sessionName', () => {
  const session = { alias: null, autoTitle: null, cwd: '/work/site/', sessionNumber: 2 };
  it('is the user\'s name, else the one made from its turns, else its project or folder and number', () => {
    expect(sessionName({ ...session, alias: 'Mine', autoTitle: 'Made' }, 'App')).toBe('Mine');
    expect(sessionName({ ...session, autoTitle: 'Made' }, 'App')).toBe('Made');
    expect(sessionName(session, 'App')).toBe('App #2');
    expect(sessionName({ ...session, sessionNumber: null }, '')).toBe('site #1');
  });
});
