import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { API_CAPABILITIES, CONTRACT_VERSION, RUNTIME_LABELS } from '../../src/contract/index.js';
import { metaRouter } from '../../src/routes/meta.js';
import { multiplexerMeta, useMultiplexer } from '../../src/multiplexer/index.js';
import { createMemoryMultiplexer } from '../../src/multiplexer/memory/index.js';
import { runtimeDrivers } from '../../src/runtimes/index.js';

const app = express().use('/meta', metaRouter());

describe('GET /meta', () => {
  it('names the API and contract versions', async () => {
    const response = await request(app).get('/meta');
    expect(response.status).toBe(200);
    expect(response.body.contractVersion).toBe(CONTRACT_VERSION);
    expect(response.body.apiVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(Array.isArray(response.body.capabilities)).toBe(true);
    expect(response.body.capabilities).toContain('native_push');
    // The app's reminders and the background fetch's notice keys (routes/push.ts).
    expect(response.body.capabilities).toEqual(expect.arrayContaining(['push_reminders', 'push_notice_keys']));
    expect(response.body.capabilities).toContain('repo_view');
    expect(response.body.capabilities).toContain('session_trash');
    // A built-in module's own: the recap module adds it while it is loaded.
    expect(response.body.capabilities).not.toContain('recap');
    expect(response.body.capabilities).toContain('usage_analytics');
    expect(response.body.capabilities).toContain('delegation_origin');
    expect(response.body.capabilities).toContain('session_timeline');
  });

  // The contract's list and the one sent are two lists: one added to the
  // contract only is a feature no client ever turns on.
  it('sends every capability the contract names', async () => {
    const { body } = await request(app).get('/meta');
    expect([...body.capabilities].sort()).toEqual([...API_CAPABILITIES].sort());
  });

  it('names no modules when none is loaded', async () => {
    const { body } = await request(app).get('/meta');
    expect(body.modules).toEqual([]);
  });

  // A module's capabilities join Hestia's own, once each.
  it('adds the loaded modules\' ids and capabilities', async () => {
    const withModules = express().use('/meta', metaRouter([
      { id: 'example', capabilities: ['example_feature', 'recap'] },
      { id: 'other', capabilities: [] },
    ]));
    const { body } = await request(withModules).get('/meta');
    expect(body.modules).toEqual(['example', 'other']);
    expect(body.capabilities).toEqual(expect.arrayContaining(['example_feature', 'recap']));
    expect(body.capabilities.filter((capability: string) => capability === 'recap')).toHaveLength(1);
  });

  it('lists every driven runtime with its label and what its driver declares', async () => {
    const { body } = await request(app).get('/meta');
    expect(body.runtimes.map((runtime: { id: string }) => runtime.id)).toEqual(runtimeDrivers().map((driver) => driver.runtimeId));
    expect(body.runtimes).toContainEqual({
      id: 'claude-code', provider: 'claude', label: RUNTIME_LABELS['claude-code'],
      capabilities: ['resume', 'clear', 'interrupt', 'startup_prompt', 'quota', 'account_homes', 'janus', 'subagents', 'model_switch', 'limit_hit', 'launch_name', 'relocate_conversations'],
      permissionModes: ['cli_default', 'auto', 'yolo'],
    });
    // Agy has no "decide for me" mode.
    expect(body.runtimes.find((runtime: { id: string }) => runtime.id === 'agy').permissionModes).toEqual(['cli_default', 'yolo']);
    // Codex's auto, where its sandbox hasn't been found to work (tests never probe).
    expect(body.runtimes.find((runtime: { id: string }) => runtime.id === 'codex-cli').permissionModesUnavailable).toEqual({ auto: 'sandbox_unavailable' });
    expect(body.runtimes.find((runtime: { id: string }) => runtime.id === 'claude-code')).not.toHaveProperty('permissionModesUnavailable');
    expect(body.runtimes.find((runtime: { id: string }) => runtime.id === 'agy').capabilities).toContain('startup_prompt');
    expect(body.runtimes.filter((runtime: { capabilities: string[] }) => runtime.capabilities.includes('model_switch')).map((runtime: { id: string }) => runtime.id))
      .toEqual(['claude-code', 'codex-cli', 'agy']);
    // Codex's native subagents are listed too (providers/codex-subagents.ts).
    expect(body.runtimes.filter((runtime: { capabilities: string[] }) => runtime.capabilities.includes('subagents')).map((runtime: { id: string }) => runtime.id))
      .toEqual(['claude-code', 'codex-cli']);
  });

  it('offers the native launch options without their executables or args', async () => {
    const { body } = await request(app).get('/meta');
    expect(body.nativeLaunchOptions).toContainEqual({ id: 'native:claude', provider: 'claude', runtimeId: 'claude-code', label: 'Claude (原生)', source: 'native' });
    expect(body.nativeLaunchOptions).toHaveLength(runtimeDrivers().length);
    for (const option of body.nativeLaunchOptions) expect(Object.keys(option).sort()).toEqual(['id', 'label', 'provider', 'runtimeId', 'source']);
  });

  // Which multiplexer keeps the sessions, and what only some can do (ADR 0079).
  it('names the multiplexer and its capabilities, and leaves them out when not handed one', async () => {
    const withTmux = express().use('/meta', metaRouter([], undefined, () => multiplexerMeta()));
    expect((await request(withTmux).get('/meta')).body.multiplexer).toEqual({ id: 'tmux', capabilities: ['external_sessions', 'shell_context'] });
    useMultiplexer(createMemoryMultiplexer());
    try {
      expect((await request(withTmux).get('/meta')).body.multiplexer).toEqual({ id: 'memory', capabilities: [] });
    } finally {
      useMultiplexer(null);
    }
    expect((await request(app).get('/meta')).body).not.toHaveProperty('multiplexer');
  });
});
