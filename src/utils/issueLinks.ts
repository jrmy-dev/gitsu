import { IssueLink } from '../types';

export function parseIssueLinks(message: string): IssueLink[] {
  const links: IssueLink[] = [];
  const seen = new Set<string>();

  const add = (link: IssueLink) => {
    const key = `${link.type}:${link.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      links.push(link);
    }
  };

  // GitHub/GitLab issues: #123
  for (const m of message.matchAll(/#(\d+)/g)) {
    add({ type: 'github', id: m[1], raw: m[0] });
  }

  // JIRA: PROJ-456 (uppercase prefix, dash, digits)
  for (const m of message.matchAll(/\b([A-Z][A-Z0-9]+-\d+)\b/g)) {
    add({ type: 'jira', id: m[1], raw: m[0] });
  }

  // GitLab MRs: !123
  for (const m of message.matchAll(/!(\d+)/g)) {
    add({ type: 'gitlab', id: m[1], raw: m[0] });
  }

  return links;
}
