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
  type: 'submit_turn';
  correlationId: string;
  request: SubmitTurnRequest;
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
  | { type: 'accepted'; meta: ApiMeta }
  | {
      type: 'queued';
      meta: ApiMeta;
      data: {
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
  | { type: 'started'; meta: ApiMeta }
  | { type: 'retrieval'; meta: ApiMeta; data: RetrievalStreamEvent }
  | { type: 'thinking'; meta: ApiMeta; data: { text: string } }
  | { type: 'chunk'; meta: ApiMeta; data: { text: string } }
  | {
      type: 'done';
      meta: ApiMeta;
      data: {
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
  | { type: 'error'; meta: ApiMeta; error: ErrorBody };

export interface ErrorEnvelope {
  error: ErrorBody;
}
