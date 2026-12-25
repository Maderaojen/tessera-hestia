import { afterEach, describe, expect, it, vi } from 'vitest';
import { adoptHostApp, hostApp, launcherWatch } from '../src/host-platform/host-app.js';

describe('the app the backend runs under (host-platform host-app.ts)', () => {
  afterEach(() => { adoptHostApp({}); });

  it('takes the launcher’s app out of the environment, so nothing started later inherits it', () => {
    const env: NodeJS.ProcessEnv = { HESTIA_HOST_APP: '/Users/u/Library/Application Support/Hestia/hestia-api/Hestia.app', PATH: '/bin' };
    expect(adoptHostApp(env)).toBe('/Users/u/Library/Application Support/Hestia/hestia-api/Hestia.app');
    expect(env).toEqual({ PATH: '/bin' });
    expect(hostApp()).toBe('/Users/u/Library/Application Support/Hestia/hestia-api/Hestia.app');
  });

  it('has none when node runs on its own', () => {
    expect(adoptHostApp({ PATH: '/bin' })).toBeNull();
    expect(adoptHostApp({ HESTIA_HOST_APP: ' ' })).toBeNull();
    expect(hostApp()).toBeNull();
  });

  it('stops the backend once its launcher is gone (handed to launchd), and only once', () => {
    let parent = 4242;
    const onGone = vi.fn();
    const pass = launcherWatch({ launcher: 4242, parent: () => parent, onGone });
    expect(pass.everyMs).toBeGreaterThan(0);
    void pass.run();
    expect(onGone).not.toHaveBeenCalled();
    parent = 1;
    void pass.run();
    void pass.run();
    expect(onGone).toHaveBeenCalledTimes(1);
  });
});
