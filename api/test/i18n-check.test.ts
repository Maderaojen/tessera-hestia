import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs script, no declarations
import { checkI18n, wordingProblems } from '../scripts/check-i18n.mjs';
import { localeFromAcceptLanguage, localeFromEnv, prompt, t, tIn } from '../src/i18n/index.js';

const API = fileURLToPath(new URL('../', import.meta.url));

describe('the API\'s text files (scripts/check-i18n.mjs)', () => {
  it('has no problems', () => {
    expect(checkI18n(API)).toEqual([]);
  });

  let dir: string | null = null;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = null; });
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir!, file)), { recursive: true });
    writeFileSync(path.join(dir!, file), text);
  };

  it('finds a missing English text, an unknown key, an unused one and Chinese in code', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'api-check-i18n-'));
    write('src/i18n/locales/zh-TW/demo.json', JSON.stringify({ 'demo.a.one': '一 {n}', 'demo.a.two': '二' }));
    write('src/i18n/locales/en-US/demo.json', JSON.stringify({ 'demo.a.one': 'One' }));
    write('src/i18n/prompts/brief.json', JSON.stringify({ 'brief.a.one': '說明' }));
    write('src/i18n/messages.ts', "import a from './locales/zh-TW/demo.json';\nimport b from './locales/en-US/demo.json';\n");
    write('src/x.ts', "t('demo.a.one');\nt('demo.a.three');\nconst s = '中文';\n");
    expect(checkI18n(dir)).toEqual(expect.arrayContaining([
      'English is missing: demo.a.two',
      'Placeholders differ between languages: demo.a.one',
      'src/i18n/messages.ts doesn\'t import ./prompts/brief.json',
      'src/x.ts:2: not a key of the interface text files: "demo.a.three"',
      expect.stringMatching(/^src\/x\.ts:3: Chinese in code/),
      'Unused key: demo.a.two',
      'Unused key: brief.a.one',
    ]));
  });

  it('lets a module list its own Chinese to keep beside its text, so the core\'s list never names a module', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'api-check-i18n-'));
    write('modules/tasks/core/match.ts', "const OLD = /舊的說法/;\nconst s = '中文';\n");
    write('modules/tasks/i18n/allowed-cjk.json', JSON.stringify([
      { file: 'core/match.ts', match: 'const OLD = ', reason: 'matches what older hosts wrote' },
      { file: 'core/match.ts', match: 'const GONE = ', reason: 'left behind' },
    ]));
    const problems = checkI18n(dir);
    expect(problems).toEqual(expect.arrayContaining([
      expect.stringMatching(/^modules\/tasks\/core\/match\.ts:2: Chinese in code/),
      'modules/tasks/i18n/allowed-cjk.json entry for modules/tasks/core/match.ts matches nothing; remove it',
    ]));
    expect(problems.join('\n')).not.toContain('match.ts:1:');
  });

  it('holds interface text to terminology.md\'s wording rules, the CLI\'s tmux aside', () => {
    const problems = (zh: Record<string, string>, en: Record<string, string> = {}) => wordingProblems({ 'zh-TW': zh, 'en-US': en }, []);
    expect(problems({ 'session.a.one': '請檢查 tmux', 'session.a.two': '沒辦法連到 port {port}' }, { 'session.a.one': 'Please log in...' })).toEqual([
      'Wording (docs/reference/terminology.md): session.a.two uses 沒辦法; use 無法',
      'Wording (docs/reference/terminology.md): session.a.two uses port; use 連接埠',
      'Wording (docs/reference/terminology.md): session.a.one uses 檢查 tmux; use 請到終端機確認',
      'Wording (docs/reference/terminology.md): session.a.one uses please; use the imperative',
      'Wording (docs/reference/terminology.md): session.a.one uses log in／log out; use sign in／sign out',
      'Wording (docs/reference/terminology.md): session.a.one uses ...; use …',
    ]);
    expect(problems({ 'cli.a.one': '請檢查 tmux', 'cli.a.two': '用 --ssh-port 指定連接埠 {port}' }, { 'cli.a.one': 'Remote Login' })).toEqual([]);
  });

  it('holds the host, the session and connect as the one taught command, in the CLI\'s output too', () => {
    const problems = (zh: Record<string, string>, en: Record<string, string> = {}) => wordingProblems({ 'zh-TW': zh, 'en-US': en }, []);
    expect(problems({ 'cli.a.one': '手機無法連到你的電腦', 'cli.a.two': '過期了就再執行一次 hestia pair', 'cli.a.three': '另一個 hestia ssh-authorize 正在寫入' }, { 'cli.a.one': 'this machine\'s sshd' })).toEqual([
      'Wording (docs/reference/terminology.md): cli.a.one uses 電腦／機器; use 主機',
      'Wording (docs/reference/terminology.md): cli.a.one uses computer／machine; use host',
      'Wording (docs/reference/terminology.md): cli.a.two uses hestia pair／ssh-authorize; use {command} connect',
      'Wording (docs/reference/terminology.md): cli.a.three uses hestia pair／ssh-authorize; use {command} connect',
    ]);
    expect(problems({ 'cli.a.one': '請重新啟動後端' }, { 'cli.a.one': 'Restart the backend' })).toEqual([
      'Wording (docs/reference/terminology.md): cli.a.one uses 後端／伺服器錯誤; use 主機上的 Hestia／主機',
      'Wording (docs/reference/terminology.md): cli.a.one uses backend／on the server; use Hestia on the host／the host',
    ]);
    expect(problems({ 'cli.a.one': '要連線就再執行一次 {command} connect。', 'cli.a.two': '這台主機' }, { 'cli.a.one': 'Run {command} connect --public-key' })).toEqual([]);
  });

  it('checks the install scripts\' text for the command, tailnet and this-device rules only', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'api-check-i18n-'));
    write('scripts/i18n/locales/zh-TW/install.json', '{\n  "install.a.one": "之後執行 hestia pair",\n  "install.a.two": "這台機器",\n  "install.a.three": "開放給你的 tailnet",\n  "install.a.four": "在這台 Mac 上執行"\n}\n');
    write('scripts/i18n/locales/en-US/install.json', '{\n  "install.a.one": "Later, run hestia pair",\n  "install.a.two": "This machine",\n  "install.a.three": "Open to your tailnet",\n  "install.a.four": "Run it on this Mac"\n}\n');
    const wording = checkI18n(dir).filter((problem: string) => problem.startsWith('Wording'));
    expect(wording.sort()).toEqual([
      'Wording (docs/reference/terminology.md): install.a.four uses this Mac; use this computer',
      'Wording (docs/reference/terminology.md): install.a.four uses 這台 Mac; use 這台電腦',
      'Wording (docs/reference/terminology.md): install.a.one uses hestia pair／ssh-authorize; use {command} connect',
      'Wording (docs/reference/terminology.md): install.a.one uses hestia pair／ssh-authorize; use {command} connect',
      'Wording (docs/reference/terminology.md): install.a.three uses tailnet; use Tailscale',
      'Wording (docs/reference/terminology.md): install.a.three uses tailnet; use Tailscale',
    ]);
  });

  it('checks an optional module\'s own text on its own keys, its tests aside', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'api-check-i18n-'));
    write('modules/demo/i18n/locales/zh-TW/demo.json', JSON.stringify({ 'demo.a.one': '一' }));
    write('modules/demo/i18n/locales/en-US/demo.json', JSON.stringify({ 'demo.a.one': 'One' }));
    write('modules/demo/i18n/prompts/ask.json', JSON.stringify({ 'ask.a.one': '問' }));
    write('modules/demo/i18n/messages.ts', "import a from './locales/zh-TW/demo.json';\nimport b from './locales/en-US/demo.json';\n");
    write('modules/demo/core/x.ts', "t('demo.a.one');\nprompt('ask.a.two');\nconst s = '中文';\n");
    write('modules/demo/test/helper.ts', "const s = '測試';\n");
    // A Hestia key isn't one of the module's.
    write('src/i18n/locales/zh-TW/host.json', JSON.stringify({ 'host.a.one': '主機' }));
    write('src/i18n/locales/en-US/host.json', JSON.stringify({ 'host.a.one': 'Host' }));
    write('src/i18n/messages.ts', "import a from './locales/zh-TW/host.json';\nimport b from './locales/en-US/host.json';\n");
    write('modules/demo/routes/y.ts', "t('host.a.one');\n");
    const problems = checkI18n(dir);
    expect(problems).toEqual(expect.arrayContaining([
      'modules/demo/i18n/messages.ts doesn\'t import ./prompts/ask.json',
      'modules/demo/core/x.ts:2: not a key of the prompt files: "ask.a.two"',
      expect.stringMatching(/^modules\/demo\/core\/x\.ts:3: Chinese in code/),
      'modules/demo/routes/y.ts:1: not a key of the interface text files: "host.a.one"',
      'Unused key: ask.a.one',
      'Unused key: host.a.one',
    ]));
    expect(problems.join('\n')).not.toContain('modules/demo/test/');
  });

  it('checks the shell scripts: msg keys, one key to a line, no Chinese outside comments', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'api-check-i18n-'));
    write('scripts/i18n/locales/zh-TW/install.json', `${JSON.stringify({ 'install.a.one': '一', 'install.a.two': '二' }, null, 2)}\n`);
    write('scripts/i18n/locales/en-US/install.json', JSON.stringify({ 'install.a.one': 'One', 'install.a.two': 'Two' }));
    write('scripts/install.sh', '# 註解可以寫中文\nsay "$(msg install.a.one)"\ndie "$(msg install.a.three)"\necho "中文"\n');
    expect(checkI18n(dir)).toEqual(expect.arrayContaining([
      'scripts/i18n/locales/en-US/install.json: write it one key to a line (JSON.stringify(…, null, 2)); the shell reads it by lines',
      'scripts/install.sh:3: not a key of the shell\'s text files: "install.a.three"',
      expect.stringMatching(/^scripts\/install\.sh:4: Chinese in code/),
      'Unused key: install.a.two',
    ]));
    expect(checkI18n(dir).join('\n')).not.toContain('install.sh:1');
  });
});

