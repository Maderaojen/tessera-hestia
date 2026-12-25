import { vi } from 'vitest';

// The backend runs tmux and ps by their full path, found on the host's PATH
// once (src/programs/command-path.ts). Tests that fake child_process expect the
// program as it is named ('tmux', 'ps'), whatever this host has installed,
// so every test file gets the name back unchanged; command-path.test.ts
// tests the real lookup (vi.importActual).
vi.mock('../src/programs/command-path.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/programs/command-path.js')>();
  return { ...actual, commandPath: (name: string) => name };
});
