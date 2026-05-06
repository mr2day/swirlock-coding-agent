import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { readAgentConfig } from './config';
import type { ChatStreamEvent, InputPart } from './contracts';
import { LocalMediaServer } from './mediaServer';
import { OrchestratorClient, OrchestratorError } from './orchestratorClient';
import { PermissionManager } from './permissions';
import type { WorkspaceTools } from './workspaceTools';

interface PastedImagePayload {
  id: string;
  dataUrl: string;
  mimeType: string;
  name?: string;
}

type IncomingMessage =
  | { type: 'ready' }
  | { type: 'sendTurn'; text: string; images: PastedImagePayload[] }
  | { type: 'stop' }
  | { type: 'setBypassPermissions'; enabled: boolean }
  | { type: 'openSettings' };

export class CodingAgentViewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = 'swirlockCodingAgent.chatView';

  private view?: vscode.WebviewView;
  private sessionId?: string;
  private activeAbort?: AbortController;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly mediaServer: LocalMediaServer,
    private readonly permissions: PermissionManager,
    private readonly workspaceTools: WorkspaceTools,
  ) {
    void this.workspaceTools;
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'node_modules', '@vscode', 'codicons'),
      ],
    };
    webviewView.webview.html = this.html(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(
      (message: IncomingMessage) => this.handleMessage(message),
      undefined,
      this.context.subscriptions,
    );
  }

  async open(): Promise<void> {
    await vscode.commands.executeCommand('workbench.view.extension.swirlockCodingAgent');
  }

  stop(): void {
    this.activeAbort?.abort();
  }

  async toggleBypassPermissions(): Promise<void> {
    const enabled = await this.permissions.toggleBypassPermissions();
    this.post({ type: 'bypassPermissions', enabled });
  }

  private handleMessage(message: IncomingMessage): void {
    switch (message.type) {
      case 'ready':
        this.postState();
        break;
      case 'sendTurn':
        void this.sendTurn(message.text, message.images).catch((err: Error) => {
          this.reportTurnError(err);
        });
        break;
      case 'stop':
        this.stop();
        break;
      case 'setBypassPermissions':
        void this.permissions.setBypassPermissions(message.enabled).then(() => {
          this.post({ type: 'bypassPermissions', enabled: message.enabled });
        });
        break;
      case 'openSettings':
        void vscode.commands.executeCommand(
          'workbench.action.openSettings',
          '@ext:mr2day.swirlock-coding-agent',
        );
        break;
    }
  }

  private async sendTurn(text: string, images: PastedImagePayload[]): Promise<void> {
    const trimmed = text.trim();
    if (this.activeAbort) {
      throw new Error('A turn is already running');
    }
    if (!trimmed) {
      throw new Error('Message text is required by the current orchestrator implementation');
    }

    const cfg = readAgentConfig();
    const client = new OrchestratorClient(cfg, this.extensionVersion());
    const correlationId = randomUUID();
    const clientTurnId = randomUUID();
    const parts: InputPart[] = [{ type: 'text', text: trimmed }];

    for (const image of images) {
      const imageUrl = await this.mediaServer.addDataUrl(image.dataUrl, image.mimeType);
      parts.push({
        type: 'image',
        imageUrl,
        mimeType: image.mimeType,
      });
    }

    await this.setStreaming(true);
    this.activeAbort = new AbortController();
    this.post({
      type: 'turnAcceptedByExtension',
      correlationId,
      clientTurnId,
    });

    try {
      if (!this.sessionId) {
        this.sessionId = await client.createSession(correlationId);
        this.post({ type: 'session', sessionId: this.sessionId });
      }

      await client.streamTurn({
        sessionId: this.sessionId,
        correlationId,
        clientTurnId,
        parts,
        abortSignal: this.activeAbort.signal,
        onEvent: (event) => this.postStreamEvent(event),
      });
    } finally {
      this.activeAbort = undefined;
      await this.setStreaming(false);
      this.post({ type: 'turnFinishedByExtension' });
    }
  }

  private reportTurnError(err: Error): void {
    if (err instanceof OrchestratorError && err.code === 'client_stopped') {
      this.post({ type: 'turnStopped' });
      return;
    }

    const message =
      err instanceof OrchestratorError && err.code
        ? `${err.message} (${err.code})`
        : err.message;
    this.post({ type: 'turnError', message });
    if (!this.view?.visible) {
      void vscode.window.showErrorMessage(`Swirlock Coding Agent: ${message}`);
    }
  }

  private postState(): void {
    const cfg = readAgentConfig();
    this.post({
      type: 'state',
      streaming: Boolean(this.activeAbort),
      bypassPermissions: this.permissions.bypassPermissions,
      orchestratorBaseUrl: cfg.orchestratorBaseUrl,
      sessionId: this.sessionId,
    });
  }

  private postStreamEvent(event: ChatStreamEvent): void {
    this.post({ type: 'streamEvent', event });
  }

  private post(message: unknown): void {
    void this.view?.webview.postMessage(message);
  }

  private async setStreaming(streaming: boolean): Promise<void> {
    await vscode.commands.executeCommand(
      'setContext',
      'swirlockCodingAgent.streaming',
      streaming,
    );
    this.post({ type: 'streaming', streaming });
  }

  private extensionVersion(): string {
    const pkg = this.context.extension.packageJSON as { version?: string };
    return pkg.version ?? '0.0.0';
  }

  private html(webview: vscode.Webview): string {
    const nonce = getNonce();
    const codiconsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(
        this.context.extensionUri,
        'node_modules',
        '@vscode',
        'codicons',
        'dist',
        'codicon.css',
      ),
    );

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data: http://127.0.0.1:*; style-src ${webview.cspSource} 'nonce-${nonce}'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <link nonce="${nonce}" rel="stylesheet" href="${codiconsUri}">
  <style nonce="${nonce}">
    :root {
      color-scheme: light dark;
      --panel-gap: 10px;
    }

    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      padding: 0;
      background: var(--vscode-sideBar-background);
      color: var(--vscode-foreground);
      font: 12px/1.45 var(--vscode-font-family);
      height: 100vh;
      overflow: hidden;
    }

    button,
    textarea {
      font: inherit;
    }

    button {
      border: 1px solid var(--vscode-button-border, transparent);
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      border-radius: 4px;
      height: 28px;
      min-width: 28px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      cursor: pointer;
    }

    button:hover {
      background: var(--vscode-button-secondaryHoverBackground);
    }

    button:disabled {
      opacity: 0.55;
      cursor: default;
    }

    button.primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }

    button.primary:hover {
      background: var(--vscode-button-hoverBackground);
    }

    button.danger {
      color: var(--vscode-errorForeground);
    }

    button.toggle[aria-pressed="true"] {
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
    }

    .app {
      display: grid;
      grid-template-rows: auto 1fr auto;
      height: 100vh;
      min-width: 0;
    }

    .topbar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      border-bottom: 1px solid var(--vscode-sideBar-border);
      min-width: 0;
    }

    .title {
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
    }

    .status {
      margin-left: auto;
      color: var(--vscode-descriptionForeground);
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .status-dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: var(--vscode-testing-iconPassed);
      flex: 0 0 auto;
    }

    .status-dot.busy {
      background: var(--vscode-charts-yellow);
    }

    .messages {
      overflow: auto;
      padding: 10px;
      min-width: 0;
    }

    .empty {
      color: var(--vscode-descriptionForeground);
      padding: 18px 4px;
      text-align: center;
    }

    .turn {
      border-bottom: 1px solid var(--vscode-sideBar-border);
      padding: 0 0 12px;
      margin: 0 0 12px;
    }

    .role {
      color: var(--vscode-descriptionForeground);
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 5px;
      font-weight: 600;
    }

    .bubble {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      padding: 8px;
      border-radius: 6px;
      background: var(--vscode-editor-background);
      border: 1px solid var(--vscode-input-border, transparent);
    }

    .user-images {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 6px;
    }

    .user-images img,
    .thumb img {
      width: 48px;
      height: 48px;
      object-fit: cover;
      border-radius: 4px;
      border: 1px solid var(--vscode-input-border, transparent);
      background: var(--vscode-editor-background);
    }

    details {
      margin-top: 8px;
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 6px;
      background: var(--vscode-editor-background);
    }

    summary {
      cursor: pointer;
      padding: 6px 8px;
      color: var(--vscode-descriptionForeground);
      user-select: none;
    }

    pre {
      margin: 0;
      padding: 0 8px 8px;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      color: var(--vscode-foreground);
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
    }

    .citations {
      display: grid;
      gap: 6px;
      margin-top: 8px;
    }

    .citation {
      color: var(--vscode-textLink-foreground);
      overflow-wrap: anywhere;
    }

    .composer {
      border-top: 1px solid var(--vscode-sideBar-border);
      padding: 8px;
      display: grid;
      gap: 7px;
      background: var(--vscode-sideBar-background);
    }

    .thumbs {
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
      min-height: 0;
    }

    .thumb {
      position: relative;
      width: 52px;
      height: 52px;
    }

    .thumb button {
      position: absolute;
      top: -5px;
      right: -5px;
      width: 20px;
      height: 20px;
      min-width: 20px;
      border-radius: 999px;
      padding: 0;
      background: var(--vscode-editor-background);
      border: 1px solid var(--vscode-input-border, transparent);
    }

    textarea {
      width: 100%;
      min-height: 72px;
      max-height: 170px;
      resize: vertical;
      border-radius: 6px;
      border: 1px solid var(--vscode-input-border, transparent);
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      padding: 8px;
      outline: none;
    }

    textarea:focus {
      border-color: var(--vscode-focusBorder);
    }

    .actions {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .actions .spacer {
      flex: 1;
    }

    .small-label {
      max-width: 150px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  </style>
</head>
<body>
  <div class="app">
    <header class="topbar">
      <span class="status-dot" id="statusDot"></span>
      <span class="title">Swirlock</span>
      <span class="status" id="status">Ready</span>
      <button id="settings" title="Settings" aria-label="Settings"><span class="codicon codicon-settings-gear"></span></button>
    </header>

    <main class="messages" id="messages">
      <div class="empty" id="empty">No turns</div>
    </main>

    <form class="composer" id="composer">
      <div class="thumbs" id="thumbs"></div>
      <textarea id="input" rows="4" placeholder="Message Swirlock"></textarea>
      <div class="actions">
        <button type="button" class="toggle" id="bypass" aria-pressed="false" title="Bypass permissions">
          <span class="codicon codicon-shield"></span>
          <span class="small-label">Bypass</span>
        </button>
        <span class="spacer"></span>
        <button type="button" class="danger" id="stop" title="Stop" aria-label="Stop" disabled>
          <span class="codicon codicon-debug-stop"></span>
        </button>
        <button type="submit" class="primary" id="send" title="Send" aria-label="Send">
          <span class="codicon codicon-send"></span>
        </button>
      </div>
    </form>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const state = {
      images: [],
      currentTurn: null,
      streaming: false,
      bypassPermissions: false
    };

    const els = {
      messages: document.getElementById('messages'),
      empty: document.getElementById('empty'),
      input: document.getElementById('input'),
      composer: document.getElementById('composer'),
      thumbs: document.getElementById('thumbs'),
      send: document.getElementById('send'),
      stop: document.getElementById('stop'),
      bypass: document.getElementById('bypass'),
      status: document.getElementById('status'),
      statusDot: document.getElementById('statusDot'),
      settings: document.getElementById('settings')
    };

    window.addEventListener('message', (event) => {
      const message = event.data;
      switch (message.type) {
        case 'state':
          state.bypassPermissions = message.bypassPermissions;
          setStreaming(message.streaming);
          setBypass(message.bypassPermissions);
          setStatus(message.sessionId ? 'Session ' + shortId(message.sessionId) : shortBaseUrl(message.orchestratorBaseUrl));
          break;
        case 'streaming':
          setStreaming(message.streaming);
          break;
        case 'bypassPermissions':
          setBypass(message.enabled);
          break;
        case 'session':
          setStatus('Session ' + shortId(message.sessionId));
          break;
        case 'turnAcceptedByExtension':
          setStatus('Connecting');
          break;
        case 'streamEvent':
          renderStreamEvent(message.event);
          break;
        case 'turnError':
          renderError(message.message);
          setStreaming(false);
          break;
        case 'turnStopped':
          appendStopped();
          setStatus('Stopped');
          setStreaming(false);
          break;
        case 'turnFinishedByExtension':
          setStreaming(false);
          break;
      }
    });

    els.composer.addEventListener('submit', (event) => {
      event.preventDefault();
      sendTurn();
    });

    els.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        sendTurn();
      }
    });

    els.input.addEventListener('paste', (event) => {
      const items = Array.from(event.clipboardData?.items ?? []);
      const imageItems = items.filter((item) => item.kind === 'file' && item.type.startsWith('image/'));
      if (imageItems.length === 0) return;
      event.preventDefault();
      for (const item of imageItems) {
        const file = item.getAsFile();
        if (!file) continue;
        const reader = new FileReader();
        reader.onload = () => addImage(String(reader.result), file.type, file.name);
        reader.readAsDataURL(file);
      }
    });

    els.stop.addEventListener('click', () => {
      vscode.postMessage({ type: 'stop' });
      setStatus('Stopping');
    });

    els.bypass.addEventListener('click', () => {
      const enabled = !state.bypassPermissions;
      setBypass(enabled);
      vscode.postMessage({ type: 'setBypassPermissions', enabled });
    });

    els.settings.addEventListener('click', () => {
      vscode.postMessage({ type: 'openSettings' });
    });

    function sendTurn() {
      const text = els.input.value.trim();
      if (state.streaming || !text) {
        els.input.focus();
        return;
      }
      const images = state.images.slice();
      createTurn(text, images);
      vscode.postMessage({ type: 'sendTurn', text, images });
      els.input.value = '';
      state.images = [];
      renderThumbs();
      setStreaming(true);
      setStatus('Queued');
    }

    function addImage(dataUrl, mimeType, name) {
      state.images.push({
        id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()),
        dataUrl,
        mimeType,
        name
      });
      renderThumbs();
    }

    function renderThumbs() {
      els.thumbs.replaceChildren();
      for (const image of state.images) {
        const wrapper = document.createElement('div');
        wrapper.className = 'thumb';
        const img = document.createElement('img');
        img.src = image.dataUrl;
        img.alt = image.name || 'Pasted image';
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.title = 'Remove image';
        remove.setAttribute('aria-label', 'Remove image');
        remove.innerHTML = '<span class="codicon codicon-close"></span>';
        remove.addEventListener('click', () => {
          state.images = state.images.filter((item) => item.id !== image.id);
          renderThumbs();
        });
        wrapper.append(img, remove);
        els.thumbs.append(wrapper);
      }
    }

    function createTurn(text, images) {
      els.empty.style.display = 'none';
      const root = document.createElement('article');
      root.className = 'turn';

      const userRole = document.createElement('div');
      userRole.className = 'role';
      userRole.textContent = 'You';
      const userBubble = document.createElement('div');
      userBubble.className = 'bubble';
      userBubble.textContent = text;
      root.append(userRole, userBubble);

      if (images.length > 0) {
        const imageList = document.createElement('div');
        imageList.className = 'user-images';
        for (const image of images) {
          const img = document.createElement('img');
          img.src = image.dataUrl;
          img.alt = image.name || 'Pasted image';
          imageList.append(img);
        }
        root.append(imageList);
      }

      const assistantRole = document.createElement('div');
      assistantRole.className = 'role';
      assistantRole.style.marginTop = '10px';
      assistantRole.textContent = 'Swirlock';
      const search = createPanel('Searching', true);
      const thinking = createPanel('Thinking', true);
      const answer = createPanel('Answer', true);
      const citations = document.createElement('div');
      citations.className = 'citations';
      root.append(assistantRole, search.details, thinking.details, answer.details, citations);
      els.messages.append(root);
      state.currentTurn = {
        root,
        search: search.pre,
        thinking: thinking.pre,
        answer: answer.pre,
        citations
      };
      scrollBottom();
    }

    function createPanel(label, open) {
      const details = document.createElement('details');
      details.open = open;
      const summary = document.createElement('summary');
      summary.textContent = label;
      const pre = document.createElement('pre');
      details.append(summary, pre);
      return { details, pre };
    }

    function renderStreamEvent(event) {
      if (!state.currentTurn) return;
      switch (event.type) {
        case 'accepted':
          setStatus('Accepted');
          break;
        case 'retrieval':
          appendLine(state.currentTurn.search, formatRetrieval(event.data));
          setStatus('Searching');
          break;
        case 'queued':
          setStatus('Queue ' + event.data.position + ' / depth ' + event.data.queueDepth);
          break;
        case 'started':
          setStatus('Answering');
          break;
        case 'thinking':
          appendText(state.currentTurn.thinking, event.data.text);
          setStatus('Thinking');
          break;
        case 'chunk':
          appendText(state.currentTurn.answer, event.data.text);
          setStatus('Streaming');
          break;
        case 'done':
          state.currentTurn.answer.textContent = event.data.assistantMessage.content;
          renderCitations(event.data.citations || []);
          setStatus(event.data.finishReason);
          break;
        case 'error':
          renderError(event.error.message + ' (' + event.error.code + ')');
          break;
      }
      scrollBottom();
    }

    function formatRetrieval(data) {
      const payload = data.data && Object.keys(data.data).length > 0
        ? ' ' + JSON.stringify(data.data)
        : '';
      return '[' + data.sequence + '] ' + data.type + payload;
    }

    function appendText(target, text) {
      target.textContent += text;
    }

    function appendLine(target, text) {
      target.textContent += (target.textContent ? '\\n' : '') + text;
    }

    function renderCitations(citations) {
      const target = state.currentTurn?.citations;
      if (!target) return;
      target.replaceChildren();
      for (const citation of citations) {
        const item = document.createElement(citation.sourceUrl ? 'a' : 'div');
        item.className = 'citation';
        item.textContent = citation.sourceTitle;
        if (citation.sourceUrl) {
          item.href = citation.sourceUrl;
        }
        target.append(item);
      }
    }

    function renderError(message) {
      if (!state.currentTurn) {
        createTurn('System', []);
      }
      appendLine(state.currentTurn.answer, 'Error: ' + message);
      setStatus('Error');
      scrollBottom();
    }

    function appendStopped() {
      if (state.currentTurn) {
        appendLine(state.currentTurn.answer, 'Stopped');
        scrollBottom();
      }
    }

    function setStreaming(streaming) {
      state.streaming = streaming;
      els.send.disabled = streaming;
      els.stop.disabled = !streaming;
      els.statusDot.classList.toggle('busy', streaming);
    }

    function setBypass(enabled) {
      state.bypassPermissions = enabled;
      els.bypass.setAttribute('aria-pressed', String(enabled));
      els.bypass.title = enabled ? 'Bypass permissions enabled' : 'Bypass permissions';
    }

    function setStatus(text) {
      els.status.textContent = text || 'Ready';
    }

    function scrollBottom() {
      els.messages.scrollTop = els.messages.scrollHeight;
    }

    function shortId(value) {
      return String(value).slice(0, 8);
    }

    function shortBaseUrl(value) {
      try {
        const url = new URL(value);
        return url.host;
      } catch {
        return value || 'Ready';
      }
    }

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let value = '';
  for (let i = 0; i < 32; i += 1) {
    value += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return value;
}
