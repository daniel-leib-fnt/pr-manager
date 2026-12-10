<!-- FOR AI AGENTS - Human readability is a side effect, not a goal -->
<!-- Last updated: 2026-12-04 | Last verified: 2026-11-27 -->

# AGENTS.md

pr-manager: a local daemon (Node, TypeScript without a build step) plus an Angular dashboard. It polls GitHub for the user's PRs, runs one persistent Claude Agent SDK session per PR in its own git worktree, and pushes/replies on GitHub itself. User-facing behavior: [README.md](README.md).

## Commands

All commands need the dev shell (Node 22, pnpm, claude-code). Prefix with `nix develop -c` outside of it.

| Task | Command | ~Time |
|------|---------|-------|
| Install | `pnpm install` (one pnpm workspace: root + `web`; npm is refused) | ~15s |
| Typecheck server + tests | `pnpm check` | ~5s |
| Test (all) | `pnpm test` | ~1s |
| Test (one file) | `node --disable-warning=ExperimentalWarning --test test/batch.test.ts` | ~1s |
| Typecheck web | `cd web && pnpm exec tsc --noEmit -p tsconfig.app.json` | ~10s |
| Build web | `pnpm --filter web exec ng build` | ~30s |
| Format (whole repo) | `pnpm format` (Prettier from the root `package.json`; config in `.prettierrc.json`) | ~5s |
| Check formatting | `pnpm format:check` | ~5s |
| Test coverage | `pnpm test:coverage` | ~2s |
| Run daemon | `pnpm start` (port 8020, serves `web/dist`) | — |
| Web dev server | `pnpm --filter web exec ng serve` (port 4200, proxies `/api`) | — |
| Nix package | `nix build` | minutes |

CI ([.github/workflows/check.yml](.github/workflows/check.yml)) runs `pnpm check`, `pnpm test`, `pnpm format:check` (Prettier over the whole repository) and `nix build`, all through Nix, on push to `main` and on PRs. Before claiming done: `pnpm check && pnpm test`, `pnpm format`, plus the web typecheck when `web/` changed.

A change to the server (such as a new setting like `autonomy`) shows in the running daemon and its UI only after `pr-manager-rebuild`, a host script outside the repository that builds, restarts the service and waits for port 8020.

## Architecture

The server is layered. A module imports only from its own layer or a lower one; `test/architecture.test.ts` enforces this, the absence of import cycles, and that only `roles/` compares `pr.role`. A new file has to be added to the layer list in that test.

| Layer | Modules | Responsibility |
|-------|---------|----------------|
| Entry points | `main.ts`, `cli.ts` | Wiring: db, settings, poller, runner, HTTP server; `pr-manager pause\|resume` CLI |
| Interface | `http.ts` | JSON API + SSE (`/api/events`) + static web files; routes only call the layers below |
| Drivers | `poller.ts`, `runner.ts`, `chat.ts` | Poller: GitHub search → `prs` rows, cleanup. Runner: picks queued `work_items`, preflights the worktree, runs sessions. Chat: my read-only chat about a PR (`chat_messages`, `prs.chat_session_id`), forked from the working session, beside the queue; an accepted card applies `Role.chat` and sends an instruction. None imports another; the poller wakes the runner with `bus.emit('wake')` |
| Roles | `roles/` | What differs between my own PRs and the PRs I review (see below) |
| Base | `prs.ts`, `agent-tools.ts`, `session.ts` | What every PR has: block, pause, instruction, answers, cleanup of worktree and session; the MCP server `pr` with the tools of every PR (`get_pr`, `set_summary`, `ask`, `withdraw_question`, `follow_up`, `report_blocked`) and the chat's `get_dashboard` (what the dashboard shows, with `Role.chat.status`); what every agent session gets (`session.ts`: environment without credentials, deny rules, read-only tools, base options) |
| Infrastructure | `config.ts`, `db.ts`, `settings.ts`, `git.ts`, `github.ts`, `jira.ts`, `notify.ts`, `excerpt.ts`, `util.ts` | Env config; SQLite schema, migrations, query helpers; settings (`DEFS`, precedence dashboard override > Nix file > default, prompt templating, denied tool calls); git via `execFile` (worktrees, sync, rebase, push, per-repo serialization); GraphQL/REST client; Jira REST client for follow-up tickets; desktop notifications; event bus |
| Rules | `batch.ts`, `bot-comment.ts`, `chat-activity.ts`, `checklist.ts`, `ticket.ts` | Pure functions: batch open/closable, reply text, thread resolving, autonomy limits, self-review outcome, the text of the final-review comment; marking and cutting bot comments in `get_pr` (read time only, `comments.body` keeps the full text); Markdown task lists; the tool calls of a chat turn from its SDK messages; the `relates-to:` keys of commit messages and the checks of a ticket draft. No database, no settings, no clock: callers pass the values |
| Model | `model.ts` | Row types, state machines and API payload types. Types only and no imports, because the web app compiles it too |

