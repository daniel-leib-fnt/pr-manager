import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Options, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { config } from './config.ts';
import type { Pr } from './model.ts';
import { prName } from './prs.ts';
import { setting } from './settings.ts';

// What every agent session gets, whoever starts it: the runner for work, the chat for my questions.

/** Defense in depth; the real guard is that the session has no credentials (see agentEnv). */
export const DENY = ['Bash(git push *)', 'Bash(git push)', 'Bash(gh *)', 'Bash(gh)', 'Bash(curl *)', 'Bash(wget *)'];

/** A read-only session only reads: the files, and git's view of the changes. */
export const READ_TOOLS = ['Read', 'Glob', 'Grep', 'Bash(git diff *)', 'Bash(git log *)', 'Bash(git show *)', 'Bash(git range-diff *)'];
export const READ_DENY = [...DENY, 'Bash(git diff *--output*)', 'Bash(git log *--output*)', 'Bash(git show *--output*)'];

export const FILE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];

/**
 * Tools of an additional MCP server that create Jira tickets: a follow-up ticket is created by the daemon, after I
 * approved its preview, so that exactly the preview is created.
 */
const TICKET_TOOLS = ['jira_create_issue', 'jira_batch_create_issues'];
export const ticketDeny = (servers: string[]) => servers.flatMap((s) => TICKET_TOOLS.map((t) => `mcp__${s}__${t}`));

/** Environment of agent sessions: no GitHub or Jira token, no SSH, no credential helper. */
export function agentEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'SSH_AUTH_SOCK', 'PR_MANAGER_JIRA_TOKEN']) delete env[k];
  const emptyGh = join(config.stateDir, 'no-gh-config');
  mkdirSync(emptyGh, { recursive: true });
  return {
    ...env,
    PR_MANAGER: '1',
    GH_CONFIG_DIR: emptyGh,
    GIT_SSH_COMMAND: 'false',
    GIT_ASKPASS: 'false',
    SSH_ASKPASS: 'false',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
  };
}

/** What every session gets, whatever it is for. */
export const sessionOptions = (pr: Pr, path: string, label: string, abortController: AbortController): Options => ({
  cwd: path,
  abortController,
  pathToClaudeCodeExecutable: config.claudePath,
  settingSources: ['user', 'project'],
  strictMcpConfig: true,
  env: agentEnv(),
  maxTurns: setting('maxTurns'),
  maxBudgetUsd: setting('maxBudgetUsd'),
  stderr: (d) => process.stderr.write(`[${prName(pr)}${label}] ${d}`),
});

export const sessionError = (label: string, result: SDKResultMessage | undefined) => {
  if (!result) return `The ${label} ended without a result.`;
  if (result.subtype !== 'success' || result.is_error)
    return `The ${label} ended with ${result.subtype}${'result' in result ? `: ${result.result}` : ''}`;
  return undefined;
};
