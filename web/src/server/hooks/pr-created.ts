import { resolveRepoFullName } from '../github/repo-identity';
import { isPrNumber, parseGithubPrUrl } from '../tasks/session-prs';
import { linkSessionPr } from '../tasks/sessions';
import { terminalSessionKey } from '../ws/terminal-session-history';
import { resolveTrackedDir } from './cwd';
import type { HookHandler } from './types';

export const PR_CREATED_EVENT = 'PrCreated';

export const handlePrCreated: HookHandler = (payload, meta, state, sessionId) => {
  const sessionKey = terminalSessionKey(sessionId, meta);

  if (payload.url !== undefined) {
    const pr = typeof payload.url === 'string' ? parseGithubPrUrl(payload.url) : null;
    if (pr) linkSessionPr(sessionKey, pr);
    return;
  }

  const number = payload.number;
  if (!isPrNumber(number)) return;
  resolveRepoFullName(state, resolveTrackedDir(meta))
    .then((repoFullName) => {
      if (repoFullName) linkSessionPr(sessionKey, { repoFullName, number });
    })
    .catch((err: unknown) => {
      console.warn(`[hooks] Could not record PR #${number}:`, err);
    });
};
