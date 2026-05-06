import * as vscode from 'vscode';

const BYPASS_KEY = 'swirlockCodingAgent.bypassPermissions';

export class PermissionManager {
  constructor(private readonly context: vscode.ExtensionContext) {}

  get bypassPermissions(): boolean {
    return this.context.workspaceState.get<boolean>(BYPASS_KEY, false);
  }

  async setBypassPermissions(value: boolean): Promise<void> {
    await this.context.workspaceState.update(BYPASS_KEY, value);
  }

  async toggleBypassPermissions(): Promise<boolean> {
    const next = !this.bypassPermissions;
    await this.setBypassPermissions(next);
    return next;
  }

  async ensureAllowed(operation: string, details: string): Promise<boolean> {
    if (this.bypassPermissions) return true;

    const choice = await vscode.window.showWarningMessage(
      `Allow Swirlock Coding Agent to ${operation}?`,
      {
        modal: true,
        detail: `${details}\n\nEnable bypass permissions only if you accept responsibility for autonomous workspace changes.`,
      },
      'Allow once',
    );
    return choice === 'Allow once';
  }
}
