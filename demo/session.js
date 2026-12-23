const el = (id) => document.getElementById(id);
let session = sessionStorage.getItem("stock"),
  last,
  busy = false;
async function send(action, value = 0, key = crypto.randomUUID()) {
  if (busy) return;
  busy = true;
  el("status").textContent = "Connecting…";
  if (["reserve", "ship", "cancel"].includes(action))
    last = [action, value, key];
  try {
    const r = await fetch("/api/blackbox/session", {
      method: "POST",
      headers: {
        "X-Sandbox": "1",
        "X-Session": session || "",
        "X-Request": key,
        "X-Command": action,
        "X-Value": String(value),
      },
    });
    const data = await r.json();
    if (data.error) {
      if (r.status === 410) {
        sessionStorage.removeItem("stock");
        el("desk").hidden = true;
      }
      el("status").textContent = data.error;
      return;
    }
    if (action === "open") last = null;
    session = data.id;
    sessionStorage.setItem("stock", session);
    el("desk").hidden = false;
    el("open").textContent = "New session";
    el("stock").textContent = data.available + " / 12";
    el("status").textContent =
      r.status +
      " · " +
      data.message +
      " Expires " +
      new Date(data.expires).toLocaleTimeString();
    el("list").textContent = data.orders.length ? "" : "No orders yet.";
    for (const o of data.orders.reverse()) {
      const row = document.createElement("p");
      row.textContent =
        "#" + o.number + " · " + o.units + " units · " + o.status + " ";
      if (o.status === "Reserved")
        for (const c of ["Ship", "Cancel"]) {
          const b = document.createElement("button");
          b.textContent = c;
          b.onclick = () => send(c.toLowerCase(), o.number);
          row.append(b);
        }
      el("list").append(row);
    }
    el("events").replaceChildren(
      ...data.events.map((e) => {
        const row = document.createElement("p");
        row.textContent =
          e.key.slice(0, 8) +
          " / " +
          e.action +
          " #" +
          e.number +
          " · " +
          e.stock +
          " available";
        return row;
      }),
    );
  } catch {
    el("status").textContent =
      "Connection lost. Refresh to check stock before retrying.";
  } finally {
    busy = false;
    el("retry").disabled = !last;
  }
}
for (const c of ["open", "read"]) el(c).onclick = () => send(c);
el("reserve").onclick = () => {
  if (el("qty").reportValidity()) send("reserve", Number(el("qty").value));
};
el("retry").onclick = () => send(...last);
if (session) send("read");
