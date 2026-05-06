# Swirlock Coding Agent

VS Code extension frontend for `swirlock-chat-orchestrator`.

The package format is **VSIX**. Build one with:

```powershell
npm install
npm run package:vsix
```

Install it with:

```powershell
code --install-extension swirlock-coding-agent-0.0.1.vsix --force
```

## What It Does

- Creates Swirlock Chat Orchestrator sessions through `POST /v2/chat/sessions`.
- Sends each user turn through `WS /v2/chat/sessions/{sessionId}/turns/stream`.
- Displays `retrieval`, `thinking`, and answer `chunk` events live.
- Accepts pasted screenshots in the textarea with `Ctrl+V`, shows thumbnails,
  and sends them to the orchestrator as image URL parts.
- Provides a stop button that closes the active WebSocket turn.
- Provides a bypass-permissions toggle for workspace operations.

## VS Code Placement

The extension contributes a View Container to the VS Code Activity Bar. That is
the same extension surface used for many agent/chat icons. VS Code currently
does not let an extension force a view directly into the Secondary Sidebar by
default; users can drag the Swirlock view from the Activity Bar/sidebar into the
right Secondary Sidebar.

## Local Defaults

The defaults match the current local orchestrator:

- Orchestrator: `http://127.0.0.1:3200`
- Bearer token: `dev-token-change-me`
- User ID: `dev-user`

These can be changed under VS Code settings with the `swirlockCodingAgent.*`
keys.

## Image Bridge

The v3 orchestrator contract currently accepts image inputs as `imageUrl` or
`imageId`, and the current orchestrator implementation rejects `imageId`. This
extension therefore starts a loopback HTTP media bridge and sends pasted images
as temporary `http://127.0.0.1:<port>/images/<id>` URLs.

This works for local Swirlock services. If the orchestrator or model host runs
on another machine, add real media upload/storage to the orchestrator contract
instead of relying on this local bridge.

## Workspace Capabilities

VS Code extensions can read and write workspace files through `vscode.workspace.fs`,
save documents through the editor APIs, and run shell/git operations from the
extension host or integrated terminal. A separate MCP server is not necessary
for in-workspace access inside VS Code.

The current v3 orchestrator stream has no formal tool-call/result messages, so
this repository includes the extension-side permission and workspace operation
foundation but does not invent a private wire protocol. For a future generic
desktop agent, or for orchestrator-driven file edits independent of VS Code, an
MCP server or explicit Swirlock tool-call contract should be added.
