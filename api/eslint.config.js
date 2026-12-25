import path from 'node:path';
import { fileURLToPath } from 'node:url';
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import moduleBoundaries from './eslint/module-boundaries.js';
import noHandAtomicWrite from './eslint/no-hand-atomic-write.js';
import { CHILD_PROCESS_ALLOW } from './eslint/child-process-allow.js';
import { testTimeoutLint } from '../scripts/lib/test-timeout-lint.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.json',
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
      // Express recognizes error-handling middleware purely by arity (must
      // have all 4 params, even when some go unused — e.g. (err, req, res,
      // next) with no next() call). A leading underscore is the
      // conventional "deliberately unused" marker.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  // A test's own limit only raises the shared one, says why when it does; no new waiting by the clock (scripts/lib/test-timeout-lint.mjs).
  ...testTimeoutLint(['test/**/*.ts', 'modules/**/test/**/*.ts'], 'api'),
  {
    // Which module may import which (eslint/module-boundaries.js).
    files: ['src/**/*.ts', 'test/**/*.ts', 'modules/**/*.ts'],
    plugins: { hestia: { rules: { 'module-boundaries': moduleBoundaries } } },
    rules: {
      'hestia/module-boundaries': ['error', { root }],
    },
  },
  {
    // Which operating system this is gets asked in one place: the
    // registry in src/host-platform/ picks an implementation per platform;
    // everything else calls that.
    files: ['src/**/*.ts', 'modules/**/*.ts'],
    ignores: ['src/host-platform/**'],
    rules: {
      'no-restricted-properties': ['error',
        { object: 'process', property: 'platform', message: 'Platform differences belong behind src/host-platform/ (one implementation per platform).' },
        { object: 'os', property: 'platform', message: 'Platform differences belong behind src/host-platform/ (one implementation per platform).' },
      ],
    },
  },
  {
    // Programs are started only from the files in eslint/child-process-allow.js,
    // each with the API's environment minus its login secrets (src/programs/child-env.ts, Q-T1041).
    files: ['src/**/*.ts', 'modules/**/*.ts'],
    ignores: [...Object.keys(CHILD_PROCESS_ALLOW), 'modules/*/test/**'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: ['child_process', 'node:child_process'].map((name) => ({
          name, message: 'Start programs through git/run.ts or programs/run-program.ts runProgram; a new spawning file goes in eslint/child-process-allow.js with its env from childEnv() (src/programs/child-env.ts).',
        })),
      }],
      'no-restricted-syntax': ['error', {
        selector: "ImportExpression[source.value=/^(node:)?child_process$/]",
        message: 'Start programs through git/run.ts or programs/run-program.ts runProgram; a new spawning file goes in eslint/child-process-allow.js (src/programs/child-env.ts).',
      }],
    },
  },
  {
    // What the backend runs now and then goes on the host's one schedule (src/schedule/, ADR 0113):
    // hostScheduler.every in the core, host.schedule.every in a module. Left on timers of their own:
    // the schedule's clock, a stream's frames and heartbeat (one per viewer or connection).
    files: ['src/**/*.ts', 'modules/**/*.ts'],
    ignores: ['src/schedule/**', 'src/streams/pane-stream.ts', 'src/streams/sse.ts', 'modules/*/test/**'],
    rules: {
      'no-restricted-globals': ['error', {
        name: 'setInterval', message: 'Put it on the host\'s schedule: hostScheduler.every (core) or host.schedule.every (a module), ADR 0113.',
      }],
    },
  },
  {
    // A file written whole goes through @maderaojen/json-file-store, not a temp file and a rename written out here.
    files: ['src/**/*.ts', 'modules/**/*.ts'],
    ignores: ['modules/*/test/**'],
    plugins: { atomic: { rules: { 'no-hand-atomic-write': noHandAtomicWrite } } },
    rules: {
      'atomic/no-hand-atomic-write': 'error',
    },
  },
  {
    ignores: ['dist/**'],
  }
);
