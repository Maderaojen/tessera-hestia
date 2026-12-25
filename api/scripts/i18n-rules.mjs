// The text rules the API's and the web app's checks share
// (api/scripts/check-i18n.mjs, web/scripts/check-i18n.mjs): what a key looks
// like, the wording rules, and reading code without its comments. Kept in
// api/ because the public release's API is released on its own; what each
// side allows as an exception stays in its own check.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const LOCALES = ['zh-TW', 'en-US'];
// area.feature.name, lowerCamel segments; the area is the file's name.
export const KEY_PATTERN = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*){2,4}$/;
// Chinese characters, and the full-width punctuation that goes with them
// (，：（）「」・): code joining text with them shows Chinese punctuation
// in English too (common.format.* words it per language). The u flag
// keeps an emoji's surrogate pair from reading as one of them.
export const IDEOGRAPH = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\u30fb\uff00-\uffef]/u;
// Chinese interface text uses 專案／工作階段／對話 (docs/reference/terminology.md).
const ENGLISH_TERMS = /\b(?:sessions?|projects?|conversations?)\b/i;
/** The app's text: nothing in it is a command, so the word is wrong wherever it stands. */
export const usesEnglishTerm = (chinese) => ENGLISH_TERMS.test(chinese);
/**
 * The API's text, which also words commands: a placeholder, an option
 * (--session) and part of a hyphenated command name (tmux kill-session)
 * are names, not wording.
 */
