# CharacterBridge

Generic **SillyTavern ↔ LiveKit/Frontend Bridge** — Node.js middleware that
connects the SillyTavern extension protocol to any number of frontend plugins
via a platform-agnostic fanout layer.

## Scope

This repository contains the **generic bridge core** only:

- WebSocket server that accepts a single SillyTavern extension connection
- Packet router translating the ST wire protocol to frontend plugin calls
- Frontend manager with circuit-breaker-backed fanout across registered plugins
- Per-conversation message queue (serialised delivery, timeout-safe)
- User → persona mapping with two-source merge (config + runtime file)

**Not included here** (will be added as separate plugin modules):

- LiveKit participant plugin
- TTS/STT integration (Elixir Voice Bridge)
- REST API
- voicemode hooks

## Architecture

```
SillyTavern extension
        │ WebSocket (JSON packets)
        ▼
  lib/websocket.js          ← connection lifecycle, heartbeat, auth
        │
  lib/websocket-router.js   ← pure packet router (fully testable, no I/O)
        │
  lib/frontend-manager.js   ← route table + circuit-breaker fanout
        │
  ┌─────┴─────┐
  │           │
livekit    generic    ← future plugin modules (lib/plugins/)
plugin     plugin
```

## Configuration

All configuration via environment variables:

| Variable | Default | Description |
|---|---|---|
| `CB_WS_PORT` | `2333` | WebSocket listen port |
| `CB_SHARED_SECRET` | _(empty)_ | Optional shared secret for WS auth |
| `LOG_LEVEL` | `info` | Log level: `error`, `warn`, `info`, `debug` |
| `CB_QUEUE_TASK_TIMEOUT_MS` | `30000` | Per-task timeout in the message queue |
| `CB_CONVERSATION_LINKS_JSON` | `[]` | JSON array mapping conversationIds to platform chat IDs |
| `CB_PLUGIN_CONFIG_JSON` | `{}` | JSON object with per-platform plugin config (e.g. circuit-breaker settings) |

## Running

```bash
npm install
CB_WS_PORT=2333 node server.js
```

## Testing

```bash
node --test lib/*.test.js
```

## License

MIT — see [LICENSE](LICENSE).

Upstream core logic derived from
[senjinthedragon/SillyTavern-Discord-Connector](https://github.com/senjinthedragon/SillyTavern-Discord-Connector)
v1.8.0, copyright 2026 Senjin the Dragon, MIT License.
