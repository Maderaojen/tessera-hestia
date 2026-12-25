// A list of answers parts of Hestia plug in at startup (a module's
// `ticketProject`, `parkedWorktrees`, a session's worktree owner…), each
// taken out again by the function adding it returns. The one way such a
// list is kept; how its answers are read (the first found, every one
// together, what a throw means) is the asker's own.

export type AnswerRegistry<A> = {
  /** Adds `answer` until the returned function is called. */
  add(answer: A): () => void;
  /** The answers now, in the order they were added. */
  all(): readonly A[];
};

export function answerRegistry<A>(): AnswerRegistry<A> {
  const answers: A[] = [];
  return {
    add(answer) {
      answers.push(answer);
      return () => {
        const at = answers.indexOf(answer);
        if (at >= 0) answers.splice(at, 1);
      };
    },
    all: () => answers,
  };
}
