# Avi public relay protocol

> **Descontinuado.** O relay público foi encerrado. Este documento é mantido apenas como registro histórico.

Wire contract for external clients ("consumers") that reach a published Avi instance through the RPC WAN bridge — for example, a Workspace build connecting to a user's desktop Avi. It covers only relay access; ordinary RPC behavior is documented in the [RPC overview](overview.md) and [authentication](authentication.md).

The relay documented here runs at `https://avi-relay.aivax.net` on Cloudflare Workers. Avi and the Workspace client stack are verified locally across real components — Workspace RpcClient/RelaySocket against Avi's RemoteRelay/RemoteMcpServer through the deployed Worker implementation, with AIVAX authentication mocked. A live run against the deployed relay service is **not verified**.

## Roles and credentials

Three credentials appear in this protocol, each authorizing a different thing:

| Credential | Presented to | Authorizes |
|---|---|---|
| AIVAX account token | relay HTTP API | Ticket issuance and relay discovery. Required for both the publisher and consumer roles, and device-specific MCP. It substitutes the Remote API key for account-authenticated WAN access. |
| Relay ticket | relay WebSocket upgrade | Reaching the handshake stage for one bound role on one Avi device until `expiresAt`. Authorizes no RPC operation. |
| Remote API key | Avi local listener, or Desktop through public MCP | Local MCP/RPC access; also used inside `<instance-id>@<api-key>` for public MCP tool calls. It is not part of RPC relay handshakes. |

The relay validates the AIVAX token server-side before issuing tickets; the `relayEnabled` desktop toggle only controls whether the local Avi instance participates and is not relay authentication. The `accountId` segment of relay URLs is derived from the authenticated AIVAX account, never from client input.

## Relay HTTP API

The account operations below require `Authorization: Bearer <AIVAX token>`. Device-specific `/mcp/<device-id>` uses the same account authentication. Public `/mcp` instead allows discovery without authentication and requires a per-tool instance key; see the [MCP API](../mcp/overview.md).

### Discover published Avi instances

```
GET /v1/relays
```

```json
{
  "avis": [
    {
      "deviceId": "<stable per-install device id>",
      "name": "<machine name>",
      "connectedAt": 1790000000000,
      "expiresAt": 1790003600000,
      "consumers": 1
    }
  ]
}
```

`connectedAt` and `expiresAt` are epoch milliseconds for the publisher's current ticket; `consumers` counts currently bridged consumer connections. Only devices currently published under the authenticated account are listed.

### Issue a ticket

```
POST /v1/relays/<device-id>/tickets
```

The body selects the role: `{"role":"publisher"}` for the Avi desktop app, `{"role":"consumer"}` for external clients. Publisher requests carry the machine name shown in discovery.

`201` response:

```json
{
  "ticket": "<64 hexadecimal characters>",
  "expiresAt": 1790003600000,
  "websocketUrl": "wss://avi-relay.aivax.net/v1/relays/<accountId>/<deviceId>/connect",
  "protocol": "avi-relay-v1"
}
```

The ticket is bound to the requested role and device, is single-use, and expires at `expiresAt` (epoch milliseconds, issued for 60 seconds); an account can hold at most 64 pending tickets. Request a ticket immediately before each connection and re-request one for every (re)connection.

## WebSocket connection

Both roles connect to the returned `websocketUrl` offering subprotocols:

- `avi-relay-v1`
- `avi-relay-ticket.<ticket>` — the ticket appended to the literal `avi-relay-ticket.` prefix.

A ticket works only with its bound role on the publisher side of the bridge. The relay bridges publishers and consumers only under the same authenticated AIVAX account. The publisher keeps its connection alive to stay published. Each consumer connection is independent: after the upgrade, exactly one opening handshake authenticates that connection, regardless of any other consumer connections.

## Consumer handshake

No RPC frame is processed before the handshake completes. Within the 10-second handshake window, send exactly one opening frame as a TEXT message:

