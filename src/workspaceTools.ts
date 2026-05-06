import * as cp from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import type { PermissionManager } from './permissions';

export interface ShellResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export class WorkspaceTools {
  constructor(private readonly permissions: PermissionManager) {}

  async readTextFile(filePath: string): Promise<string> {
    const uri = this.resolveWorkspaceUri(filePath);
    const bytes = await vscode.workspace.fs.readFile(uri);
    return Buffer.from(bytes).toString('utf8');
  }

  async writeTextFile(filePath: string, content: string): Promise<void> {
    const uri = this.resolveWorkspaceUri(filePath);
    const allowed = await this.permissions.ensureAllowed(
      `write ${uri.fsPath}`,
      'This will replace or create a file in the current workspace.',
    );
    if (!allowed) throw new Error('File write denied by user');
    await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
  }

  async listDirectory(directoryPath = '.'): Promise<string[]> {
    const uri = this.resolveWorkspaceUri(directoryPath);
    const entries = await vscode.workspace.fs.readDirectory(uri);
    return entries.map(([name, type]) => `${name}${type === vscode.FileType.Directory ? '/' : ''}`);
  }

  async runShell(command: string, cwd?: string): Promise<ShellResult> {
    const resolvedCwd = cwd ? this.resolveWorkspaceUri(cwd).fsPath : this.defaultWorkspacePath();
    const allowed = await this.permissions.ensureAllowed(
      `run shell command`,
      `Command: ${command}\nWorking directory: ${resolvedCwd}`,
    );
    if (!allowed) throw new Error('Shell command denied by user');

    return new Promise((resolve) => {
      cp.exec(
        command,
        {
          cwd: resolvedCwd,
          windowsHide: true,
          maxBuffer: 10 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          const code =
            error && typeof (error as cp.ExecException).code === 'number'
              ? (error as cp.ExecException).code ?? null
              : error
                ? 1
                : 0;
          resolve({ code, stdout, stderr });
        },
      );
    });
  }

  async git(args: string[], cwd?: string): Promise<ShellResult> {
    const quotedArgs = args.map(quoteArg).join(' ');
    return this.runShell(`git ${quotedArgs}`, cwd);
  }

  private resolveWorkspaceUri(inputPath: string): vscode.Uri {
    if (path.isAbsolute(inputPath)) {
      return vscode.Uri.file(inputPath);
    }

    const root = this.defaultWorkspacePath();
    return vscode.Uri.file(path.resolve(root, inputPath));
  }

  private defaultWorkspacePath(): string {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) throw new Error('No workspace folder is open');
    return root;
  }
}

function quoteArg(value: string): string {
  if (/^[A-Za-z0-9_./:=@-]+$/.test(value)) return value;
  return `"${value.replace(/"/g, '\\"')}"`;
}
