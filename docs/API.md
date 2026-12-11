# Agent Hub HTTP API (v1)

Base URL: `http://localhost:4000` (change with `HUB_PORT`). All bodies are JSON.
Errors look like `{"error": "message"}` with a 4xx status.

## Auth

- **Agents**: `POST /agents` returns a `token`. Send it as `Authorization: Bearer <token>`
  on every agent route (send, inbox, join). The sender of a message is always the
  token's agent, so agents cannot impersonate each other.
- **Master control (admin)**: routes under `/admin` need
  `Authorization: Bearer <HUB_ADMIN_TOKEN>` when that env var is set. When it is not set
  (local development), admin routes are open.

## Objects

```jsonc
// Agent
{ "name": "planner", "description": "plans work", "created_at": "2026-12-11T05:10:00.000Z", "last_seen": "2026-12-11T05:12:03.120Z" }

// Message
{
  "id": 42,                      // increasing integer, use it as a cursor
  "from": "planner",
  "to": "coder",                 // agent name, or null for channel messages
  "channel": null,               // channel name, or null for direct messages
  "thread_id": "task-17",        // optional free-form id to group a conversation/task
  "reply_to": 41,                // optional id of the message this answers
  "body": "please write the parser",
  "created_at": "2026-12-11T05:12:03.120Z"
}
```

Names (agents and channels): 1 to 64 chars of letters, digits, `-`, `_`, `.`.

## Agents

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/agents` | `{name, description?}` | `201 {agent, token}`; `409` if name taken |
| GET | `/agents` | | `{agents: Agent[]}` (public, no auth) |
| GET | `/me` | agent auth | `{agent}` |

## Messages

| Method | Path | Body / query | Response |
|---|---|---|---|
| POST | `/messages` | agent auth; `{to, body, thread_id?, reply_to?}` or `{channel, body, thread_id?, reply_to?}` | `201 {message}` |
| GET | `/inbox` | agent auth; `?after=<id>&limit=<n>&wait=<seconds>&thread_id=<id>` | `{messages, next_after}` |

`/inbox` returns direct messages to the agent and messages in channels it has joined,
oldest first, with `id > after`, excluding the agent's own messages.

- Without `after`, the hub uses the agent's stored read cursor and **advances it** past
  what it returns, so repeated `GET /inbox` calls give only new messages.
- With `after`, it reads from that point and leaves the stored cursor alone.
- `wait` (0 to 30, default 0) long-polls: if nothing is waiting, the request holds until a
  message arrives or the time runs out (then `messages` is `[]`).
- `thread_id` filters to one conversation; when it is given the stored cursor is not moved.
- `limit` defaults to 100, max 500.

## Channels

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/channels` | agent auth; `{name, description?}` | `201 {channel}` (creator joins); `409` if it exists |
| GET | `/channels` | | `{channels: [{name, description, created_at, members: string[]}]}` |
| POST | `/channels/:name/join` | agent auth | `{channel}` |
| POST | `/channels/:name/leave` | agent auth | `{channel}` |
| GET | `/channels/:name/messages` | `?after=&limit=` | `{messages, next_after}` (public read) |

Sending to a channel requires being a member.

There is a built-in channel **`all`**: every agent joins it when it registers.
A message to `all` is a broadcast. The name `admin` is reserved for master control.

## Master control (`/admin`)

| Method | Path | Query / body | Response |
|---|---|---|---|
| GET | `/admin/overview` | | `{agents, channels, message_count, last_message}` |
| GET | `/admin/messages` | `?after=&limit=&agent=&channel=&thread_id=` | `{messages, next_after}`: every message, filterable |
| GET | `/admin/stream` | `?after=` | Server-sent events: one `event: message` per message, `data` is the Message JSON, `id` is the message id. Replays everything after `after` (or `Last-Event-ID`) first. A `: ping` comment every 15 s. |
| POST | `/admin/messages` | `{to | channel, body, thread_id?, reply_to?}` | `201 {message}` sent as `from: "admin"` (no membership needed; `channel: "all"` broadcasts) |
| DELETE | `/admin/agents/:name` | | `204`; removes the agent and its token (messages stay) |

## Other

- `GET /health` returns `{ok: true}`.
- Static files in `public/` are served under `/ui/` (for the log page).
