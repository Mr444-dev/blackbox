"use strict";
(() => {
  const by = (id) => document.getElementById(id);
  const node = (tag, text) => {
    const n = document.createElement(tag);
    n.textContent = text;
    return n;
  };
  let token = "",
    active = null,
    timer,
    selected;
  function disconnect() {
    token = "";
    selected = null;
    active?.abort();
    clearTimeout(timer);
    by("session").hidden = by("stop").hidden = true;
    by("key").value = "";
    by("login").hidden = false;
    for (const id of [
      "delivery",
      "inventory",
      "events",
      "context",
      "orderlist",
    ])
      by(id).replaceChildren();
    by("status").textContent = "Disconnected";
  }
  async function get(path, signal) {
    const response = await fetch("/api/v1/" + path, {
      headers: { "X-API-Key": token },
      cache: "no-store",
      redirect: "error",
      signal,
    });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }
  async function refresh() {
    clearTimeout(timer);
    active?.abort();
    const request = new AbortController();
    active = request;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
    try {
      const state = await get("operations", signal);
      if (request.signal.aborted) return;
      const target =
        state.orders.find((o) => o.id === selected) || state.orders[0];
      const trace = target
        ? await get(
            "workflows/" + encodeURIComponent(target.id) + "/trace",
            signal,
          )
        : null;
      if (request.signal.aborted) return;
      selected = target?.id;
      by("delivery").replaceChildren();
      for (const [name, value] of Object.entries({
        ...state.delivery,
        inbox: state.inbox,
        DLQ: state.deadLetters,
      })) {
        const div = node("div", name);
        div.prepend(node("strong", value));
        by("delivery").append(div);
      }
      const stock = state.inventory;
      by("inventory").textContent =
        "Stock · " +
        stock.available +
        " available / " +
        stock.allocated +
        " reserved / " +
        stock.consumed +
        " consumed";
      by("orderlist").replaceChildren(
        ...state.orders.map((order) => {
          const row = node("button", "");
          row.className = "orderrow";
          row.setAttribute("aria-pressed", String(order.id === selected));
          row.append(
            node("code", order.id.slice(0, 8)),
            node("b", order.status),
            node("span", "v" + order.version),
          );
          row.onclick = () => {
            selected = order.id;
            refresh();
          };
          return row;
        }),
      );
      by("context").textContent = trace
        ? trace.workflowId +
          " · " +
          trace.window.matched +
          " matched" +
          (trace.truncated ? " · first 100 only" : "")
        : "No workflows yet";
      by("events").replaceChildren(
        ...(trace?.events || []).map((e) => {
          const div = node("div", "");
          div.className = "trace-row";
          div.append(
            node("b", e.eventType),
            node("span", e.dispatch + " · retries " + e.retries),
            node(
              "code",
              e.matches === null
                ? "No receipt"
                : e.matches
                  ? "Matched"
                  : "Mismatch",
            ),
          );
          return div;
        }),
      );
      by("login").hidden = true;
      by("session").hidden = by("stop").hidden = false;
      by("status").textContent =
        "Connected · " + new Date(state.at).toLocaleTimeString();
    } catch (error) {
      if (request.signal.aborted) return;
      if (by("session").hidden || ["401", "403"].includes(error.message)) {
        disconnect();
        by("status").textContent =
          "Connection failed. Check the local API and key.";
        return;
      }
      by("status").textContent =
        "Refresh failed. Displaying the previous snapshot.";
    }
    if (token && !request.signal.aborted) timer = setTimeout(refresh, 5000);
  }
  by("connect").onclick = () => {
    token = by("key").value;
    by("key").value = "";
    if (token) refresh();
  };
  by("stop").onclick = disconnect;
  by("refresh").onclick = refresh;
  window.addEventListener("pagehide", disconnect);
})();
