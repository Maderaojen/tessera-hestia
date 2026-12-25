import { SESSION_NAME_MAX_CHARS } from '../../contract/sessionNaming.js';
import { prompt } from '../../i18n/index.js';
import type { ModuleLocale, ModuleTurn } from '../../module-host/types.js';

// What one naming run sends the model, on stdin: the instructions, then the
// session's latest turns between two markers, each cut to size. The turns
// are untrusted: data inside the markers that can't close them early. The
// words are in i18n/prompts/sessionNaming.json (Chinese only).

/** How many of a session's latest finished turns a name is made from. */
export const NAMING_TURNS = 4;
const USER_CHARS = 600;
const ASSISTANT_CHARS = 800;

function cut(text: string, limit: number, keepEnd: boolean): string {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  if (!keepEnd) return chars.slice(0, limit).join('') + prompt('sessionNaming.cut.user');
  const half = Math.floor(limit / 2);
  return `${chars.slice(0, half).join('')}\n${prompt('sessionNaming.cut.assistant')}\n${chars.slice(chars.length - (limit - half)).join('')}`;
}

// '<' only appears inside a JSON string, where < means the same character.
const guardMarkers = (json: string) => json.replaceAll('<<<', '\\u003c<<');

export type NamingPromptInput = {
  turns: readonly ModuleTurn[];
  projectName: string;
  // The name it shows now (its automatic one), if any.
  current: string | null;
  locale: ModuleLocale;
  count: number;
};

export function buildNamingPrompt(input: NamingPromptInput): string {
  const lines = [
    prompt('sessionNaming.instructions.role'),
    prompt('sessionNaming.instructions.recent'),
    prompt('sessionNaming.instructions.short', { max: SESSION_NAME_MAX_CHARS }),
    prompt('sessionNaming.instructions.project', { project: input.projectName }),
    ...(input.current ? [prompt('sessionNaming.instructions.current', { current: input.current })] : []),
    prompt('sessionNaming.instructions.language', { language: input.locale === 'en-US' ? prompt('sessionNaming.language.english') : prompt('sessionNaming.language.chinese') }),
    prompt('sessionNaming.instructions.count', { count: input.count }),
  ];
  const turns = input.turns.map((turn) => ({ user: cut(turn.user, USER_CHARS, false), assistant: cut(turn.assistant, ASSISTANT_CHARS, true) }));
  return [...lines, '', prompt('sessionNaming.marker.start'), guardMarkers(JSON.stringify(turns, null, 1)), prompt('sessionNaming.marker.end')].join('\n');
}
