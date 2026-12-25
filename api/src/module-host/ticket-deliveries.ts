import { answerRegistry } from '../answer-registry/index.js';
import { everyTicketAnswer } from './ticket-unanswered.js';
import type { ModuleSeenChange, ModuleTicketBrief } from './types.js';

// What a module that only knows pull requests and previews needs of the
// tickets (the dev deploy timeline), asked
// of the modules that keep them: which tickets a merged pull request
// carried and what they are (a module's `ticketsOfPullRequest` and
// `ticketsAbout` — today the ledger's, from its delivery records), and what
// was said 沒問題 for, not merged yet (`ticketsSeen` — today app-previews':
// a preview's build seen). Asked through ModuleHost.tickets. None
// registered (no ledger, no previews): none, and the asker shows the pull
// requests and deploys alone. One that can't answer now: a failure
// (ticket-unanswered.ts), not none.

type PullRequest = { number: number; branch: string };
type OfPullRequest = (pr: PullRequest) => Promise<readonly ModuleTicketBrief[]>;
type About = (ids: readonly string[]) => Promise<readonly ModuleTicketBrief[]>;
type Seen = () => Promise<readonly ModuleSeenChange[]>;
const answers = { ofPullRequest: answerRegistry<OfPullRequest>(), about: answerRegistry<About>(), seen: answerRegistry<Seen>() };

/** Adds a module's answers until the returned function is called. */
export function addTicketDeliveries(module: { ticketsOfPullRequest?: OfPullRequest; ticketsAbout?: About; ticketsSeen?: Seen }): () => void {
  const undo = [
    module.ticketsOfPullRequest && answers.ofPullRequest.add(module.ticketsOfPullRequest),
    module.ticketsAbout && answers.about.add(module.ticketsAbout),
    module.ticketsSeen && answers.seen.add(module.ticketsSeen),
  ].filter((each): each is () => void => !!each);
  return () => { for (const each of undo) each(); };
}

/** Every answer's tickets for the pull request, each once; rejects when one can't answer now. */
export async function ticketsOfPullRequestOf(pr: PullRequest): Promise<ModuleTicketBrief[]> {
  const found = await everyTicketAnswer(`ticketsOfPullRequest(#${pr.number})`, answers.ofPullRequest.all().map((answer) => () => answer(pr)));
  return [...new Map(found.map((ticket) => [ticket.id, ticket])).values()];
}

/** These tickets as their modules know them, each once. */
export async function ticketsAboutOf(ids: readonly string[]): Promise<ModuleTicketBrief[]> {
  if (!ids.length) return [];
  const found = await everyTicketAnswer('ticketsAbout', answers.about.all().map((answer) => () => answer(ids)));
  return [...new Map(found.map((ticket) => [ticket.id, ticket])).values()];
}

/** What was said 沒問題 for, every answer's, oldest first. */
export async function ticketsSeenOf(): Promise<ModuleSeenChange[]> {
  return (await everyTicketAnswer('ticketsSeen', answers.seen.all())).sort((a, b) => a.seenAt.localeCompare(b.seenAt));
}
