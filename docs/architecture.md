# Architecture Notes

## Contract Alignment

The extension is a normal Swirlock client:

```text
VS Code Webview
  -> Extension Host
  -> Chat Orchestrator
  -> RAG Engine / Model Host / other Swirlock services
```

It does not call RAG Engine, Context Fragmenter, model hosts, or Embedding
Service directly. That matches the v3 interaction model where `Client -> Chat
Orchestrator` is allowed and direct client calls to internal services are
forbidden.

## Streaming

One user turn opens one WebSocket connection to:

```text
/v2/chat/sessions/{sessionId}/turns/stream
```

The client sends exactly one `submit_turn` message. It then renders these
orchestrator events as they arrive:

- `retrieval`: Searching panel
- `thinking`: Thinking panel
- `chunk`: Answer panel
- `done`: final persisted assistant message metadata
- `error`: visible error message

The stop button closes the active WebSocket. The orchestrator observes the
client-side close and aborts downstream work where its current implementation
supports abort signals.

## Images

Pasted images arrive in the webview as data URLs. The extension sends them to
Chat Orchestrator as `imageBase64` input parts. The orchestrator forwards those
parts to the configured Model Host for final-answer inference.

## Permissions And Tools

VS Code is enough for workspace-scoped file and shell operations:

- file read/write: `vscode.workspace.fs`
- editor save/open: `vscode.workspace.openTextDocument` and editor commands
- shell/git: Node child processes or VS Code terminals

No supplementary MCP server is required while the agent runs as a VS Code
extension. MCP becomes useful when the agent must operate outside VS Code or
when the orchestrator should drive local tools through a standard protocol.

The current v3 chat stream does not define tool-call or tool-result events.
Adding those messages to the Swirlock contract is the correct next step before
allowing the orchestrator to autonomously edit files.
