# pr-manager

A local daemon with a dashboard for my GitHub pull requests: the ones I authored and the ones where my review is requested. Every PR gets its own git worktree and one persistent ("sticky") Claude agent session, run through the Claude Agent SDK.

- **My PRs:** review comments and failed CI runs become work items.
  - The agent triages every comment into a decision but changes no code yet. A review comment is not authoritative: the agent judges each on its merits. Small fixes that are objectively right (a bug, a typo, a documented convention), answers and clarifying replies it pre-decides itself, and it declines a suggestion on its own only when the suggestion is objectively wrong. Anything bigger and every matter of opinion, such as naming, structure or style, however small, becomes an editable proposal for me; for a matter of opinion it lists the options with their pros and cons and recommends one. Open questions are asked on the dashboard too, including concrete problems the agent sees in a decision of mine before it implements it.
  - When nothing waits for me, the pre-decisions take effect right away and the agent applies them in one run. Otherwise the Decisions tab of the PR page lists every decision that is open, waits for its push or is with the agent: open ones expanded, pre-decided ones folded with an "Agent" tag. I can change a pre-decision; the tag then disappears.
  - I decide and answer, then submit all decisions at once, pre-decided ones included, like a GitHub review. Choosing a decision folds its card and moves to the next open one. Accept: the agent implements the proposal and the thread is resolved. Reject: no code change, a reply declines it and the thread is resolved. Reply: no code change, a reply only, and the thread stays open. Skip: nothing is posted and nothing is resolved. Ticket: a follow-up ticket is created, a reply names it and the thread is resolved.
  - Follow-up tickets (with `jira.url` set): a finding that is right but outside the scope of the PR, and an edge case so unlikely that it does not justify the work, always wait for me, with declining as one option. For a finding out of scope the agent can also suggest a follow-up ticket in Jira, after it searched for an existing one. Every review comment, conversation comment and review body offers the decision Ticket, whether the agent suggested one or not: its preview shows project, summary and description (English, Jira wiki markup), all editable. The project comes from the first `relates-to:` footer of the PR's commits; without one I fill it in. Submitting creates the task right away, linked with "relates to" to every ticket of those footers; the agent then replies in the language of the comment with the ticket's key, and the thread is resolved. A ticket that cannot be created keeps its item open with the error on the card and a desktop notification; nothing is retried on its own. A chat card can settle on a ticket too: accepting the card creates it. The Done tab links the ticket. Agents cannot create Jira tickets themselves: `jira_create_issue` and `jira_batch_create_issues` of every additional MCP server are denied.
  - The reply field of a proposal is optional. Text I type there is posted as is; left empty, the agent writes the reply after my decision, following the notes I leave in the proposal, and it carries the reply header.
  - When every item is fixed, rejected or skipped, the daemon rebases, pushes once with `--force-with-lease`, posts the replies and resolves the threads.
  - Every unchecked checklist line (`- [ ] ...`) in a comment is an item of its own, and a box checked on GitHub closes it. When the batch closes, the daemon checks off fixed lines. A comment of nothing but checklist lines gets no reply, because the checked box is the answer.
  - A PR with a checklist line that is not checked off yet, and a PR with my open final review, carries an "Open Tasks" tag in the list and on its page. A line the agent answered without checking its box (a declined suggestion) no longer counts once the batch is closed.
  - When someone other than the daemon pushes to the branch, for example me by hand, open proposals go back to the agent. It judges them against the new head: what the push settles becomes "Already done" with a reply that says so, and a question the push settles is withdrawn.
  - When GitHub reports merge conflicts, the agent rebases onto the base branch and resolves mechanical conflicts; the batch then pushes the result. A conflict that needs a decision becomes a proposal.
  - As soon as GitHub allows merging a PR by the repository's own rules, and nothing is open in pr-manager, it moves to the top section "Ready to merge". If it loses that state, for example through a new review or a failed required check, the daemon reads it again right away.
  - GitHub, not pr-manager's own bookkeeping, decides whether a thread still waits for me: a thread that is not resolved and whose last comment is someone else's keeps the PR in "Needs me" once pr-manager handles none of its items any more, for example after a Skip or after the agent dismissed it. The "Needs me" list of the PR page links these threads; answering or resolving them on GitHub clears them on the next poll.
  - A PR in "Waiting on others" shows since when it waits: its last activity on GitHub, or my last follow-up. When a PR of mine that is ready for review has had no activity for `waitingNudgeDays` active days (default 3), it moves to "Needs me" with a "Follow up" tag; after I nudge the reviewers, "Followed up" restarts the wait.
  - A batch pushed while the agent held commits is no dead end: the agent rebases its commits onto the pushed head like a merge conflict, and the PR is blocked only when that fails twice at the same commits.
