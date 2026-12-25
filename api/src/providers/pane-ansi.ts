// Reading a pane captured with attributes (`capture-pane -e`): its plain
// text, and which of it is drawn dim (SGR 2). Shared by every CLI's
// input-box reading; knows nothing about any CLI.

// Only SGR (…m) moves the dim state; other CSI sequences and OSC strings
// (hyperlinks) are dropped. ESC is matched as \x1b.
// eslint-disable-next-line no-control-regex -- the real escape bytes are what this matches.
const ESCAPE = /\x1b\[([0-9;:]*)([A-Za-z])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex -- see ESCAPE.
const ANY_ESCAPE = /\x1b\[[0-9;:]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

export type Run = { text: string; dim: boolean };

/** The pane with every escape sequence removed. */
export function stripAnsi(text: string): string {
  return text.replace(ANY_ESCAPE, '');
}

// The dim state at the start of `line` is carried in from the line above
// (a capture can leave a run open across a newline), hence `dimAtStart`.
export function runsOf(line: string, dimAtStart: boolean): { runs: Run[]; dimAtEnd: boolean } {
  const runs: Run[] = [];
  let dim = dimAtStart;
  let last = 0;
  for (const match of line.matchAll(ESCAPE)) {
    if (match.index > last) runs.push({ text: line.slice(last, match.index), dim });
    last = match.index + match[0].length;
    if (match[2] === 'm') dim = nextDim(dim, match[1] ?? '');
  }
  if (last < line.length) runs.push({ text: line.slice(last), dim });
  return { runs, dimAtEnd: dim };
}

function nextDim(dim: boolean, params: string): boolean {
  const codes = params === '' ? [0] : params.split(/[;:]/).map((code) => (code === '' ? 0 : Number(code)));
  let result = dim;
  for (let i = 0; i < codes.length; i += 1) {
    const code = codes[i];
    if (code === 38 || code === 48 || code === 58) {
      // Extended colour: 5;n or 2;r;g;b — its numbers are not attributes.
      i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 1;
      continue;
    }
    if (code === 0 || code === 22) result = false;
    else if (code === 2) result = true;
  }
  return result;
}

/** `ansiLine`'s text that isn't dim (SGR 2), with the dim state it starts in; for a CLI's input box. */
export function undimmedText(ansiLine: string, dimAtStart = false): { text: string; dimAtEnd: boolean } {
  const { runs, dimAtEnd } = runsOf(ansiLine, dimAtStart);
  return { text: runs.filter((run) => !run.dim).map((run) => run.text).join(''), dimAtEnd };
}
