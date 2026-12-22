// Reads public GitHub data into data/github.json. Needs GITHUB_TOKEN.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const here = (p) => new URL(p, import.meta.url);
const { username } = JSON.parse(await readFile(here('config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('No GITHUB_TOKEN set, so nothing was fetched. Cards will use sample data unless data/github.json already exists.');
} else {
  // An API error throws on purpose: the workflow stops and the last good cards stay in place.
  await main();
}

async function graphql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.errors) {
    throw new Error(`GitHub API ${res.status}: ${JSON.stringify(body.errors ?? body.message ?? body)}`);
  }
  if (!body.data?.user) throw new Error(`GitHub user "${username}" not found`);
  return body.data.user;
}

async function main() {
  const user = await graphql(
    `query ($login: String!) {
      user(login: $login) {
        followers { totalCount }
        pullRequests { totalCount }
        issues { totalCount }
        contributionsCollection {
          contributionYears
          contributionCalendar {
            totalContributions
            weeks { contributionDays { date contributionCount contributionLevel } }
          }
        }
      }
    }`,
    { login: username },
  );

  // Commits are only reported per period of up to a year, so ask for each year and add them up.
  const years = user.contributionsCollection.contributionYears;
  let commits = 0;
  if (years.length) {
    const parts = years.map(
      (y) => `y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") { totalCommitContributions }`,
    );
    const perYear = await graphql(`query ($login: String!) { user(login: $login) { ${parts.join('\n')} } }`, { login: username });
    commits = Object.values(perYear).reduce((sum, y) => sum + y.totalCommitContributions, 0);
  }

  const repos = [];
  let after = null;
  do {
    const page = await graphql(
      `query ($login: String!, $after: String) {
        user(login: $login) {
          repositories(first: 100, after: $after, ownerAffiliations: OWNER, privacy: PUBLIC) {
            pageInfo { hasNextPage endCursor }
            nodes {
              name isFork stargazerCount
              languages(first: 100) { edges { size node { name } } }
            }
          }
        }
      }`,
      { login: username, after },
    );
    repos.push(...page.repositories.nodes);
    after = page.repositories.pageInfo.hasNextPage ? page.repositories.pageInfo.endCursor : null;
  } while (after);

  // Forks are other people's code, and this profile repo would only count the card generator.
  const languages = {};
  for (const repo of repos) {
    if (repo.isFork || repo.name.toLowerCase() === username.toLowerCase()) continue;
    for (const { size, node } of repo.languages.edges) languages[node.name] = (languages[node.name] ?? 0) + size;
  }

  const LEVELS = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
  const calendar = user.contributionsCollection.contributionCalendar;
  const data = {
    commits,
    pullRequests: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars: repos.reduce((sum, r) => sum + r.stargazerCount, 0),
    repos: repos.length,
    followers: user.followers.totalCount,
    languages,
    totalContributions: calendar.totalContributions,
    days: calendar.weeks.flatMap((w) =>
      w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: LEVELS[d.contributionLevel] })),
    ),
  };
  await mkdir(here('data/'), { recursive: true });
  await writeFile(here('data/github.json'), JSON.stringify(data, null, 2));
  console.log(`Saved data for ${username}: ${data.days.length} days, ${data.repos} repos.`);
}