- **Deciding on its own (opt-in):** with `autonomy` switched on, the agent decides more than small changes, and every push is reviewed first. Switched off, which is the default, nothing of this applies.
  - Every proposal that changes code carries a risk class (`local`: the small-change rubric; `contained`: a change of behavior inside the topic of the PR; `structural`: public API, schema, build, dependencies, security, files outside the topic), a confidence (high, medium, low) and a reason, all shown on the proposal. The daemon, not the agent, turns them into a decision: `local` is always the agent's, `contained` and `structural` from the confidence I set for each, and by default never. A proposal the agent marks as a matter of opinion always waits for me, whatever its class.
  - Failed CI runs that need more than a small fix and merge conflicts that need a decision take the same route. After the configured number of CI fix attempts a CI failure always waits for me. The agent marks a CI failure fixed only after the failing command passed in the worktree; when a command cannot run there, such as a code generator, it blocks the PR with the command and its error instead of writing the output by hand.
  - Before the agent asks me a question, it looks the facts up itself. With a defensible assumption it proposes the change, names the assumption, and repeats it in the reply to the reviewer. Only without one it asks.
  - When a batch is complete, a second agent session reviews its diff before the push: a fresh session without the working session's context, read-only, with no tests to run, and with its own prompt and model. It reports a verdict and its own risk class of the diff.
  - Findings it marks as fixable go back to the working agent once. Findings that need a decision, findings left after that round, a review that fails or reports nothing, and a diff it rates above what the agent may decide all put the PR under "Needs me", where I repeat the review, give an instruction, or push anyway.
  - A push with review changes the agent decided alone above `local` (classes `contained` and `structural`; not small changes, CI fixes or merge conflicts) is followed by a comment of mine on the PR: `* [ ] Final review by @<me>`, then one line per change with a link to the comment it answers, what changed, the agent's rating and reason, and the commit. As long as the box is open, later pushes add their lines to the same comment; once I have ticked it, the next such push opens a new one. The box is a task for me that the agent never gets as an item: while it is open, the PR stays under "Needs me" (a push that is up next still goes first), and the "Needs me" list and the "Final review" tile of the PR page link the comment. Ticking it on GitHub is enough; the next poll reads it. A comment deleted on GitHub counts as done. A batch is reviewed before its push either way, and nothing waits out a time window.
  - Items that wait for me wait without a deadline; nothing is decided because I did not answer.
- **PRs I review:** the agent writes one review draft with findings and a suggested verdict. I edit and submit it, and can skip single findings or the review body.
  - A review body is written only when the review guidelines ask for one. The default guidelines ask for it only when work spans several findings, listed as task lines.
  - New commits after a submitted review mark it as out of date; they start no new review.
  - So that nobody merges while my review is open, the daemon posts a comment of mine with the task line `* [ ] Review in progress` once a review draft or a question of the agent waits for me. Below it, the comment lists the findings of the draft I am checking, each as `path:line` with the one-line summary the agent writes for it, and follows the draft as it changes. It ticks the box and drops the list when I submitted the review, from the dashboard or on GitHub, and answered every question, and unticks it when the next draft or question waits. A task-list check such as `task-list-completed` then blocks the merge, and the PR list shows the review with a Blocked tag while the box is open. This is the one thing the daemon writes on a PR I review without my submit; the setting `reviewInProgressTask` (on by default) switches it off. The task does not turn the build red here: a failing ignored check counts only while another task line on the PR is open.
  - Ignoring a review only switches its automation off: no agent runs, no notifications, no automatic re-review, and my "Review in progress" comment is deleted, not ticked. It moves to the "Ignored" section and otherwise stays a PR like any other: it keeps its worktree and agent session until it closes, and when I stop ignoring it, the agent continues in its session.
  - A new review runs on demand ("Review again"), or automatically when my review is re-requested. While a request is unanswered and my draft is not submitted, every push writes the draft again for the new head.
  - A follow-up review does not look at the new commits alone. It first judges every point of mine that is still open against the new head: my unresolved threads, the points in my earlier review bodies, and an unsent draft. A point the code settles gets a reply naming the commit, and its thread is resolved when I submit the review; a point settled in part is closed and replaced by a finding for what remains. Only code settles a point, not a reply.
  - A thread holds one reply draft: a later one replaces it. The draft shows each reply below the thread it answers, with the code the thread is about, and lists my open threads that got no reply, so I see what the agent left as it is. A thread that stays open on GitHub without my reply after pr-manager stopped handling it (for example one I skipped) keeps the PR in "Needs me"; I can answer or resolve it on GitHub, or hand it back to the agent with "Hand back" on the PR page, which opens its items again like new comments.
