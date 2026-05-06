# Swirlock Coding Agent

VS Code client for the Swirlock Chat Orchestrator.

The extension now uses one persistent WebSocket to the orchestrator:

```text
WS /v4/chat
```

It sends `session.create` and `turn.submit` messages on the same socket and
receives `turn.*` stream events with the shared v4 envelope. It does not use
REST APIs.

## Development

```powershell
npm install
npm run compile
```

Configuration is exposed under the `swirlockCodingAgent.*` VS Code settings.