export const usesEnglishTermOutsideNames = (chinese) => /(?<![-\w])(?:sessions?|projects?|conversations?)\b/i.test(chinese.replace(/\{\w+\}|--[\w-]+/g, ''));
// A command other than connect, as a person would be told to run it.
export const TAUGHT_COMMAND = /(?:\bhestia(?:-dev)?|\{command\})\s+(?:pair|ssh-authorize)\b|(?<![\w/:.-])ssh-authorize\b/;
// The wording rules of docs/reference/terminology.md that a pattern can
// catch, checked on the text itself (placeholders, --options and `code`
// left out first: they are names, not wording).
export const WORDING_RULES = [
  { id: 'sidebar', locale: 'zh-TW', pattern: /側欄|側邊選單/, found: '側欄／側邊選單', use: '側邊欄' },
  { id: 'collapse', locale: 'zh-TW', pattern: /收起|收折|縮起/, found: '收起／收折／縮起', use: '收合' },
  { id: 'open', locale: 'zh-TW', pattern: /打開/, found: '打開', use: '開啟' },
  { id: 'cannot', locale: 'zh-TW', pattern: /沒(?:有)?辦法/, found: '沒辦法', use: '無法' },
  // 看 on its own, not 查看, 看板, 回看, 怎麼看, 看到, 看起來…
  { id: 'look', locale: 'zh-TW', pattern: /(?<![查觀檢回麼好難收參])看(?![板到得起見不出來過似法成作懂清])/, found: '看…', use: '查看…' },
  { id: 'port', locale: 'zh-TW', pattern: /(?<![\w-])port(?![\w-])/i, found: 'port', use: '連接埠' },
  { id: 'model', locale: 'zh-TW', pattern: /(?<![\w-])model(?![\w-])/, found: 'model', use: '模型' },
  { id: 'bullet', locale: 'zh-TW', pattern: /・/, found: '・', use: '• (a bullet) or · (inline)' },
  { id: 'tmux', locale: 'zh-TW', pattern: /檢查 ?tmux/, found: '檢查 tmux', use: '請到終端機確認' },
  { id: 'tap', locale: 'zh-TW', pattern: /點擊/, found: '點擊', use: 'what it does, or 點一下' },
  // Plain but not spoken (2026-10-27): what a person reads is the product, not a chat.
  { id: 'unreachable', locale: 'zh-TW', pattern: /連不[上到]/, found: '連不上／連不到', use: '無法連線到', skipKeys: /^internal\./ },
  { id: 'onOff', locale: 'zh-TW', pattern: /[關開]著/, found: '關著／開著', use: '未開啟／已開啟、仍在執行', skipKeys: /^internal\./ },
  { id: 'cantRead', locale: 'zh-TW', pattern: /讀不[到出]/, found: '讀不到', use: '無法載入／無法得知／無法讀取', skipKeys: /^internal\./ },
  { id: 'gone', locale: 'zh-TW', pattern: /不見了/, found: '不見了', use: '已遺失／已不存在' },
  { id: 'stopWaiting', locale: 'zh-TW', pattern: /不等了/, found: '不等了', use: '停止等待' },
  { id: 'keepsHappening', locale: 'zh-TW', pattern: /一直(?:發生|失敗)的話/, found: '一直發生的話', use: '如果持續發生' },
  { id: 'hit', locale: 'zh-TW', pattern: /撞到/, found: '撞到', use: '達到' },
  // How the product is being built is not the user's to read: name a trial in its category (實驗功能), say what it does.
  { id: 'roadmap', locale: 'zh-TW', pattern: /還在試用|之後可能(?:拿掉|移除|改成)/, found: '還在試用／之後可能拿掉', use: 'what it does; the 實驗功能 category says the rest', skipKeys: /^internal\./ },
  { id: 'please', locale: 'en-US', pattern: /\bplease\b/i, found: 'please', use: 'the imperative' },
  { id: 'logIn', locale: 'en-US', pattern: /\blog(?:ged)? (?:in|out)\b/i, found: 'log in／log out', use: 'sign in／sign out' },
  { id: 'retry', locale: 'en-US', pattern: /\bretry\b/i, found: 'retry', use: 'try again' },
  { id: 'quota', locale: 'en-US', pattern: /\bquota\b/i, found: 'quota', use: 'usage／usage limit' },
  { id: 'ellipsis', locale: 'en-US', pattern: /\.\.\./, found: '...', use: '…' },
  { id: 'record', locale: 'en-US', pattern: /\bconversation records?\b/i, found: 'conversation record', use: 'conversation history' },
  // The host, or Hestia on it, not 後端／backend (2026-10-24): what a person
  // knows is the host they added. 伺服器發生錯誤 is the host's error too.
  { id: 'backend', locale: 'zh-TW', pattern: /後端|伺服器(?:發生)?錯誤/, found: '後端／伺服器錯誤', use: '主機上的 Hestia／主機' },
  { id: 'backend', locale: 'en-US', pattern: /\bbackend\b|\bon the server\b/i, found: 'backend／on the server', use: 'Hestia on the host／the host' },
  // 主機 is the machine Hestia runs on (2026-10-24): not 電腦, 機器, computer or machine.
  // 這台電腦／this computer is the device in hand (2026-11-16), not the host.
  { id: 'host', locale: 'zh-TW', pattern: /(?<!這台)電腦|機器/, found: '電腦／機器', use: '主機' },
  { id: 'host', locale: 'en-US', pattern: /\b(?:(?<!\bthis )computers?|machines?)\b/i, found: 'computer／machine', use: 'host' },
  // A project's folders (2026-12-19): its one 根目錄 and its 關聯資料夾.
  { id: 'rootFolder', locale: 'zh-TW', pattern: /主要資料夾|專案的主目錄/, found: '主要資料夾', use: '根目錄' },
  { id: 'relatedFolder', locale: 'zh-TW', pattern: /加入資料夾到專案/, found: '加入資料夾到專案', use: '新增關聯資料夾' },
  { id: 'rootFolder', locale: 'en-US', pattern: /\bprimary folder\b/i, found: 'primary folder', use: 'root folder' },
  // 工作階段 is the session; 工作 alone is a piece of work (相關工作, 指派工作).
  // The architecture page's 工作清單 (its work items; internal builds only) is that.
  { id: 'session', locale: 'zh-TW', pattern: /工作(?:導覽|清單)|(?:一個|最近的|專案或)工作(?!階段|路徑|資料夾|項目|區)/, found: '工作 for a session', use: '工作階段', skipKeys: /^internal\./ },
  { id: 'session', locale: 'en-US', pattern: /\bwork (?:sessions?|list|navigation|views?)\b|\brecent work\b/i, found: 'work session／work list', use: 'session', skipKeys: /^internal\./ },
  // The one command a person is taught is connect (pair and ssh-authorize
  // still run, unlisted). Checked on the text as written (raw): `hestia pair`
  // in backticks still teaches it; hestia://pair?… is a link, not a command.
  { id: 'command', locale: 'zh-TW', raw: true, pattern: TAUGHT_COMMAND, found: 'hestia pair／ssh-authorize', use: '{command} connect' },
  { id: 'command', locale: 'en-US', raw: true, pattern: TAUGHT_COMMAND, found: 'hestia pair／ssh-authorize', use: '{command} connect' },
  // Pairing (詞彙表, 2026-11-16): one noun and
  // one verb, 主機 and 配對; a device is paired, removed, or needs pairing
  // again. The connection's four ways are #71's (host.connection.way.*).
  { id: 'tailnet', locale: 'zh-TW', pattern: /tailnet/i, found: 'tailnet', use: 'Tailscale', skipKeys: /^internal\./ },
  { id: 'tailnet', locale: 'en-US', pattern: /\btailnet\b/i, found: 'tailnet', use: 'Tailscale', skipKeys: /^internal\./ },
  { id: 'revoke', locale: 'zh-TW', pattern: /撤銷/, found: '撤銷', use: '移除' },
  { id: 'revoke', locale: 'en-US', pattern: /\brevok/i, found: 'revoke', use: 'remove' },
  // A delegation is still approved (the ledger's own word); a device is paired.
  { id: 'approve', locale: 'zh-TW', pattern: /核准/, found: '核准', use: '配對', skipKeys: /^(?:internal|delegation|cli\.delegate|cli\.session)\.|^settings\.delegation/ },
  { id: 'approve', locale: 'en-US', pattern: /\bapprov/i, found: 'approve', use: 'pair', skipKeys: /^(?:internal|delegation|cli\.delegate|cli\.session)\.|^settings\.delegation/ },
  { id: 'authorize', locale: 'zh-TW', pattern: /授權/, found: '授權', use: '配對／加入' },
  { id: 'authorize', locale: 'en-US', pattern: /(?<!-)\bauthori[sz](?:e|es|ed|ing|ation)\b/i, found: 'authorize', use: 'pair／add' },
  { id: 'pairingCode', locale: 'zh-TW', pattern: /配對碼|邀請碼/, found: '配對碼／邀請碼', use: 'QR code／配對連結' },
  { id: 'pairingCode', locale: 'en-US', pattern: /\b(?:pairing|invite|sign-in) codes?\b/i, found: 'pairing code／invite code', use: 'QR code／pairing link' },
  { id: 'pairingLink', locale: 'zh-TW', pattern: /連線連結/, found: '連線連結', use: '配對連結' },
  { id: 'pairingLink', locale: 'en-US', pattern: /\bconnection links?\b/i, found: 'connection link', use: 'pairing link' },
  { id: 'tunnel', locale: 'zh-TW', pattern: /通道/, found: '通道', use: '連線' },
  { id: 'tunnel', locale: 'en-US', pattern: /\btunnels?\b/i, found: 'tunnel', use: 'connection' },
  { id: 'loopback', locale: 'zh-TW', pattern: /localhost|127\.0\.0\.1|loopback|回環/i, found: 'localhost／127.0.0.1', use: '本機' },
  { id: 'loopback', locale: 'en-US', pattern: /localhost|127\.0\.0\.1|\bloopback\b/i, found: 'localhost／127.0.0.1／loopback', use: 'this device／the host itself' },
  { id: 'lan', locale: 'zh-TW', pattern: /區網|區域網路/, found: '區網', use: '內網' },
  { id: 'lan', locale: 'en-US', pattern: /\bLAN\b|\blocal area network\b/i, found: 'LAN', use: 'local network' },
  { id: 'route', locale: 'zh-TW', pattern: /路線/, found: '路線', use: '連線方式', skipKeys: /^internal\./ },
  { id: 'token', locale: 'zh-TW', pattern: /\btokens?\b/i, found: 'token', use: 'what it does (配對、登入)', skipKeys: /^(?:internal|usage|ledger)\./ },
  { id: 'token', locale: 'en-US', pattern: /\btokens?\b/i, found: 'token', use: 'what it does (pair, sign in)', skipKeys: /^(?:internal|usage|ledger)\./ },
  { id: 'paired', locale: 'zh-TW', pattern: /登入裝置|讓新裝置登入|已登入的(?:裝置|手機)|撤銷登入/, found: '登入裝置／讓新裝置登入', use: '已配對的裝置／加一台裝置' },
  { id: 'paired', locale: 'en-US', pattern: /\bsigned-in (?:devices?|phones?)\b|\b(?:let|letting) (?:a )?new devices? sign in\b|\bnew sign-ins\b/i, found: 'signed-in devices／let a new device sign in', use: 'paired devices／add a device' },
  { id: 'signedOut', locale: 'zh-TW', pattern: /未登入/, found: '未登入', use: '需要重新配對', skipKeys: /^(?:internal|account)\./ },
  { id: 'signedOut', locale: 'en-US', pattern: /\bsigned out\b|\b(?:not|isn't|aren't) signed in\b/i, found: 'signed out／not signed in', use: 'needs pairing again', skipKeys: /^(?:internal|account)\./ },
  // The device in hand is named by its kind, not its system: 這支手機／這台電腦／
  // 這個瀏覽器 (a Windows app is 這台電腦 too). A system's name stays where the
  // step is that system's alone (macOS's Remote Login), as an ALLOWED_WORDING entry.
  { id: 'thisDevice', locale: 'zh-TW', pattern: /這台 ?(?:Mac|Windows|Linux|PC)/, found: '這台 Mac', use: '這台電腦' },
  { id: 'thisDevice', locale: 'en-US', pattern: /\bthis (?:Mac|Windows|Linux|PC)\b/i, found: 'this Mac', use: 'this computer' },
  // Settings' copy review, 2026-11-22 (the owner: 「補測試，讓未來文案不會歪掉」).
  { id: 'connectWay', locale: 'zh-TW', pattern: /能從哪裡連|這條路|連到主機的方式/, found: '能從哪裡連／這條路', use: '連線方式', skipKeys: /^internal\./ },
  { id: 'connectWay', locale: 'en-US', pattern: /\bwhere it works from\b|\bthe SSH way\b|\bways to reach\b/i, found: 'where it works from／the SSH way', use: 'ways to connect' },
  { id: 'offState', locale: 'zh-TW', pattern: /^已關閉$/, found: '已關閉 as a state', use: '未開啟' },
  { id: 'needsYou', locale: 'zh-TW', pattern: /需要[你我]時|等待確認/, found: '需要你時／等待確認', use: '等你確認', skipKeys: /^internal\./ },
  { id: 'sshServer', locale: 'zh-TW', pattern: /SSH 主機(?!金鑰)/, found: 'SSH 主機', use: 'SSH 伺服器' },
  { id: 'sshServer', locale: 'en-US', pattern: /\bSSH hosts?\b(?! keys?)/, found: 'SSH host', use: 'SSH server' },
  { id: 'upgrade', locale: 'zh-TW', pattern: /升級|降版/, found: '升級／降版', use: '更新', skipKeys: /^internal\./ },
  { id: 'upgrade', locale: 'en-US', pattern: /\bupgrad/i, found: 'upgrade', use: 'update', skipKeys: /^internal\./ },
  // 本機 is one of the four ways to connect, not the device in hand.
  { id: 'localDevice', locale: 'zh-TW', pattern: /本機(?:快取|使用)/, found: '本機快取／限本機使用', use: '這台裝置／這台電腦' },
  { id: 'localDevice', locale: 'en-US', pattern: /\blocal(?:-only)? (?:cache|account)\b/i, found: 'local cache／local-only account', use: "this device's／for this computer only" },
  { id: 'system', locale: 'zh-TW', pattern: /系統整理/, found: '系統整理', use: 'Hestia 整理' },
  { id: 'showQr', locale: 'zh-TW', pattern: /^顯示 QR code$/, found: '顯示 QR code', use: '加一台裝置' },
  { id: 'showQr', locale: 'en-US', pattern: /^Show QR code$/, found: 'Show QR code', use: 'Add a device' },
  // A git worktree is 工作區 / workspace (2026-11-22); `git worktree` in backticks is a command.
  // The `hestia` CLI's and the ledger commands' output (cli.*, ledger.cli|worktree|pr.*) is read by the agents that make worktrees: there it keeps git's word.
  { id: 'workspace', locale: 'zh-TW', pattern: /worktree|工作目錄/i, found: 'worktree／工作目錄', use: '工作區', skipKeys: /^(?:internal|cli)\.|^ledger\.(?:cli|worktree|pr)\./ },
  { id: 'workspace', locale: 'en-US', pattern: /\bworktrees?\b/i, found: 'worktree', use: 'workspace', skipKeys: /^(?:internal|cli)\.|^ledger\.(?:cli|worktree|pr)\./ },
  { id: 'spoken', locale: 'zh-TW', pattern: /再鎖|睡著|沒(?:有)?改成|解開多久|寫入設定檔/, found: '再鎖／睡著／沒改成／寫入設定檔', use: '重新上鎖／睡眠／無法變更／套用', skipKeys: /^internal\./ },
];
const wordingText = (text) => text.replace(/\{\w+\}|--[\w-]+|`[^`]*`/g, '');

/** Each text breaking a wording rule, as problems; `allowed`: the ones kept on purpose ({ key, rule, reason }), the used ones marked in `used`. */
export function wordingProblems(messages, allowed, used = new Set(), skip = () => false) {
  const problems = [];
  for (const rule of WORDING_RULES) {
    for (const [key, text] of Object.entries(messages[rule.locale] ?? {})) {
      if (skip(rule, key) || rule.skipKeys?.test(key) || !rule.pattern.test(rule.raw ? text : wordingText(text))) continue;
      const exception = allowed.findIndex((entry) => entry.key === key && entry.rule === rule.id);
      if (exception >= 0) used.add(exception);
      else problems.push(`Wording (docs/reference/terminology.md): ${key} uses ${rule.found}; use ${rule.use}`);
    }
  }
  return problems;
}

/** Every file under a directory; none when it isn't there. */
export function files(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = join(directory, entry.name);
    return entry.isDirectory() ? files(name) : [name];
  });
}

export const blank = (text) => text.replace(/[^\n]/g, ' ');

/** TypeScript with its comments blanked out (line numbers kept); strings, templates and regex literals stay. */
export function stripScriptComments(text) {
  let out = '';
  let i = 0;
  let last = '';
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      out += blank(text.slice(i, stop));
      i = stop;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += blank(text.slice(i, stop));
      i = stop;
      continue;
    }
    if (c === '\'' || c === '"' || c === '`' || (c === '/' && (!last || /[(,=:[!&|?{};+\-*%<>~^]/.test(last)))) {
      let j = i + 1;
      let inClass = false;
      while (j < text.length) {
        if (text[j] === '\\') { j += 2; continue; }
        if (c === '/' && text[j] === '[') inClass = true;
        else if (c === '/' && text[j] === ']') inClass = false;
        else if (text[j] === c && !inClass) break;
        else if (c !== '`' && text[j] === '\n') break;
        j++;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
      last = c;
      continue;
    }
    out += c;
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return out;
}

/** A message's {placeholders}, to compare between languages. */
export const placeholders = (message) => [...message.matchAll(/\{\w+\}/g)].map(([match]) => match).sort().join(',');
