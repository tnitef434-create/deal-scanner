import { readFile } from 'node:fs/promises';
import { config, ROOT } from '../config.ts';
import type { Offer } from '../core/types.ts';
import { audienceOf, isOver } from './audience.ts';

/**
 * Offers that only show up inside someone's account can't be scanned. They come
 * from known-offers.json, and from reports on GitHub that the owner approved.
 */
interface Known { domain: string; title: string; who: string; text: string; url: string; claim?: string; until?: string }

let approved: Promise<Known[]> | undefined;

/** Reads the answers from the issue form in .github/ISSUE_TEMPLATE/offer.yml. */
export function readReport(body: string, url: string): Known | null {
  const answers = Object.fromEntries(body.split(/^### /m).slice(1).map((part) => {
    const [question, ...rest] = part.split('\n');
    const answer = rest.join(' ').replace(/\s+/g, ' ').trim();
    return [question.trim().toLowerCase(), answer === '_No response_' ? '' : answer];
  }));
  const site = /(?:https?:\/\/)?(?:www\.)?([a-z0-9.-]+\.[a-z]{2,})/i.exec(answers['website'] ?? '')?.[1].toLowerCase();
  if (!site || !answers['what did you get?']) return null;
  const claim = answers['link to the offer'];
  const ownLink = claim && URL.canParse(claim) && new URL(claim).protocol === 'https:' && ('.' + new URL(claim).hostname).endsWith('.' + site) ? claim : undefined;
  const country = answers['country'] ? ` Seen in ${answers['country'].slice(0, 40)}.` : '';
  return { domain: site, title: answers['what did you get?'].slice(0, 80), who: (answers['who got it?'] || 'Only some accounts').slice(0, 60), text: `Reported by a visitor.${country}`, url, claim: ownLink };
}

async function fromGitHub(): Promise<Known[]> {
  const repo = /github\.com\/([\w.-]+)\/([\w.-]+)$/.exec(config.repo);
  if (!repo || !config.githubToken) return [];
  const query = `query($o:String!,$r:String!){repository(owner:$o,name:$r){issues(first:100,states:OPEN,labels:["approved"],orderBy:{field:CREATED_AT,direction:DESC}){nodes{
    body url lastEditedAt timelineItems(last:20,itemTypes:LABELED_EVENT){nodes{...on LabeledEvent{createdAt label{name}}}}}}}}`;
  const res = await fetch('https://api.github.com/graphql', { method: 'POST', headers: { authorization: `Bearer ${config.githubToken}`, 'user-agent': config.userAgent }, body: JSON.stringify({ query, variables: { o: repo[1], r: repo[2] } }) });
  const issues = ((await res.json()) as any).data?.repository?.issues?.nodes ?? [];
  return issues.flatMap((issue: any) => {
    const at = issue.timelineItems.nodes.filter((n: any) => n.label?.name === 'approved').at(-1)?.createdAt;
    // A report that was changed after it was approved needs a new look.
    if (!at || (issue.lastEditedAt && issue.lastEditedAt > at)) return [];
    return readReport(issue.body, issue.url) ?? [];
  });
}

export async function reportedOffers(domain: string): Promise<Offer[]> {
  approved ??= Promise.all([
    readFile(ROOT + 'known-offers.json', 'utf8').then((t) => JSON.parse(t) as Known[]).catch((err) => { console.error('known-offers.json:', String(err)); return []; }),
    fromGitHub().catch((err) => { console.error('reports:', String(err)); return []; }),
  ]).then((lists) => lists.flat());
  return (await approved).filter((k) => (k.domain === domain || domain.endsWith('.' + k.domain)) && !(k.until && Date.parse(k.until) + 86_400_000 < Date.now()) && !isOver(k.text))
    .map((k) => ({ kind: 'trial', title: k.title, text: k.text, url: k.url, official: false, reported: true, who: k.who || audienceOf(k.text), claim: k.claim }));
}