- **Follow-ups:** when the agent leaves me something to do or check that it could not, such as an assumption it did not verify, a change it could not test, or a step in another repository, it reports a follow-up besides saying so in its GitHub reply. A follow-up has a severity: `action` (I have to do or check something) keeps the PR in "Needs me" and shows in the "Needs me" list of its page until I tick it off; `info` (something I should know, nothing left to do) is a muted note on the PR page only and does not change the PR's group. Neither holds a push back.
- **Chat:** every PR page that is not closed has one field for the agent: below the messages on the Chat tab, in the side column on every other tab. What I type there goes to the Chat tab: a read-only chat about the PR, forked from the agent's working session when there is one, so it knows what the agent did and why. It reads the code, the diff and the current comments, sees everything the dashboard shows of the PR (its status, such as a self-review that did not pass, every comment with its decision, the questions, the agent's notes and the latest runs with their errors), may use my skills (such as `grilling`) and pages linked in comments, and changes nothing; it runs beside the queue and does not wait for a session slot. While it answers, its tool calls show as one group with the state of each call and a clock, the latest three open and the earlier ones folded, and the field below offers Stop; once it has answered, the group folds into one line ("Read 3 files, searched once · 38 s") that opens the list. As soon as we agree, it shows a card: always an instruction for the agent, and the changes to the open decisions we settled. On my PRs those are proposals, decided as if I had submitted them, with the reply we agreed on as the basis of the agent's reply to the reviewer; on reviews they are changed or dropped entries of the draft and the verdict, while new findings come from the agent. Accepting the card applies the changes, sends the instruction (the agent takes it up when it is next in line) and ends the chat; discarding it lets the chat go on. A card whose entries were decided or edited meanwhile is not applied in part: the chat settles anew. "End chat" deletes the chat, and so does the cleanup of the PR.
- **Instructions:** an instruction from an accepted chat card becomes an accepted item for the agent, and on my PRs it joins the open batch. On a PR I review, findings, a verdict or thread replies the agent writes for an instruction become a review draft I can submit. On my own PRs I can also write the instruction on GitHub as a comment of mine that starts with `pr-manager:` (any case; a leading `@` is allowed, but the plain form mentions nobody). As a conversation comment or review body it is an instruction like one from the dashboard, without a reply on GitHub; as a post in a review thread it is my accepted decision on that thread, with the text after the prefix as the version to implement, so the agent replies in the thread and the thread is resolved as usual. A comment of that kind written before pr-manager first saw the PR is kept as done and does not run, except in a thread.
- **Dashboard:** one page with the PR list on the left and the selected PR on the right. A PR page opens on an Overview tab: status tiles (build, decisions or review, push, GitHub, final review with `autonomy`, agent), each with an icon for its state: green check when done, orange exclamation mark with a tinted tile when it waits for me, blue clock when it waits for others (a pulsing dot while something runs), red cross with a tinted tile when it failed, gray dash when inactive; a "Needs me" list with every to-do and its button, the agent's summary, and for my PRs the latest activity. Beside it a Details panel shows author, branch, head commit, worktree and agent session, and for my PRs what waits for the push and the self-review. My PRs have the tabs Decisions and Done; Done lists finished items by day, folded, each with how it ended (Accepted, Rejected, Replied, Skipped, Ticket, Fixed, Answered) and its conversation. Reviews have the tab Review draft. Chat, Activity and Agent transcript exist for both, and the chat field is on every tab. Each list entry shows the build status (green check, pulsing yellow dot, red cross; see "Build status" below) and one line on what happens next; every section folds. A blocked PR sits in "Needs me" with a red "Blocked" tag; a review whose "Review in progress" box is open carries the same tag, in whatever section it sits. The browser tab icon carries a red badge with the number of PRs in "Needs me"; from ten on, the badge shows no number. Texts of the agent and from GitHub (comments, notes, replies, questions, the summary, the transcript) render from Markdown, cleaned of unsafe HTML; links open in a new tab. Comments and findings on a file line show the surrounding code from the worktree, highlighted with Shiki for Kotlin, TypeScript, JavaScript, JSON, XML, YAML, Java, AsciiDoc, Markdown, Nix and shell scripts. `J` and `K` move through the list, `/` focuses the search, and in the chat field Enter sends the message while Shift+Enter starts a new line.
- **Quick filters:** the PR list filters by role (all, mine, reviews), by failing CI, hides drafts, and searches title, repo, number and author. The filters are remembered per browser; the search is not.
- **Notifications:** a desktop notification appears when I am needed: a decision or question waits, a review draft is ready, a PR is blocked, or something failed.

