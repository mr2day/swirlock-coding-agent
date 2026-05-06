import WebSocket from 'ws';
import type {
  ChatStreamEvent,
  CreateSessionRequest,
  CreateSessionResponse,
  ErrorEnvelope,
  InputPart,
  RequestContext,
  SubmitTurnRequest,
  SubmitTurnStreamMessage,
} from './contracts';
import type { AgentConfig } from './config';

export class OrchestratorError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'OrchestratorError';
  }
}

export interface StreamTurnOptions {
  sessionId: string;
  correlationId: string;
  clientTurnId: string;
  parts: InputPart[];
  abortSignal: AbortSignal;
  onEvent: (event: ChatStreamEvent) => void;
}

export class OrchestratorClient {
  constructor(
    private readonly cfg: AgentConfig,
    private readonly clientVersion: string,
  ) {}

  async createSession(correlationId: string): Promise<string> {
    const body: CreateSessionRequest = {
      requestContext: this.requestContext(),
      participant: {
        userId: this.cfg.userId,
        displayName: this.cfg.displayName,
      },
      app: {
        appId: this.cfg.appId,
        ...(this.cfg.personaId ? { personaId: this.cfg.personaId } : {}),
      },
      client: {
        channel: 'vscode',
        clientVersion: this.clientVersion,
      },
    };

    const response = await fetch(
      `${this.cfg.orchestratorBaseUrl}/v2/chat/sessions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.cfg.bearerToken}`,
          'Content-Type': 'application/json',
          'x-correlation-id': correlationId,
          'x-idempotency-key': randomId(),
        },
        body: JSON.stringify(body),
      },
    );

    const parsed = (await safeJson(response)) as
      | CreateSessionResponse
      | ErrorEnvelope
      | undefined;

    if (!response.ok) {
      const err = parsed && 'error' in parsed ? parsed.error : undefined;
      throw new OrchestratorError(
        err?.message ?? `Create session failed with HTTP ${response.status}`,
        err?.code,
        err?.retryable,
      );
    }

    if (!parsed || !('data' in parsed) || !parsed.data.sessionId) {
      throw new OrchestratorError('Create session response did not include sessionId');
    }

    return parsed.data.sessionId;
  }

  async streamTurn(options: StreamTurnOptions): Promise<void> {
    const wsUrl = this.buildStreamUrl(options.sessionId);
    const submit: SubmitTurnStreamMessage = {
      type: 'submit_turn',
      correlationId: options.correlationId,
      request: this.submitTurnRequest(options.clientTurnId, options.parts),
    };

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let aborted = options.abortSignal.aborted;
      const ws = new WebSocket(wsUrl, {
        headers: {
          'x-correlation-id': options.correlationId,
        },
      });

      const settle = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        options.abortSignal.removeEventListener('abort', onAbort);
        fn();
      };

      const fail = (err: Error): void => {
        settle(() => {
          tryClose(ws);
          reject(err);
        });
      };

      const onAbort = (): void => {
        aborted = true;
        fail(new OrchestratorError('Turn stopped by user', 'client_stopped', false));
      };

      options.abortSignal.addEventListener('abort', onAbort, { once: true });

      ws.on('open', () => {
        ws.send(JSON.stringify(submit));
      });

      ws.on('message', (raw) => {
        let event: ChatStreamEvent;
        try {
          event = JSON.parse(rawToString(raw)) as ChatStreamEvent;
        } catch {
          fail(new OrchestratorError('Orchestrator sent invalid JSON'));
          return;
        }

        if (event.type === 'error') {
          fail(
            new OrchestratorError(
              event.error.message,
              event.error.code,
              event.error.retryable,
            ),
          );
          return;
        }

        options.onEvent(event);

        if (event.type === 'done') {
          settle(() => {
            tryClose(ws);
            resolve();
          });
        }
      });

      ws.on('error', (err) => {
        fail(new OrchestratorError(err.message));
      });

      ws.on('close', () => {
        if (settled) return;
        if (aborted) {
          fail(new OrchestratorError('Turn stopped by user', 'client_stopped', false));
          return;
        }
        fail(new OrchestratorError('Orchestrator WebSocket closed before done'));
      });
    });
  }

  private requestContext(): RequestContext {
    return {
      callerService: 'swirlock-coding-agent',
      priority: 'interactive',
      requestedAt: new Date().toISOString(),
      timeoutMs: this.cfg.requestTimeoutMs,
    };
  }

  private submitTurnRequest(clientTurnId: string, parts: InputPart[]): SubmitTurnRequest {
    return {
      requestContext: this.requestContext(),
      clientTurnId,
      message: {
        parts,
        occurredAt: new Date().toISOString(),
      },
      options: {
        includeDiagnostics: this.cfg.includeDiagnostics,
        thinking: this.cfg.thinking,
      },
    };
  }

  private buildStreamUrl(sessionId: string): string {
    const url = new URL(this.cfg.orchestratorBaseUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = `/v2/chat/sessions/${encodeURIComponent(sessionId)}/turns/stream`;
    url.searchParams.set('token', this.cfg.bearerToken);
    return url.toString();
  }
}

async function safeJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function rawToString(raw: WebSocket.RawData): string {
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8');
  return Buffer.from(raw).toString('utf8');
}

function tryClose(ws: WebSocket): void {
  try {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  } catch {
    // Ignore close failures.
  }
}

function randomId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}
