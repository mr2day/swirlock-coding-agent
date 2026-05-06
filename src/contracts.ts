export type InputPart =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      imageUrl?: string;
      imageBase64?: string;
      mimeType?: string;
    };

export interface RequestContext {
  callerService: string;
  priority: 'interactive' | 'background' | 'maintenance';
  requestedAt: string;
  timeoutMs?: number;
  debug?: boolean;
}

export interface CreateSessionRequest {
  requestContext: RequestContext;
  participant: {
    userId: string;
    displayName?: string;
  };
  app: {
    appId: string;
    personaId?: string;
  };
  client?: {
    channel?: string;
    clientVersion?: string;
  };
}

export interface CreateSessionResponse {
  data: {
    sessionId: string;
    createdAt: string;
    status: 'active';
  };
}

export interface SubmitTurnRequest {
  requestContext: RequestContext;
  clientTurnId?: string;
  message: {
    parts: InputPart[];
    occurredAt: string;
  };
  options?: {
    maxOutputTokens?: number;
    includeDiagnostics?: boolean;
    thinking?: boolean;
  };
}

export interface SubmitTurnStreamMessage {
  type: 'turn.submit';
  correlationId: string;
  payload: {
    sessionId: string;
    request: SubmitTurnRequest;
  };
}

export interface ApiMeta {
  requestId: string;
  correlationId: string;
  apiVersion: string;
  servedAt: string;
}

export interface ErrorBody {
  code: string;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

export type RetrievalStreamEvent = {
  type: string;
  sequence: number;
  occurredAt: string;
  data: Record<string, unknown>;
};

export type ChatStreamEvent =
  | {
      type: 'turn.accepted' | 'turn.classifying' | 'turn.started';
      correlationId: string;
      payload: Record<string, never>;
    }
  | {
      type: 'turn.queued';
      correlationId: string;
      payload: {
        position: number;
        requestsAhead: number;
        queueDepth: number;
        defaultPriority: boolean;
        priority?: number;
        averageRequestDurationMs?: number;
        estimatedWaitMs?: number;
        estimatedStartAt?: string;
      };
    }
  | {
      type: 'turn.retrieval';
      correlationId: string;
      payload: { event: RetrievalStreamEvent };
    }
  | { type: 'turn.thinking'; correlationId: string; payload: { text: string } }
  | { type: 'turn.chunk'; correlationId: string; payload: { text: string } }
  | {
      type: 'turn.done';
      correlationId: string;
      payload: {
        sessionId: string;
        turnId: string;
        assistantMessage: {
          messageId: string;
          content: string;
          createdAt: string;
        };
        finishReason: 'stop' | 'length' | 'error';
        citations?: Array<{
          evidenceId: string;
          sourceTitle: string;
          sourceUrl?: string;
        }>;
        diagnostics?: {
          retrievalUsed: boolean;
          memoryFragmentCount: number;
          retrievalMode: string;
        };
      };
    }
  | { type: 'error'; correlationId: string; error: ErrorBody };

export interface ErrorEnvelope {
  error: ErrorBody;
}