### Roles

Both kinds of PR share one foundation: the `prs` row, worktree, agent session, work queue, questions, instructions, pausing, blocking and cleanup. Only what differs is in `roles/`, behind the `Role` interface (`roles/role.ts`): hooks for the poll, the worktree sync, the run (prompt, tools, bookkeeping), the chat (what it sees, how an accepted card changes the open decisions), and the dashboard (group, summary, routes). Outside `roles/`, code asks `roleOf(pr)` and never compares `pr.role`.

| Path | Responsibility |
|------|----------------|
| `roles/role.ts`, `roles/index.ts` | The `Role` interface; the registry `roles` and `roleOf` |
| `roles/own.ts` | Role of my own PRs: poll hooks, run hooks, self-review, dashboard hooks |
| `roles/own-ingest.ts` | GitHub activity → `comments` rows + `work_items` |
| `roles/own-batch.ts` | Batch items (`openBatch`, `addConflict`), dashboard decisions, and the daemon-side GitHub writes of `closeBatch` (rebase, push, replies, resolve, checkbox) |
| `roles/own-ticket.ts` | Follow-up tickets: the tickets of a PR from its commits, and creating the tickets I approved (decision `ticket`, from the submit or an accepted chat card) |
| `roles/own-tools.ts` | MCP tools `mark_fixed`, `dismiss`, `propose`, `reply` |
| `roles/own-chat.ts` | `Role.chat` of my PRs: what a chat sees of the proposals, and how an accepted card decides them |
| `roles/review.ts` | Role of PRs I review: poll hooks, run hooks, `submitReview`, dashboard hooks, `Role.chat` (here because it builds on the role's `describe`) |
| `roles/review-tools.ts` | MCP tools `add_review_finding`, `set_review_verdict`, `draft_thread_reply` |

A new kind of PR is a new `Role` implementation registered in `roles/index.ts`, a `RoleName`, a table for its columns in `db.ts` (`ROLE_TABLES`), a prompt file and a component in `web/src/app/`. New behavior of one role goes into its module; behavior of every PR goes into the base.

### Other paths

| Path | Responsibility |
|------|----------------|
| `prompts/workflow.md` | System prompt of every agent session; `{{…}}` placeholders filled in `settings.ts` `fillPrompt` |
| `prompts/own.md`, `prompts/review.md` | The part of each role, appended to `workflow.md` (`workflowPrompt`); a session gets only its role's part |
| `prompts/chat.md` | System prompt of the chat about a PR, for both roles; the role's part comes with the `settle` tool (`Role.chat.help`) |
| `prompts/follow-up-tickets.md` | Takes the place of `{{FOLLOW_UP_TICKETS}}` in `own.md` only when `jira.url` is set |
| `prompts/autonomy.md`, `prompts/risk-classes.md` | Appended to the prompt of my own PRs only with the `autonomy` setting; the risk classes also go into the self-review prompt (setting `selfReviewPrompt`) |
| `web/src/app/` | Angular standalone components: `overview.ts` (the PR list, with `list-filters.ts` and `pr-list-item.ts`), `settings.ts` (with `setting-input.ts`), `transcript.ts`, `chat.ts` (the Chat tab, with `chat-activity.ts` for the tool calls of a turn); `pr-page.ts` is the frame of a PR page and `pr-header.ts` its header; `own-pr.ts` and `review-pr.ts` fill its tabs, with one card per item in `decision-card.ts` and `finding-card.ts`, and give the Overview its tiles and to-dos, computed by the pure functions in `own-overview.ts` and `review-overview.ts`; `done-list.ts` is the Done tab of my PRs; `own-entries.ts` holds the helpers of the decision list; `api.ts` re-exports the API types from `server/model.ts` |
| `web/src/app/components/` | Reusable components, used on several pages, tabs or by both roles: the Overview's `status-tiles.ts`, `needs-me.ts`, `summary-card.ts`, `work-list.ts`, `details-panel.ts`, plus `chat-input.ts` (the chat field: below the messages on the Chat tab, in the side column on the others), `item-head.ts`, `conversation.ts`, `code-excerpt.ts`, `ci.ts`, `thread-view.ts`, `choice-group.ts`, `submit-panel.ts`, `group-toggle.ts`, `markdown.ts` (every text of the agent or from GitHub, rendered with marked and cleaned with DOMPurify). A new reusable component goes here; a page, a role component or the content of one tab stays in `web/src/app/` |
| `nix/module.nix`, `nix/package.nix` | Home Manager module (systemd user service) and package |
| `test/` | `node:test` tests, one file per server module, plus `architecture.test.ts` |

## Database

`prs` holds what every PR has; `own_prs` and `review_prs` hold the columns of one role, one row per PR of that role. Read PRs through `db.pr`, `db.prs` or `db.prsWhere` (the view `pr_view` joins the three), write them through `db.insertPr` and `db.updatePr`, which put each column into its table and throw on a column of the other role.

The daemon migrates unattended on its first start. Before a migration that drops columns, write a copy with `VACUUM INTO` and test the migration against the old schema with sample rows.

## Flow

1. Poller: search → upsert `prs` → `Role.reconcile` (what I did on GitHub directly, such as a review) → `Role.polled`. For my own PRs, `ingest` adds `comments` rows (kinds in `CommentKind`) and enqueues a `work_items` row; for reviews, a `review` item is enqueued.
2. Runner: one queued kind set per PR → `preflight` (worktree, interactive session check, `Role.syncWorktree`) → `Role.runQueued` for work without the working session (push, self-review) → `query()` with the `pr` MCP server.
3. Agent: changes code, amends, reports via MCP tools. Comment states: `new → fixed | proposal | done`, `proposal → accepted | skipped` (dashboard), `accepted → fixed`.
4. With `autonomy`: before the push, `closeBatch` enqueues `self_review`; `selfReview` in `roles/own.ts` reviews the batch diff in a fresh read-only session (`readOnlySession` of the runner), and `pushAllowed` in `roles/own-batch.ts` lets the push through only after a passed review of exactly that HEAD.
5. Batch closes (quiet time elapsed, nothing open): `closeBatch` rebases, pushes with `--force-with-lease`, posts replies, resolves threads, sets comments `done`. With `autonomy`, `reportFinalReview` first writes the changes the agent decided alone into my open "Final review" comment (or a new one, when the box is ticked); `own_prs.final_review_id` keeps the open one, `polled` reads its box on every poll, and while it is open the PR is in "Needs me". A failed rebase becomes a `conflict` item and reopens the batch.

State machines and their meaning are documented next to the types in `server/model.ts`. Read them before changing a state transition.

## Debugging an agent report

When a dashboard message ("PR 63 reports: …") says a tool failed, a step was skipped or something was assumed, check it against the evidence before changing code. "PR 63" is the `prs.id` of the dashboard, not the GitHub number.

1. Find the PR and its runs in the live database (`$XDG_STATE_HOME/pr-manager/pr-manager.db`, default `~/.local/state/pr-manager`). The daemon is running, so open it read-only. The dev shell has no `sqlite3`; use `node:sqlite`: `node -e "const d=new (require('node:sqlite').DatabaseSync)(process.argv[1],{readOnly:true});console.log(d.prepare(process.argv[2]).all())" <db> "<sql>"`. Useful: `pr_view` by `id` (repo, number, worktree, `session_id`, `check_state`), `work_items` by `pr_id` (kind, state, error, times), `comments` by `pr_id`, and the `kv` key `deniedTools` (tool calls the runner denied).
2. Read the session transcript: `~/.claude/projects/<worktree path, every non-alphanumeric character replaced by ->/<session_id>.jsonl`. `grep` it for the error text to find the exact command and its full output; after a compaction, earlier context survives only in the summary ("This session is being continued").
3. Read the daemon log: `journalctl --user -u pr-manager`. Session stderr is prefixed with `[owner/repo#number]`, denied tools are logged as `denied tool for …`.
4. Reproduce the failing command yourself in the PR's worktree. If it fails the same way in an interactive shell, the cause is the host or the repository, not pr-manager: say so and leave the runner alone. Only a failure that needs the agent's environment (`agentEnv`, `DENY`, `allowedTools`, the service `PATH` from `systemctl --user show pr-manager -p Environment`) is a pr-manager bug. Agents tend to call every restriction "my sandbox"; that word is no diagnosis, the reproduction is.
5. Check what the agent assumed or left to CI against the check runs and job logs of the PR head on GitHub.
6. When investigating why a PR sits in "Needs me", read its open questions and follow-ups first, not only the tool error the agent repeats: the cause can be another one (skalos#5: an accepted suggestion contradicted ADR-065).
7. Judge the agent's reaction to the failure separately from its cause: a hand edit of generated files, `mark_fixed` on an unverified fix, or a guess presented as the cause are prompt problems (`prompts/*.md`, tool descriptions).

## Rules

- **Erasable TypeScript only** (`erasableSyntaxOnly`): no `enum`, `namespace`, parameter properties. Relative imports in `server/` and `test/` end in `.ts`; in `web/` they have no suffix, because its tsconfig does not allow `.ts` extensions.
- **Agents never get credentials.** Every GitHub write and every push lives in `roles/own-batch.ts`, `roles/review.ts` or `git.ts` and runs in the daemon; a follow-up ticket is created in `roles/own-ticket.ts`. Do not add network paths for agents; keep `agentEnv` and `DENY` in `runner.ts` intact. The additional MCP servers of `services.pr-manager.mcpServers` are the exception the user configures: agents may use every tool of them except the ticket-creating ones (`ticketDeny` in `session.ts`).
- **New setting:** add it to `DEFS` in `settings.ts`, add the key to the `settings` description in `nix/module.nix`, and mention it in the README configuration list.
- **New DB column:** add it to the `CREATE TABLE` of the table it belongs to (base or role), to `ADDED_COLUMNS` in `db.ts`, to the row interface in `model.ts`, and for a role table to its column list (`OWN_COLUMNS`, `REVIEW_COLUMNS`). The web app gets the type through `model.ts`.
- **Agent behavior:** change the prompt files (`workflow.md` for every session, `own.md` or `review.md` for one role), the MCP tool descriptions in `agent-tools.ts` and `roles/*-tools.ts`, or the per-run text in `Role.prompt`. The prompt speaks as the user ("I", "my PRs").
- **Data for agents:** shorten, mark or adapt it only at read time in the agent-facing tool (`get_pr`), never in the storage path (poller, `comments.body`): persisting it loses the full text, changes the dashboard and leaves old rows inconsistent.
- **Labels in agent-facing text:** a label the tool adds automatically stays neutral and says what the text is ("Bot status message"), with no triage hint such as "Usually no action needed", because a bot login such as `github-actions` can also post review threads with real findings.
- **Recipes in prompts:** use only commands the default agent permissions allow (Bash only via `git *`, `./gradlew *`, `pnpm *`, `nix develop *`; file writes via Write and Edit). Agents have no `rm`; clean temporary files with `git clean -f -- <files>`.
- **Language:** sessions load `settingSources: ['user', 'project']` (`server/runner.ts`), so a global user setting such as `language` overrides the role prompts. A prompt that must guarantee something says that it overrides user settings (the review summary on fntsoftware/skalos#3605 came out in German from an English prompt).
- **Dependencies:** ask first. The Agent SDK `0.3.N` must match `claude-code` `2.1.N` of the pinned nixpkgs. Use pnpm only. `pnpm-workspace.yaml` holds the supply-chain rules (`minimumReleaseAge` of 7 days, install scripts only for `allowBuilds`); do not loosen them without asking. After changing dependencies, update both `fetchPnpmDeps` `hash` values in `nix/package.nix`.
- **Tests:** pure functions and database transitions, `node:assert/strict`, `openDb(':memory:')` when a db is needed. No mocks of GitHub or the SDK; code that talks to them takes the fetched data as a parameter where it should be testable (`ingest`). `pnpm test:coverage` shows what the tests reach.
- **Web styles:** a rule that styles only one component's own template goes into that component's `styles`; `web/src/styles.css` keeps tokens, base elements, the shell layout and every class used by more than one component (`.card`, `.tag`, `.dcard*`, buttons). Component styles are scoped per compound selector, so they do not reach into child components or the page around them (use `:host` for the host element) and gain specificity over global rules: before moving a rule, check that no global rule that wins today (such as `button:hover:not(:disabled)`) loses.
- **PR page:** the status tiles show only states that change; `tone` is a required field of `Tile` (`web/src/app/pr-view.ts`), so the type check enforces it. A fact that stays the same for the PR, such as the author, goes into the Details panel (`components/details-panel.ts`).
- **Final-review tile** (`finalReviewTile` in `web/src/app/own-overview.ts`): own PRs get "Final review" with "Waiting for my tick" (tone `action`, links to the comment) or "Nothing to check" (tone `ok`). It shows only when `autonomy` is on or a final-review comment is still open, because an always visible tile is noise without `autonomy`; no count of items. pr-manager cannot tell a ticked comment from a missing one, so both show ok. The GitHub tile turns orange only through threads without a reply.
- **Radii:** use `--radius` (8px, containers) and `--radius-sm` (4px, controls) from `web/src/styles.css`, not literal radii.
- **NG0950:** in an Angular template, place a component whose `ng-template`s are read elsewhere before the sections that use them: required inputs are set when the component is processed, and earlier reads throw NG0950 (`web/src/app/pr-page.ts` carries the comment).
- **UI-neutral refactorings:** compare screenshots before and after pixel by pixel, including dark mode and in-app PR switching; typecheck and build missed the NG0950 runtime error.
- **Style:** match surrounding code; short JSDoc that explains why, not what. US English everywhere.

## Commits

- Conventional Commits, scope optional: `feat:`, `fix:`, `fix(module):`, `feat(web):`, `chore:`. Subject in plain language describing user-visible behavior.
- Personal repository: changes made in an interactive session are committed directly to `main`, without a pull request. Cards of the wiki todo agent still arrive as draft pull requests from their worktree.
- Linear history on `main`, no merge commits.
- "Commit, push and rebuild": commit on `main` (no Jira footer), push to `origin/main` (ask first), then run `pr-manager-rebuild`. A change that belongs into an existing commit is amended or squashed into it.
- Update README.md in the same commit when user-visible behavior changes.
