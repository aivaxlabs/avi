# RPC authentication and API keys

Create and manage keys in **Settings → Remote control**. Each key has a label, creation time, and optional expiration. The per-key menu copies an API key or deletes the key; secret values are never displayed or returned by `remote:state`. New keys contain 6 lowercase alphanumeric characters; existing longer keys remain valid.

HTTP and native WebSocket clients can send a Bearer token during the handshake:

```http
Authorization: Bearer <api-key>
```

Browser WebSocket clients authenticate with two offered subprotocols: `avi-orpc-draft2` and `avi-api-key.<credential>`, where `<credential>` is the unpadded base64url encoding of the UTF-8 API key.

```js
const credential = btoa(unescape(encodeURIComponent(apiKey)))
  .replaceAll('+', '-')
  .replaceAll('/', '_')
  .replace(/=+$/, '');
const socket = new WebSocket(url, [
  'avi-orpc-draft2',
  `avi-api-key.${credential}`,
]);
```

The server selects and echoes only `avi-orpc-draft2`. Every upgrade must offer it — including native clients that authenticate with the Authorization header, which additionally require the ORPC subprotocol. A credential protocol offered without `avi-orpc-draft2` is rejected. Never put an API key in the RPC URL, query string, logs, or persisted browser history.

Expired and deleted keys are rejected with HTTP `401`. Deleting the last key turns Remote Control off. Enabling Remote Control without a key creates a non-expiring key labelled `Default`.

Keys are encrypted through Electron secure storage. Existing installations migrate the former single `remote-api-key` into a `Default` entry without changing its secret value.

Remote Control binds only to `127.0.0.1`, applies DNS-rebinding protection to MCP, compares secrets with timing-safe equality, and limits request bodies to 1 MiB. Host validation accepts only localhost/127.0.0.1 authorities, and the local listener never accepts an authentication bypass: local MCP and RPC clients always present a Remote API key.

The RPC WAN bridge was discontinued together with the public relay. The RPC WebSockets are local-only: reach them on `127.0.0.1` or through your own HTTPS tunnel, authenticating with a Remote API key as described above.