## How it works

- **Poller:** every 2 minutes, Monday to Friday, 07:00 to 18:00, it runs three GitHub searches: `author:@me`, `review-requested:@me` (including team requests) and `reviewed-by:@me`. Known PRs are also looked up by URL. The third search keeps PRs I reviewed directly on GitHub: such a review counts as my submitted review, so the PR stays after its request is gone, and new commits or answers in my threads mark the review out of date. Only changed PRs get a detail fetch, and only new activity starts an agent.
- **Build status:** one rule for my PRs and reviews, computed from the single checks of the head commit; required and optional checks count the same. Ignored checks (default `task-list-completed`) are checks that may never finish: they do not hold the build back while they run, but count when they fail.
  - Green: every check that is not ignored passed (success, skipped or neutral), no check failed, and at least the minimum number of them succeeded (default 1, adjustable per repository), so that a skipped bot check alone, or a few quick checks right after a push, are no build. Reviews start only on a green build.
  - No build: no check apart from ignored ones ran, or only skipped and neutral ones, for example on a branch with conflicts or a bot PR whose workflows do not run. A review that still has no build 30 minutes after the push no longer waits silently: it moves to "Needs me" with a "No build" tag, and I start it with "Review without build" or ignore the PR. A new head clears that choice.
  - Failed: a check failed and every check that is not ignored is complete; cancelled checks count as complete. On my PRs this becomes CI work. The agent gets the log of the step that failed, up to its last 200 lines, not the end of the job log, which is mostly cleanup of later steps.
  - Running: anything else, including too few successful checks, and cancelled or stale checks without a failure.
- **Runner:** one session at a time by default, so builds and tests never collide; never two on the same PR.
  - Each PR's session is resumed by its stored id, with the worktree as working directory.
  - Before a run, the daemon fetches and checks the worktree. A PR is blocked when the worktree has changes it did not make, when an interactive Claude session works in it, or when someone pushed during an open batch that would lose agent work.
  - A run interrupted by a restart is queued again, and the session is told to check its unfinished changes.
- **No credentials for agents:** sessions get no GitHub or Jira token, no SSH agent, no credential helper and an empty gh config. Pushing, posting and resolving are daemon actions that run only when a batch closes. The default allowlist permits `WebFetch`, so an agent can read a page linked in a comment, such as documentation; `curl` and `wget` stay denied.
- **Tool allowlist:** the allowlist is part of the agent prompt, together with the rule that every command of a Bash call must match it, so no pipes, chains or `cd`. Denied calls appear in the transcript and on the settings page, each with a suggested allow rule.
- **Skills:** sessions load my user skills and the repository's skills and may invoke them. How to run a project's tools in its Nix dev shell is left to the `nix-develop-tools` skill from `fntsoftware/ai-hub` (`npx skills add fntsoftware/ai-hub --skill nix-develop-tools -g`); the default allowlist permits `nix develop *` for it.
- **Cleanup:** merged PRs, review requests withdrawn before I reviewed, and closed reviews have their worktree and agent session removed automatically, unless the worktree holds uncommitted or unpushed work or an interactive session. Uncommitted changes and an interactive session block the cleanup; commits that were never pushed do not: the worktree is kept, and the PR stays in "Closed" with a note until the commits are gone. My own closed PRs keep their worktree until I remove it on the dashboard.

Worktrees live at `~/SC/github/<org>/<repo>.worktrees/<branch-with-dash>`. Clones are created at `~/SC/github/<org>/<repo>` when missing.

## Configuration

Settings come in two kinds:

