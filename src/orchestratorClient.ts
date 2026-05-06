import WebSocket from 'ws';
import type {
  ChatStreamEvent,
  CreateSessionRequest,
  CreateSessionResponse,
  ErrorBody,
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

interface V4Envelope<TPayload = unknown> {
  type: string;
  correlationId: string;
  payload?: TPayload;
  error?: ErrorBody;
}

interface PendingRequest {
  successType: string;
  resolve: (payload: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveTurn {
  correlationId: string;
  onEvent: (event: ChatStreamEvent) => void;
  resolve: () => void;
  reject: (error: Error) => void;
  abortSignal: AbortSignal;
  onAbort: () => void;
}

export class OrchestratorClient {
  private ws?: WebSocket;
  private connecting?: Promise<WebSocket>;
  private readonly pending = new Map<string, PendingRequest>();
  private activeTurn?: ActiveTurn;

  constructor(
    private readonly cfg: AgentConfig,
    private readonly clientVersion: string,
  ) {}

  async createSession(correlationId: string): Promise<string> {
    const request: CreateSessionRequest = {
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

    const payload = await this.requestResponse<CreateSessionResponse['data']>(
      'session.create',
      'session.created',
      correlationId,
      { request },
    );

    if (!payload.sessionId) {
      throw new OrchestratorError('Create session response did not include sessionId');
    }

    return payload.sessionId;
  }

  async streamTurn(options: StreamTurnOptions): Promise<void> {
    if (this.activeTurn) {
      throw new OrchestratorError('A turn is already active', 'conflict', false);
    }

    const submit: SubmitTurnStreamMessage = {
      type: 'turn.submit',
      correlationId: options.correlationId,
      payload: {
        sessionId: options.sessionId,
        request: this.submitTurnRequest(options.clientTurnId, options.parts),
      },
    };

    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        this.send({ type: 'cancel', correlationId: options.correlationId });
        this.finishActiveTurn(
          new OrchestratorError('Turn stopped by user', 'client_stopped', false),
        );
      };

      this.activeTurn = {
        correlationId: options.correlationId,
        onEvent: options.onEvent,
        resolve,
        reject,
        abortSignal: options.abortSignal,
        onAbort,
      };
      options.abortSignal.addEventListener('abort', onAbort, { once: true });

      this.send(submit);
    });
  }

  private requestResponse<TPayload>(
    type: string,
    successType: string,
    correlationId: string,
    payload: Record<string, unknown>,
  ): Promise<TPayload> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(correlationId);
        reject(new OrchestratorError(`${type} timed out`, 'timeout', true));
      }, this.cfg.requestTimeoutMs);

      this.pending.set(correlationId, {
        successType,
        resolve: (value) => resolve(value as TPayload),
        reject,
        timer,
      });

      this.send({ type, correlationId, payload });
    });
  }

  private async socket(): Promise<WebSocket> {
    if (this.ws?.readyState === WebSocket.OPEN) return this.ws;
    if (this.connecting) return this.connecting;

    this.connecting = new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl(), {
        headers: {
          Authorization: `Bearer ${this.cfg.bearerToken}`,
        },
      });

      ws.on('open', () => {
        this.ws = ws;
        resolve(ws);
      });

      ws.on('message', (raw) => {
        this.handleMessage(raw);
      });

      ws.on('error', (err) => {
        reject(err);
        this.failAll(new OrchestratorError(err.message));
      });

      ws.on('close', () => {
        if (this.ws === ws) this.ws = undefined;
        this.failAll(
          new OrchestratorError('Orchestrator WebSocket closed', 'transport_error', true),
        );
      });
    }).finally(() => {
      this.connecting = undefined;
    });

    return this.connecting;
  }

  private send(envelope: V4Envelope): void {
    void this.socket()
      .then((ws) => {
        ws.send(JSON.stringify(envelope));
      })
      .catch((error) => {
        this.failAll(error instanceof Error ? error : new Error(String(error)));
      });
  }

  private handleMessage(raw: WebSocket.RawData): void {
    let envelope: V4Envelope;
    try {
      envelope = JSON.parse(rawToString(raw)) as V4Envelope;
    } catch {
      this.failAll(new OrchestratorError('Orchestrator sent invalid JSON'));
      return;
    }

    const pending = this.pending.get(envelope.correlationId);
    if (pending) {
      if (envelope.type === 'error') {
        clearTimeout(pending.timer);
        this.pending.delete(envelope.correlationId);
        pending.reject(this.errorFromEnvelope(envelope));
        return;
      }
      if (envelope.type === pending.successType) {
        clearTimeout(pending.timer);
        this.pending.delete(envelope.correlationId);
        pending.resolve(envelope.payload);
        return;
      }
    }

    const active = this.activeTurn;
    if (!active || active.correlationId !== envelope.correlationId) return;

    if (envelope.type === 'error') {
      this.finishActiveTurn(this.errorFromEnvelope(envelope));
      return;
    }

    const event = envelope as ChatStreamEvent;
    active.onEvent(event);

    if (event.type === 'turn.done') {
      this.finishActiveTurn();
    }
  }

  private finishActiveTurn(error?: Error): void {
    const active = this.activeTurn;
    if (!active) return;
    this.activeTurn = undefined;
    active.abortSignal.removeEventListener('abort', active.onAbort);
    if (error) active.reject(error);
    else active.resolve();
  }

  private failAll(error: Error): void {
    for (const [correlationId, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(correlationId);
      pending.reject(error);
    }
    this.finishActiveTurn(error);
  }

  private errorFromEnvelope(envelope: V4Envelope): OrchestratorError {
    return new OrchestratorError(
      envelope.error?.message ?? 'Orchestrator request failed',
      envelope.error?.code,
      envelope.error?.retryable,
    );
  }

  private requestContext(): RequestContext {
    return {
      callerService: 'swirlock-coding-agent',
      priority: 'interactive',
      requestedAt: new Date().toISOString(),
      timeoutMs: this.cfg.requestTimeoutMs,
    };
  }

  private submitTurnRequest(
    clientTurnId: string,
    parts: InputPart[],
  ): SubmitTurnRequest {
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

  private wsUrl(): string {
    const url = new URL(this.cfg.orchestratorBaseUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = '/v4/chat';
    url.searchParams.set('token', this.cfg.bearerToken);
    return url.toString();
  }
}

function rawToString(raw: WebSocket.RawData): string {
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8');
  return Buffer.from(raw).toString('utf8');
}