```json
{
  "type": "avi-remote-open",
  "version": 3,
  "protocol": "avi-orpc-draft2",
  "path": "/rpc"
}
```

| Field | Type | Required | Description |
|---|---|---:|---|
| `type` | string | yes | Must be exactly `avi-remote-open`. |
| `version` | number | yes | Must be exactly `3`. |
| `protocol` | string | yes | Must be exactly `avi-orpc-draft2`; the application protocol used after `avi-remote-ready`. |
| `path` | string | yes | Exactly `/rpc` or `/rpc/conversations/streams/<thread-id>` with the target conversation id. No other route is bridged. |

Authorization is the AIVAX account identity carried by your ticket; there is no credential field. Handshake versions 1 and 2, a `version` other than 3, an unexpected `protocol` value, and any frame containing an `apiKey` property are rejected.

On success the publisher sends:

```json
{"type":"avi-remote-ready","version":3,"protocol":"avi-orpc-draft2"}
```

`avi-remote-ready` is sent only after the Desktop establishes an in-process RPC session for the requested route — it does not dial its own loopback listener and never injects a key. It is the consumer's signal that RPC frames will now flow.

On failure the publisher sends an error frame and the channel closes:

```json
{"type":"avi-remote-error","version":3,"code":"unauthorized"}
```

| Code | Meaning |
|---|---|
| `unauthorized` | Reserved for authorization failures; the current Desktop publisher never emits it for an open. Relay and account rejections happen earlier, at the HTTP ticket request or the WebSocket upgrade, and surface as connection failures — never as an error frame. |
| `invalid_open` | The opening frame is malformed, the version is unsupported (including v1), an unexpected `apiKey` property is present, the path is not an allowed route, or data arrived before or instead of the open. |
| `unavailable` | The Desktop could not establish the in-process RPC session for the requested route: session creation failed or the handshake timed out. Route shape is validated at this stage; conversation existence is not. |

Error frames never contain secrets or credentials. Any consumer message other than the single opening frame before `avi-remote-ready` closes the channel as `invalid_open`.

## Heartbeat

After `avi-remote-ready`, the consumer may probe liveness with a TEXT frame:

```json
{"type":"avi-remote-ping","version":3,"id":"<opaque string>"}
```

The Desktop publisher answers:

```json
{"type":"avi-remote-pong","version":3,"id":"<same id>"}
```

Only the consumer initiates application-level heartbeats; the publisher answers them and relies on transport-level WebSocket ping/pong on its own leg. Heartbeats are independent of RPC traffic. Keep `id` short and opaque (at most 128 characters); it is echoed verbatim.

## After ready

Frames are passed through opaquely to the in-process RPC session; neither the relay nor the publisher interprets them:

- After `avi-remote-ready`, send only binary ORPC frames (`avi-orpc-draft2`) plus the documented `avi-remote-ping` control JSON. ORPC requires binary messages — any other text is forwarded as-is and the channel closes with a protocol error, because the local RPC session accepts only binary frames.
- Use the documented [RPC envelope](overview.md) with dotted wire methods; responses are correlated by ORPC request id. The relay imposes no ordering or correlation of its own.
- Payloads are bounded: a single frame must stay within 1 MiB (the local server's message limit). On the publisher leg, frames travel base64-encoded and opaque inside relay channel envelopes, capped at 2 MiB plus 1024 bytes of framing; oversized frames fail closed and close the channel.

## Limits, reconnects, and lost results

- **Bounded recovery, not replay.** The relay persists nothing and nothing is ever republished across connections. The ORPC client recovers an incomplete delivery with at most one retry that keeps the same operation token under a fresh request id; the Desktop's durable operation journal deduplicates it. If the outcome is still unknown (`OUTCOME_UNKNOWN`) or the failure is not retryable, do not blindly resend: after reconnecting and repeating the handshake, recover state through read-only means — `rpc:discover`, stream subscriptions, and `conversations:context` — and only then decide whether to issue new work. Cancellation is delivery-only: a timed-out operation may still execute on the Desktop, so check state before creating a new operation token.
- **Handshake window.** The open/ready exchange must complete within 10 seconds or the channel is closed.
- **Channel budget.** A publisher serves a bounded number of concurrent consumer channels (32); excess opens may be refused until a channel frees.
- **Ticket single-use; connections are time-boxed.** Tickets work for exactly one connection and expire 60 seconds after issuance; an expired ticket only fails the next upgrade and never terminates an established connection. The relay closes active connections after at most 1 hour with close code `4001`; request a fresh ticket and reconnect. The publisher does this automatically on every (re)connection attempt.
- **Best-effort throughput.** The relay runs on Cloudflare Workers, which cap the publisher leg at roughly 128 messages and 4 MiB per second in aggregate. The relay closes a socket that exceeds them (`1008`), and there is no end-to-end flow control between consumer and Desktop: delivery is best-effort, and clients must back off rather than stream at full rate. The Desktop publisher queues outbound frames within 64 messages / 2 MiB per sliding 1.2-second window and reports congestion from 48 messages or 1.5 MiB. The Avi Workspace consumer keeps its own limit of 100 messages / 3 MiB per sliding second. After a stable session, a Desktop publisher disconnected with `1008` explicitly for exceeding the traffic limit starts a fresh attempt after 0.5 to 1 second, excluding ticket and upgrade latency. Repeated short-lived failures back off; other policy and protocol errors retain the longer delay.
- **WAN authorization and revocation.** Bridged connections carry no Remote API key: the AIVAX account substitutes it, and no local key checks run on the WAN. Revoking the AIVAX credential affects only new ticket issuance; existing sessions continue until the relay's 1-hour cap (close code `4001`) or until the Desktop stops them. Local key expiry or revocation never affects bridged connections.
- **Publisher retries are automatic** and invisible to consumers; a transient relay outage appears to consumers as a dropped connection.

## Trust model

- Both legs (consumer→relay, relay→publisher) are TLS, terminated at Cloudflare. Cloudflare and the relay operator can observe all relayed frames and relay API calls, including the AIVAX token, tickets, and all relayed conversation content; no Remote API key travels the WAN.
- The relay is a separate deployed service. Availability, versions, and behavior are outside Avi's control; clients must treat connection failures as transient or configuration errors.
- Verification status: a local cross-component suite drives the real Workspace client stack and Avi's real relay stack through the deployed Worker implementation with AIVAX mocked, covering global `rpc:discover`/`remote:state`, stream ready/events/context, account isolation, and the zero-listener/no-keys WAN model. **Live end-to-end against the deployed relay service is not verified**; protocol mismatches surface as `unavailable` or connection failures in Avi and errors on the consumer side.

## Example session

```text
Workspace (consumer)                              Relay                     Avi (publisher)
   |--- GET /v1/relays, Bearer <AIVAX token> ------------------->|                          |
   |<-- { avis: [{ deviceId, name, ... }] } ----------------------|                          |
   |--- POST /v1/relays/<deviceId>/tickets {role:"consumer"} --->|                           |
   |<-- 201 { ticket, expiresAt, websocketUrl, protocol } --------|                          |
   |--- WSS websocketUrl, [avi-relay-v1, avi-relay-ticket.<ticket>] --->|                    |
   |--- {"type":"avi-remote-open","version":3,"protocol":"avi-orpc-draft2",|                          |
   |     "path":"/rpc"} ----------------------------------------->|--- in-process session -->|
   |<-- {"type":"avi-remote-ready","version":3,"protocol":...} ---|<--- ok ------------------|
   |--- {"type":"avi-remote-ping","version":3,"id":"a"} --------->|                          |
   |<-- {"type":"avi-remote-pong","version":3,"id":"a"} ----------|                          |
   |--- binary ORPC REQ rpc.discover ---------------------------->|--- bridged ------------->|
   |<-- binary ORPC RES {"result":{...}} ------------------------|<--- bridged -------------|
```
