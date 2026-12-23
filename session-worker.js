const reply = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export async function sandbox(request, env) {
  const h = request.headers;
  if (
    request.method !== "POST" ||
    h.get("Origin") !== new URL(request.url).origin ||
    h.get("X-Sandbox") !== "1"
  )
    return reply({ error: "Use the sandbox console." }, 403);
  const action = h.get("X-Command"),
    key = h.get("X-Request"),
    value = Number(h.get("X-Value"));
  const id = action === "open" ? crypto.randomUUID() : h.get("X-Session");
  if (
    !uuid.test(id) ||
    !["open", "read", "reserve", "ship", "cancel"].includes(action) ||
    !uuid.test(key) ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 32
  )
    return reply({ error: "Invalid command" }, 400);
  return env.ORDERS.get(env.ORDERS.idFromName(id)).fetch("https://internal/", {
    method: "POST",
    body: JSON.stringify({ id, action, key, value }),
  });
}
export class OrderSession {
  constructor(ctx) {
    this.store = ctx.storage;
  }
  async alarm() {
    await this.store.delete("state");
  }
  async fetch(req) {
    const { id, action, key, value } = await req.json();
    const now = Date.now();
    if (action === "open") await this.store.setAlarm(now + 900000);
    return this.store.transactionSync(() => {
      const kv = this.store.kv;
      let state = kv.get("state");
      if (!state && action === "open")
        state = {
          expires: now + 900000,
          available: 12,
          orders: [],
          events: [],
        };
      if (!state || now >= state.expires)
        return reply({ error: "Session expired. Start a new session." }, 410);
      const result = (message, status = 200) =>
        reply({ id, ...state, message }, status);
      const prior = state.events.find((e) => e.key === key);
      if (prior)
        return prior.action === action && prior.value === value
          ? result("Duplicate ignored. Stock unchanged.")
          : result("Request key conflict.", 409);
      if (action !== "open" && action !== "read") {
        let order = state.orders.find((o) => o.number === value);
        if (action === "reserve") {
          if (!value || value > state.available)
            return result("Insufficient stock or invalid quantity.", 409);
          if (state.orders.length >= 32)
            return result("Order limit reached. Start another session.", 409);
          order = {
            number: state.orders.length + 1,
            units: value,
            status: "Reserved",
          };
          state.orders.push(order);
          state.available -= value;
        } else {
          if (order?.status !== "Reserved")
            return result("Only reserved orders can change.", 409);
          order.status = action === "ship" ? "Shipped" : "Cancelled";
          if (action === "cancel") state.available += order.units;
        }
        state.events.unshift({
          key,
          action,
          value,
          number: order.number,
          stock: state.available,
        });
      }
      if (action !== "read") kv.put("state", state);
      return result("Session connected.");
    });
  }
}
