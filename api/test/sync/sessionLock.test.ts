import { describe, expect, it } from 'vitest';
import { withCliInput, withSessionLock } from '../../src/sync/sessionLock.js';

const gate = () => { let open!: () => void; const wait = new Promise<void>((resolve) => { open = resolve; }); return { open, wait }; };
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('one thing at a time per session', () => {
  it('the next begins only once the one before has ended, even if it failed; another session\'s doesn\'t wait', async () => {
    const said: string[] = [];
    const first = gate();
    const failing = withCliInput('a', async () => { said.push('a1'); await first.wait; throw new Error('gone'); });
    const next = withCliInput('a', async () => { said.push('a2'); return 2; });
    await withCliInput('b', async () => { said.push('b'); });
    expect(said).toEqual(['a1', 'b']);
    first.open();
    await expect(failing).rejects.toThrow('gone');
    expect(await next).toBe(2);
    expect(said).toEqual(['a1', 'b', 'a2']);
  });

  it('typing into the CLI doesn\'t wait for a poll of the same session', async () => {
    const poll = gate();
    let typed = false;
    const polling = withSessionLock('a', () => poll.wait);
    void withCliInput('a', async () => { typed = true; });
    await settle();
    expect(typed).toBe(true);
    poll.open();
    await polling;
  });
});