- **Home Manager only:** `port`, `checkoutRoot`, `worktreeDir`, `stateDir`, `extraPackages`, `tokenAttributes`, `jira.url` and `jira.tokenAttributes` (the Secret Service entry of the Jira personal access token; follow-up tickets are off while `jira.url` is null). The daemon needs these before it starts, or changing them would move files.
- **Database:** the state lives in `pr-manager.db` in `stateDir`. The version that keeps the columns of my own PRs and of reviews in tables of their own migrates an older database on its first start and keeps a copy next to it as `pr-manager.db.before-role-tables`. Going back to an older version needs that copy.
- **Behavior settings:** set defaults with `services.pr-manager.settings`, and change them at runtime on the dashboard's settings page (<http://127.0.0.1:8020/settings>). A change there overrides the Home Manager value until you press Reset.
  - Polling: interval, active days and hours.
  - Scope: the three search queries, excluded repositories.
  - Build: ignored checks, minimum successful checks, globally and per repository.
  - Reviews: wait for a green build, automatic follow-up, review guidelines.
  - My PRs: the small-change rubric, CI fix attempts, batch quiet time, the follow-up threshold, thread resolving, reply header, auto-removal of merged worktrees.
  - Autonomy: the opt-in switch, the confidence from which the agent decides contained and structural changes, additional guidance appended to the risk classes, the prompt and the model of the self-review.
  - Agent: allowed tools, parallel sessions, model, turn and budget limits.
  - Notifications: which events notify.

```nix
services.pr-manager = {
  enable = true;
  extraPackages = [ pkgs.pnpm ];
  settings = {
    pollIntervalMinutes = 5;
    reviewQuery = "is:pr is:open archived:false user-review-requested:@me";
    excludedRepos = [ "fntsoftware/some-repo" ];
  };
};
```

Agents can use additional MCP servers, for example Jira and Confluence, through `services.pr-manager.mcpServers`. Every tool of these servers is allowed, except the tools that create Jira tickets (`jira_create_issue`, `jira_batch_create_issues`): follow-up tickets are created by the daemon after I approved their preview. This option exists only in Home Manager, because each server starts a program.

Personal preferences belong into the settings, not into the repository: the defaults describe a daemon that decides nothing beyond small changes, and everything above is switched on per user. For example:

```nix
services.pr-manager.settings = {
  autonomy = true;
  autonomyContained = "medium";
  decisionNotes = "Never change database migrations without me.";
};
```

Some things stay fixed on purpose:
- Agents never get GitHub credentials.
- Pushing, `gh`, `curl` and `wget` are denied even if the allowlist permits them.
- The dashboard binds to 127.0.0.1 only.

## Taking over a PR manually

Pause the agent before working in a worktree yourself:

```sh
pr-manager pause            # inside the worktree
pr-manager resume
```

The dashboard has the same buttons. An interactive Claude session in a worktree blocks the agent anyway, as a safety net.

## Setup (Home Manager)

```nix
# flake input
inputs.pr-manager.url = "github:daniel-leib-fnt/pr-manager";

# Home Manager module
{ inputs, ... }: {
  imports = [ inputs.pr-manager.homeManagerModules.default ];
  services.pr-manager.enable = true;
}
```

The service reads the Claude OAuth token from the Secret Service. Create it once with `claude setup-token`, then store it with the attribute `service=pr-manager`, for example in KeePassXC. GitHub access uses `gh auth token`.

The dashboard runs at <http://127.0.0.1:8020>. Logs go to `journalctl --user -u pr-manager`.

## Development

```sh
nix develop
pnpm install                        # server and web, one pnpm workspace
pnpm check && pnpm test
pnpm --filter web exec ng build
pnpm start                          # daemon on :8020, serves web/dist
pnpm --filter web exec ng serve     # UI dev server on :4200, proxies /api
```

Dependencies are managed with pnpm only; npm refuses to install. `pnpm-workspace.yaml` protects against malicious package releases: pnpm installs no version younger than 7 days (`minimumReleaseAge`), and runs install scripts only for the packages listed under `allowBuilds` (`strictDepBuilds`). It also leaves out the SDK's bundled native binaries, because the daemon uses the Nix `claude-code` and fetchPnpmDeps would otherwise download them for every platform.

The Agent SDK version must match the `claude-code` version of the pinned nixpkgs: SDK `0.3.N` belongs to `claude-code` `2.1.N`. After changing dependencies, update both `hash` values of `fetchPnpmDeps` in `nix/package.nix`.

The server is TypeScript run directly by Node through type stripping, so there is no build step. Only erasable syntax is allowed.

Architecture, file map and conventions for coding agents are in [AGENTS.md](AGENTS.md).
