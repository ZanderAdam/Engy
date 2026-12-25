import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppState } from '../trpc/context';
import { isOriginAllowed } from '../lib/network-config';
import { authenticateGameToken } from './tokens';
import { BadReport, parseReport } from './report';
import { acceptFeedback } from './delivery';

const GAME_TOKEN_HEADER = 'x-engy-game-token';
const MAX_BODY_BYTES = 25 * 1024 * 1024;

export function isGameFeedbackPath(pathname: string): boolean {
  return pathname === '/game-feedback';
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// The rest of the body is drained, not cut off, so a client that is still
// sending can read the 413.
function refuseTooLarge(req: IncomingMessage, res: ServerResponse): void {
  res.setHeader('Connection', 'close');
  sendJson(res, 413, { error: `The body is larger than ${MAX_BODY_BYTES / 1024 / 1024} MB` });
  req.removeAllListeners('data');
  req.removeAllListeners('end');
  req.resume();
}

function readReportBody(
  req: IncomingMessage,
  res: ServerResponse,
  onBody: (body: string) => void,
): void {
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) {
    refuseTooLarge(req, res);
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) refuseTooLarge(req, res);
    else chunks.push(chunk);
  });
  req.on('end', () => onBody(Buffer.concat(chunks).toString('utf-8')));
}

export function handleGameFeedbackRequest(
  state: AppState,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  if (req.method !== 'GET' && req.method !== 'POST') {
    sendJson(res, 405, { error: 'Use GET or POST' });
    return;
  }
  const fetchSite = req.headers['sec-fetch-site'] as string | undefined;
  if (!isOriginAllowed(req.headers.origin, req.headers.host, fetchSite)) {
    sendJson(res, 403, { error: 'Requests from other web pages are not accepted' });
    return;
  }
  const token = req.headers[GAME_TOKEN_HEADER];
  const game = authenticateGameToken(typeof token === 'string' ? token : undefined);
  if (!game) {
    sendJson(res, 401, {
      error: `Missing, wrong or revoked game token in the ${GAME_TOKEN_HEADER} header`,
    });
    return;
  }
  if (req.method === 'GET') {
    sendJson(res, 200, { project: game.project.name });
    return;
  }
  readReportBody(req, res, (body) => {
    try {
      sendJson(res, 200, acceptFeedback(state, game, parseReport(body)));
    } catch (err) {
      if (err instanceof BadReport) {
        sendJson(res, 400, { error: err.message });
        return;
      }
      console.error('[game-feedback] Could not save feedback:', err);
      sendJson(res, 500, { error: `Engy could not save the feedback: ${(err as Error).message}` });
    }
  });
}
