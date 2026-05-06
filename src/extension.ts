import * as vscode from 'vscode';
import { CodingAgentViewProvider } from './codingAgentViewProvider';
import { LocalMediaServer } from './mediaServer';
import { PermissionManager } from './permissions';
import { WorkspaceTools } from './workspaceTools';

export function activate(context: vscode.ExtensionContext): void {
  const mediaServer = new LocalMediaServer();
  const permissions = new PermissionManager(context);
  const workspaceTools = new WorkspaceTools(permissions);
  const provider = new CodingAgentViewProvider(
    context,
    mediaServer,
    permissions,
    workspaceTools,
  );

  context.subscriptions.push(
    { dispose: () => mediaServer.dispose() },
    vscode.window.registerWebviewViewProvider(
      CodingAgentViewProvider.viewType,
      provider,
      {
        webviewOptions: {
          retainContextWhenHidden: true,
        },
      },
    ),
    vscode.commands.registerCommand('swirlockCodingAgent.openView', () =>
      provider.open(),
    ),
    vscode.commands.registerCommand('swirlockCodingAgent.stop', () => provider.stop()),
    vscode.commands.registerCommand('swirlockCodingAgent.toggleBypassPermissions', () =>
      provider.toggleBypassPermissions(),
    ),
  );
}

export function deactivate(): void {
  // Disposable resources are registered through context.subscriptions.
}
