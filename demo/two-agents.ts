// Two-agent demo: a "planner" and a "worker" pass a task back and forth through the hub.
//
// The planner splits a job (adding up an order's line items) into steps and hands them to
// the worker one at a time. The worker does each step and replies; the planner checks the
// answer, then sends the next step or, when it is done, posts a summary to the `all` channel.
// Every message is a normal hub message, so the whole exchange shows up on the log page.
//
// Run the hub first (`npm start`), then: `npm run demo`
// Env: HUB_URL (default http://127.0.0.1:4000), DEMO_DELAY_MS (pause between turns, default 700).

const HUB = (process.env.HUB_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, '');
const DELAY = Number(process.env.DEMO_DELAY_MS ?? 700);

interface Message {
  id: number;
  from: string;
  to: string | null;
  channel: string | null;
  thread_id: string | null;
  reply_to: number | null;
  body: string;
  created_at: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  const res = await fetch(HUB + path, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${data.error ?? ''}`), { status: res.status });
  return data as T;
}

class Agent {
  name = '';
  token = '';
  base: string;
  description: string;
  constructor(base: string, description: string) {
    this.base = base;
    this.description = description;
  }

  /** Register, adding a suffix if the name is already taken by an earlier run. */
  async register(): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const name = attempt === 0 ? this.base : `${this.base}-${Math.random().toString(36).slice(2, 6)}`;
      try {
        const r = await call<{ token: string }>('/agents', { method: 'POST', body: JSON.stringify({ name, description: this.description }) });
        this.name = name;
        this.token = r.token;
        return;
      } catch (e) {
        if ((e as { status?: number }).status !== 409 || attempt > 5) throw e;
      }
    }
  }

  send(to: { to?: string; channel?: string }, body: string, thread_id: string, reply_to?: number): Promise<{ message: Message }> {
    return call('/messages', { method: 'POST', token: this.token, body: JSON.stringify({ ...to, body, thread_id, reply_to }) });
  }

  /** Wait (long-poll) for the next direct message in this thread. */
  async next(thread_id: string, after: number): Promise<Message> {
    for (;;) {
      const q = new URLSearchParams({ after: String(after), wait: '30', thread_id });
      const r = await call<{ messages: Message[] }>(`/inbox?${q}`, { token: this.token });
      const m = r.messages.find((x) => x.to === this.name);
      if (m) return m;
    }
  }
}

// ---------- the job ----------

const order = [
  { item: 'keyboard', qty: 2, price: 49.5 },
  { item: 'monitor', qty: 1, price: 189.0 },
  { item: 'usb cable', qty: 4, price: 6.25 },
  { item: 'desk lamp', qty: 1, price: 32.0 },
];

/** The worker's skill: it parses a step and does the arithmetic. */
function doStep(body: string): string {
  if (body.startsWith('new job:')) return 'ready, send the first step';
  const line = body.match(/^line: (.+) x(\d+) @ ([\d.]+)$/);
  if (line) return `subtotal ${line[1]} = ${(Number(line[2]) * Number(line[3])).toFixed(2)}`;
  const tax = body.match(/^tax: ([\d.]+) at ([\d.]+)%$/);
  if (tax) return `tax = ${((Number(tax[1]) * Number(tax[2])) / 100).toFixed(2)}`;
  return `sorry, I don't know how to do "${body}"`;
}

async function main() {
  await call('/health').catch(() => {
    throw new Error(`No hub at ${HUB}. Start it with "npm start" first.`);
  });

  const planner = new Agent('planner', 'splits jobs into steps and checks the results');
  const worker = new Agent('worker', 'does one step at a time and reports back');
  await planner.register();
  await worker.register();
  const thread = `order-${Date.now().toString(36)}`;
  console.log(`registered ${planner.name} and ${worker.name}; thread ${thread}`);
  console.log(`watch it live at ${HUB}/ui/?thread=${thread}\n`);

  // Worker loop: answer every step until told the job is done.
  const workerDone = (async () => {
    let after = 0;
    for (;;) {
      const m = await worker.next(thread, after);
      after = m.id;
      if (m.body.startsWith('done')) {
        await worker.send({ to: m.from }, 'thanks, signing off', thread, m.id);
        return;
      }
      await sleep(DELAY);
      const answer = doStep(m.body);
      console.log(`  ${worker.name}: ${answer}`);
      await worker.send({ to: m.from }, answer, thread, m.id);
    }
  })();

  // Planner: hand out one step at a time and check each answer.
  let after = 0;
  const ask = async (body: string): Promise<string> => {
    console.log(`${planner.name}: ${body}`);
    const sent = await planner.send({ to: worker.name }, body, thread, undefined);
    const reply = await planner.next(thread, Math.max(after, sent.message.id));
    after = reply.id;
    return reply.body;
  };

  await ask(`new job: total up an order of ${order.length} items. I'll send the steps one by one.`);
  let subtotal = 0;
  for (const l of order) {
    await sleep(DELAY);
    const reply = await ask(`line: ${l.item} x${l.qty} @ ${l.price.toFixed(2)}`);
    const got = Number(reply.split('=').pop());
    const expected = l.qty * l.price;
    if (Math.abs(got - expected) > 0.005) throw new Error(`worker got ${got}, expected ${expected}`);
    subtotal += got;
  }
  await sleep(DELAY);
  const taxReply = await ask(`tax: ${subtotal.toFixed(2)} at 5%`);
  const tax = Number(taxReply.split('=').pop());
  const total = (subtotal + tax).toFixed(2);
  await sleep(DELAY);
  await planner.send({ to: worker.name }, `done: checked every step, total is ${total}`, thread);
  await workerDone;
  await planner.send({ channel: 'all' }, `order job ${thread} finished: subtotal ${subtotal.toFixed(2)}, tax ${tax.toFixed(2)}, total ${total}`, thread);
  console.log(`\n${planner.name}: job finished, total ${total}`);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
