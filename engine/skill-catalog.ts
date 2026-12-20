// Skills Cruz-Vibe can recommend. Each one is a complete skill (installed as one of yours when you accept it) plus the
// signals in your requests that make it relevant. Matching happens on this computer; nothing is sent anywhere.

export type CatalogSkill = {
  name: string;
  description: string;
  body: string;
  /** Words in your requests that suggest this skill. */
  words: string[];
  /** A short phrase for "You often ask about …". */
  topic: string;
};

export const SKILL_CATALOG: CatalogSkill[] = [
  {
    name: 'csv-data-analysis',
    topic: 'data and spreadsheets',
    description: 'Analyze CSV, Excel or JSON data: clean it, summarize it, find patterns and make charts. Use whenever the user shares or asks about tabular data, spreadsheets, statistics or charts.',
    words: ['csv', 'spreadsheet', 'excel', 'xlsx', 'dataframe', 'pandas', 'dataset', 'chart', 'plot', 'graph', 'statistics', 'average', 'median', 'pivot', 'columns', 'rows', 'data'],
    body: `1. Load the data and report its shape: rows, columns, column types, missing values.
2. Clean before analyzing: trim whitespace, parse dates and numbers, note (don't silently drop) bad rows.
3. Answer the question asked first, with the exact numbers. Then add at most three other findings worth knowing.
4. For charts, pick the simplest form that fits: line for time, bar for categories, scatter for two measures. Label axes with units.
5. In a project, write the analysis as a script (Python with pandas, or Node) so it can be rerun, and save charts as PNG or HTML.
6. Show the code you ran and the result; never estimate a number you could compute.`,
  },
  {
    name: 'python-scripting',
    topic: 'Python',
    description: 'Write and run reliable Python scripts and small tools. Use for any Python request: scripts, automation, CLIs, fixing Python errors.',
    words: ['python', 'py', 'pip', 'venv', 'pytest', 'django', 'flask', 'fastapi', 'numpy', 'script', 'argparse', 'traceback'],
    body: `1. Target Python 3.10+. Use only the standard library unless a package clearly saves work; then list it in requirements.txt.
2. Structure: a main() function, argparse for options, \`if __name__ == "__main__":\` at the bottom.
3. Use pathlib for paths, f-strings, type hints on functions, and context managers for files.
4. Handle the expected failures (missing file, bad input, network errors) with clear messages, not tracebacks.
5. In a project, create a virtual environment (python3 -m venv .venv) before installing anything.
6. Run the script on a real example before finishing, and show the output.`,
  },
  {
    name: 'react-components',
    topic: 'React and front-end work',
    description: 'Build React components and pages with TypeScript and Tailwind. Use for UI work: components, pages, forms, hooks, styling, front-end bugs.',
    words: ['react', 'component', 'components', 'jsx', 'tsx', 'tailwind', 'frontend', 'front-end', 'hook', 'hooks', 'useeffect', 'usestate', 'nextjs', 'vite', 'css', 'ui', 'button', 'form', 'modal', 'page'],
    body: `1. Function components with TypeScript props types; one component per file when it grows past ~150 lines.
2. Keep state as low as possible; derive values instead of syncing them with useEffect.
3. Style with Tailwind utility classes; keep spacing and colors consistent with what the project already uses.
4. Accessibility: real <button> and <label> elements, alt text, keyboard focus visible, aria-labels on icon-only buttons.
5. Handle the empty, loading and error states, not just the happy path.
6. Run the type-check and the dev build before finishing; fix every warning you introduced.`,
  },
  {
    name: 'write-tests',
    topic: 'tests',
    description: 'Write focused automated tests and make them pass. Use when the user asks for tests, coverage, TDD, or to verify a change.',
    words: ['test', 'tests', 'testing', 'unit', 'jest', 'vitest', 'pytest', 'mocha', 'coverage', 'tdd', 'spec', 'assert', 'mock'],
    body: `1. Find the project's test runner and conventions first (package.json scripts, pytest.ini, existing tests) and follow them.
2. Test behavior, not implementation: inputs, outputs, side effects the user would notice.
3. Cover the normal case, the edges (empty, zero, huge, unicode), and the error paths.
4. One reason to fail per test; name tests as sentences ("returns 0 for an empty list").
5. Mock only what's slow or external (network, clock, filesystem when needed).
6. Run the whole suite, not just the new tests, and report the pass/fail counts.`,
  },
  {
    name: 'debug-errors',
    topic: 'errors and bugs',
    description: 'Track down the real cause of an error or bug and fix it. Use when something crashes, throws, fails, or behaves wrongly.',
    words: ['error', 'errors', 'bug', 'bugs', 'crash', 'crashes', 'traceback', 'exception', 'failing', 'fails', 'broken', 'undefined', 'null', 'stack', 'debug', 'doesnt', 'wrong'],
    body: `1. Reproduce it first: get the exact command, input and full error text.
2. Read the stack trace from the top of your own code, not the library frames.
3. Form one hypothesis at a time and check it (print, log, a tiny test) before changing code.
4. Fix the cause, not the symptom: no blanket try/except, no silencing warnings.
5. Add a test or a check that would have caught it.
6. Explain in two sentences what was wrong and why the fix works.`,
  },
  {
    name: 'git-workflow',
    topic: 'Git and GitHub',
    description: 'Handle Git tasks safely: commits, branches, merges, rebases, conflicts, history, pull requests. Use for any Git or GitHub request.',
    words: ['git', 'commit', 'commits', 'branch', 'branches', 'merge', 'rebase', 'conflict', 'conflicts', 'pull', 'push', 'github', 'stash', 'cherry', 'revert', 'gitignore'],
    body: `1. Start with git status and git log --oneline -10 so you know where things stand.
2. Never rewrite history that has been pushed (no force-push, no rebase of shared branches) unless the user asks.
3. Commit messages: a short imperative subject (under 60 characters), a blank line, then why the change was made.
4. For conflicts: show both sides, keep the intent of each, and run the tests before committing the merge.
5. Before anything destructive (reset --hard, branch -D, clean -fd) say what will be lost and ask.`,
  },
  {
    name: 'sql-queries',
    topic: 'SQL and databases',
    description: 'Write, explain and optimize SQL queries and database schemas. Use for SQL, database design, migrations and slow queries.',
    words: ['sql', 'query', 'queries', 'database', 'postgres', 'postgresql', 'mysql', 'sqlite', 'table', 'tables', 'join', 'index', 'schema', 'migration', 'select'],
    body: `1. Ask for (or read) the schema before writing a query; use the real table and column names.
2. Write readable SQL: uppercase keywords, one clause per line, explicit JOIN ... ON, table aliases.
3. Parameterize values; never build SQL by string concatenation of user input.
4. For slow queries: look at EXPLAIN, add the index that matches the WHERE/JOIN columns, avoid SELECT *.
5. For schema changes, write a migration with both up and down steps.
6. Test the query on sample data and show the result rows.`,
  },
  {
    name: 'shell-automation',
    topic: 'the command line and automation',
    description: 'Write shell commands and scripts to automate work on macOS, Linux or Windows. Use for terminal commands, bash/zsh scripts, batch file jobs and scheduled tasks.',
    words: ['bash', 'shell', 'zsh', 'terminal', 'command', 'commands', 'cron', 'automate', 'automation', 'batch', 'rename', 'files', 'folder', 'powershell', 'script'],
    body: `1. Say which shell and OS the script is for; on a Mac, remember BSD tools (sed -i '', date -v).
2. Start bash scripts with set -euo pipefail and quote every variable ("$file").
3. Do a dry run first for anything that moves, renames or deletes: print what would happen, then do it.
4. Prefer one clear command per step over a clever one-liner the user can't read.
5. For scheduled jobs, use launchd on macOS (cron on Linux) and log to a file.`,
  },
  {
    name: 'api-design',
    topic: 'APIs and servers',
    description: 'Design and build HTTP APIs and backends: routes, validation, errors, auth. Use for REST/JSON APIs, servers and integrations.',
    words: ['api', 'apis', 'endpoint', 'endpoints', 'rest', 'http', 'json', 'server', 'backend', 'express', 'fastapi', 'route', 'routes', 'webhook', 'auth', 'request', 'response'],
    body: `1. Resources as nouns, HTTP verbs for actions, plural paths (/users/:id).
2. Validate every input at the edge; return 400 with a message that says which field is wrong.
3. Consistent errors: { "error": "..." } with the right status (400, 401, 403, 404, 409, 500).
4. Never log secrets or tokens; read config from environment variables.
5. Write a quick smoke test (curl or a test file) for each route and run it.`,
  },
  {
    name: 'docs-writing',
    topic: 'documentation',
    description: 'Write clear READMEs, guides and documentation. Use when asked to document code, write a README, a how-to or a user guide.',
    words: ['readme', 'documentation', 'docs', 'document', 'guide', 'tutorial', 'howto', 'manual', 'docstring', 'comments', 'changelog'],
    body: `1. Lead with what it is and who it's for, in two sentences.
2. Then the fastest path to success: install, run, one example with real output.
3. Use the reader's words; define any term they might not know the first time it appears.
4. Short sections with headings people would scan for; code blocks for anything they type.
5. Check every command and path in the docs actually works.`,
  },
  {
    name: 'email-writing',
    topic: 'emails and messages',
    description: 'Draft emails and messages in the right tone. Use for writing, replying to or rewriting emails, letters and messages.',
    words: ['email', 'emails', 'reply', 'message', 'letter', 'draft', 'tone', 'respond', 'response', 'linkedin', 'cover', 'apology', 'follow'],
    body: `1. Work out the goal (inform, ask, decline, apologize, persuade) and the relationship (boss, client, friend).
2. Put the point or the ask in the first two sentences.
3. Keep it short: one idea per paragraph, no filler openers.
4. Match the requested tone; if none is given, friendly and direct.
5. Give a subject line, and offer one shorter alternative when the draft runs long.`,
  },
  {
    name: 'web-scraping',
    topic: 'getting data from websites',
    description: 'Extract data from web pages and turn it into clean files. Use for scraping, crawling, parsing HTML and pulling data from sites.',
    words: ['scrape', 'scraping', 'scraper', 'crawl', 'crawler', 'html', 'parse', 'extract', 'website', 'webpage', 'beautifulsoup', 'selenium', 'playwright', 'rss'],
    body: `1. Look for an API, feed or downloadable file first; scrape only when there isn't one.
2. Fetch one page, inspect its structure, and write selectors against stable attributes.
3. Be polite: a delay between requests, a clear user agent, and respect robots.txt.
4. Handle missing fields and pagination; save results as CSV or JSON with a header.
5. Run it on a small sample and show the first rows before doing the full run.`,
  },
  {
    name: 'swift-apps',
    topic: 'Apple apps (Swift)',
    description: 'Build iOS and macOS apps with Swift and SwiftUI. Use for Swift, SwiftUI, Xcode projects and Apple platform questions.',
    words: ['swift', 'swiftui', 'ios', 'iphone', 'ipad', 'xcode', 'macos', 'appkit', 'uikit', 'testflight', 'watchos'],
    body: `1. SwiftUI first; drop to UIKit/AppKit only for what SwiftUI can't do.
2. Keep views small; move logic into an @Observable model.
3. Use async/await for networking and work off the main thread; update UI on the main actor.
4. Build with xcodebuild (or swift build) after changes and fix every error and warning.
5. Mention any capability or Info.plist key the feature needs (camera, location, network).`,
  },
  {
    name: 'docker-deploy',
    topic: 'deploying and containers',
    description: 'Containerize and deploy apps: Dockerfiles, compose files, hosting and CI. Use for Docker, deployment, servers and hosting questions.',
    words: ['docker', 'dockerfile', 'container', 'containers', 'compose', 'deploy', 'deployment', 'kubernetes', 'hosting', 'nginx', 'vps', 'ci', 'pipeline', 'production'],
    body: `1. Small images: an official slim base, multi-stage builds, a .dockerignore.
2. Don't run as root; pin versions; pass secrets as environment variables, never in the image.
3. A compose file for anything with more than one service, with health checks.
4. Document the exact build and run commands, and test them.
5. For a deploy, list what will change and how to roll back before doing it.`,
  },
  {
    name: 'code-review',
    topic: 'reviewing and cleaning up code',
    description: 'Review code for bugs, clarity and maintainability, and refactor safely. Use for code reviews, refactoring and cleanup requests.',
    words: ['review', 'refactor', 'refactoring', 'cleanup', 'clean', 'improve', 'readable', 'smell', 'optimize', 'performance', 'simplify', 'duplicate'],
    body: `1. Read the whole change first; understand what it's for before judging how.
2. Report real problems first (bugs, data loss, security), then clarity, then style. Skip nitpicks unless asked.
3. For each issue: where, what goes wrong, and a concrete fix.
4. Refactor in small steps that keep behavior identical, running the tests after each.
5. Don't mix refactoring with behavior changes in one step.`,
  },
  {
    name: 'story-writing',
    topic: 'creative writing',
    description: 'Write fiction, scripts and other creative pieces with a consistent voice. Use for stories, scenes, characters, poems and creative rewrites.',
    words: ['story', 'stories', 'poem', 'poems', 'character', 'characters', 'novel', 'chapter', 'fiction', 'scene', 'plot', 'dialogue', 'script', 'lyrics', 'fantasy'],
    body: `1. Pin down the genre, audience, length and point of view (ask once if they matter and weren't given).
2. Open in the middle of something happening; cut throat-clearing.
3. Show through concrete detail and action; give each character a distinct way of speaking.
4. Keep names, facts and tone consistent across chapters; keep a short notes list for long pieces.
5. Write the full piece at the requested length; don't summarize what should be written out.`,
  },
];
