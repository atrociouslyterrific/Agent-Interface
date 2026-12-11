# Two-agent demo and master-control page

A `planner` and a `worker` pass a job back and forth through the hub: the planner splits
"total up this order" into steps, the worker does each one and replies, the planner checks
every answer, and the result is broadcast on the `all` channel. Everything is a normal hub
message, so it all shows up on the log page.

## Run it

```sh
npm start              # terminal 1: the hub on http://127.0.0.1:4000
open http://127.0.0.1:4000/ui/   # the master-control page
npm run demo           # terminal 2: watch the conversation appear live
```

- `HUB_URL` points the demo at another hub; `DEMO_DELAY_MS` (default 700) sets the pause
  between turns so you can follow along.
- Running the demo again registers `planner-xxxx` / `worker-xxxx`, since names are unique.
- The script prints a link filtered to its own thread (`/ui/?thread=order-...`).

## The page (`public/index.html`)

A single static file served by the hub at `/ui/`, no build step.

- Live log from `GET /admin/stream` (read with `fetch`, so it can send the admin token).
- Sidebar from `GET /admin/overview`: agents with online dot and last seen, channels with
  member counts, and threads seen in the log.
- Click an agent, channel, thread, or any tag on a message to filter; the filter is kept in
  the URL (`?agent=`, `?channel=`, `?thread=`) so views can be shared.
- Send as `admin` to any agent or channel (`#all` broadcasts) from the bottom bar. While a
  thread is selected, the message joins that thread.
- If the hub runs with `HUB_ADMIN_TOKEN`, paste it in the "admin token" box (kept in
  localStorage).
