import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { summarize, table, type Item, type Range } from './summary.ts';

/** Labels of the factory that this script counts. They stay in the history of an issue. */
const TIMELINE = `timelineItems(itemTypes: [LABELED_EVENT], first: 100) {
  nodes { ... on LabeledEvent { createdAt label { name } } }
}`;

const QUERY = `query($search: String!, $endCursor: String) {
  search(query: $search, type: ISSUE, first: 50, after: $endCursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest { number createdAt closedAt mergedAt additions ${TIMELINE} }
      ... on Issue { number createdAt closedAt ${TIMELINE} }
    }
  }
}`;

const run = promisify(execFile);
const AT_ONCE = 5;

interface Node extends Omit<Item, 'labeled'> {
  readonly timelineItems: {
    readonly nodes: readonly {
      readonly createdAt: string;
      readonly label: { readonly name: string };
    }[];
  };
}

/** GitHub gives at most 1000 items for one search, so each search covers one day. */
async function search(text: string): Promise<Item[]> {
  const args = ['api', 'graphql', '--paginate', '-f', `query=${QUERY}`, '-f', `search=${text}`];
  const filter = ['--jq', '.data.search.nodes[] | tojson'];
  const { stdout } = await run('gh', [...args, ...filter], { maxBuffer: 1 << 28 });
  return stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const { timelineItems, ...item } = JSON.parse(line) as Node;
      const labeled = timelineItems.nodes.map(({ createdAt, label }) => ({
        at: createdAt,
        name: label.name,
      }));
      return { ...item, labeled };
    });
}

async function searchAll(texts: readonly string[]): Promise<Item[]> {
  const items: Item[] = [];
  for (let start = 0; start < texts.length; start += AT_ONCE) {
    const found = await Promise.all(texts.slice(start, start + AT_ONCE).map(search));
    items.push(...found.flat());
  }
  return items;
}

function daysOf({ from, to }: Range): string[] {
  const days: string[] = [];
  for (let day = new Date(from); day <= new Date(to); day.setUTCDate(day.getUTCDate() + 1)) {
    days.push(day.toISOString().slice(0, 10));
  }
  return days;
}

const [repo, branch, from, to] = process.argv.slice(2);
if (!repo || !branch || !from || !to) {
  process.stderr.write('Usage: results.ts <owner/repo> <branch prefix> <first day> <last day>\n');
  process.exit(2);
}
const days = daysOf({ from, to });
const on = (day: string) => `${day}T00:00:00Z..${day}T23:59:59Z`;
const pulls = await searchAll(
  days.map((day) => `repo:${repo} is:pr head:${branch} closed:${on(day)}`)
);
const issues = await searchAll(days.map((day) => `repo:${repo} is:issue created:${on(day)}`));
process.stdout.write(table(summarize(pulls, issues, { from, to })));
