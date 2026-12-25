import { describe, expect, it } from 'vitest';
import { normalizeGitRemote } from '../../src/contract/gitRemote.js';
import { hostId, sameHost, shortHostName } from '../../src/contract/hosts.js';

describe('host names', () => {
  it('keeps the first part as written, and compares by it in lower case', () => {
    expect(shortHostName('quasar.local')).toBe('quasar');
    expect(shortHostName('jen-MINIPC-PN53')).toBe('jen-MINIPC-PN53');
    expect(hostId(' Pulsar.tail.ts.net ')).toBe('pulsar');
    expect(sameHost('quasar.local', 'QUASAR')).toBe(true);
    expect(sameHost('quasar', 'pulsar')).toBe(false);
  });
});

describe('normalizeGitRemote', () => {
  it('reads the same repository from every way of writing its address', () => {
    for (const remote of [
      'git@github-work:Org/app.git',
      'github.com:Org/app.git',
      'ssh://github.com/Org/app',
      'https://GitHub.com/Org/app.git/',
      '  github.com:Org/app/  ',
      'github.com/Org/app',
    ]) expect(normalizeGitRemote(remote)).toBe('github.com/Org/app');
  });

  it('leaves out a user name and password', () => {
    expect(normalizeGitRemote(['https://user:secret', 'github.com/Org/app.git'].join('@'))).toBe('github.com/Org/app');
  });

  it('keeps other hosts and their ports out of the path', () => {
    expect(normalizeGitRemote('ssh://gitlab.example.com:2222/team/sub/app.git')).toBe('gitlab.example.com/team/sub/app');
  });

  it('is null for what is not a remote repository', () => {
    expect(normalizeGitRemote('')).toBeNull();
    expect(normalizeGitRemote('/home/me/repo')).toBeNull();
    expect(normalizeGitRemote('file:///home/me/repo')).toBeNull();
    expect(normalizeGitRemote('https://github.com/')).toBeNull();
  });
});