describe('the API\'s languages', () => {
  it('reads the app\'s Accept-Language, and a browser\'s list by preference', () => {
    expect(localeFromAcceptLanguage('en-US')).toBe('en-US');
    expect(localeFromAcceptLanguage('zh-TW')).toBe('zh-TW');
    expect(localeFromAcceptLanguage('fr-FR,en;q=0.8,zh-TW;q=0.9')).toBe('zh-TW');
    expect(localeFromAcceptLanguage('*')).toBeNull();
    expect(localeFromAcceptLanguage(undefined)).toBeNull();
  });

  it('gives the hestia command HESTIA_LOCALE, else the POSIX locale, else Chinese', () => {
    expect(localeFromEnv({ HESTIA_LOCALE: 'en', LANG: 'zh_TW.UTF-8' })).toBe('en-US');
    expect(localeFromEnv({ LC_ALL: 'en_US.UTF-8', LANG: 'zh_TW.UTF-8' })).toBe('en-US');
    expect(localeFromEnv({ LANG: 'zh_TW.UTF-8' })).toBe('zh-TW');
    expect(localeFromEnv({ LANG: 'C.UTF-8' })).toBe('zh-TW');
    expect(localeFromEnv({ LANG: 'de_DE.UTF-8' })).toBe('zh-TW');
    expect(localeFromEnv({})).toBe('zh-TW');
  });

  it('words interface text in either language and prompts only in Chinese', () => {
    expect(tIn('en-US', 'push.session.replied', { cli: 'Codex' })).toBe('Codex is done');
    expect(tIn('zh-TW', 'push.session.replied', { cli: 'Codex' })).toBe('Codex 做完了');
    expect(t('push.session.replied', { cli: 'Codex' })).toBe('Codex 做完了');
    expect(prompt('upstream.locations.heading')).toBe('## 上游對話紀錄在哪裡');
  });
});
