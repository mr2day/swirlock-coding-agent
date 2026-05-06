import * as vscode from 'vscode';

export interface AgentConfig {
  orchestratorBaseUrl: string;
  bearerToken: string;
  userId: string;
  displayName: string;
  appId: string;
  personaId: string;
  requestTimeoutMs: number;
  includeDiagnostics: boolean;
  thinking: boolean;
}

export function readAgentConfig(): AgentConfig {
  const cfg = vscode.workspace.getConfiguration('swirlockCodingAgent');
  return {
    orchestratorBaseUrl: trimTrailingSlash(
      cfg.get<string>('orchestratorBaseUrl') ?? 'http://127.0.0.1:3200',
    ),
    bearerToken: cfg.get<string>('bearerToken') ?? 'dev-token-change-me',
    userId: cfg.get<string>('userId') ?? 'dev-user',
    displayName: cfg.get<string>('displayName') ?? 'Dev User',
    appId: cfg.get<string>('appId') ?? 'swirlock-coding-agent',
    personaId: cfg.get<string>('personaId') ?? 'coding-agent',
    requestTimeoutMs: cfg.get<number>('requestTimeoutMs') ?? 120000,
    includeDiagnostics: cfg.get<boolean>('includeDiagnostics') ?? true,
    thinking: cfg.get<boolean>('thinking') ?? true,
  };
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}
