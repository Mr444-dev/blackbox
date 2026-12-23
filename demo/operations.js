"use strict";
(() => {
  const data = window.blackboxRun;
  const by = (id) => document.getElementById(id);
  const node = (tag, text, cls = "") => {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  };
  if (!data) {
    by("runMeta").textContent =
      "The recorded run is unavailable. Use the replay below.";
    return;
  }
  const {
    paused,
    recovered,
    observations,
    requests,
    traces,
    spans,
    partitions,
    batches,
  } = data;
  const short = (id) => id.slice(0, 8);
  const fmt = (ms) =>
    Number(ms.toFixed(2)).toLocaleString("en-US", { maximumFractionDigits: 2 });
  const points = [
    {
      at: paused.at,
      queued: paused.delivery.queued,
      published: paused.delivery.published,
      inbox: paused.inbox,
    },
    ...observations,
  ];
  by("runMeta").textContent =
    paused.at.slice(0, 10) +
    " · .NET 10 / PostgreSQL / Kafka · " +
    traces.length +
    " orders";
  by("origin").href =
    "https://github.com/Mr444-dev/blackbox/actions/runs/" + data.run;
  const scrub = by("scrub");
  scrub.max = points.length - 1;
  function frame(index) {
    const p = points[index];
    by("queue").textContent = p.queued;
    by("publishes").textContent = p.published;
    by("receipts").textContent = p.inbox;
    by("phase").textContent =
      index === 0
        ? "Worker stopped"
        : index === points.length - 1
          ? "Recovered"
          : "Restarting";
    by("elapsed").textContent =
      "+" +
      ((Date.parse(p.at) - Date.parse(paused.at)) / 1000).toFixed(2) +
      " s";
    by("progress").replaceChildren(
      ...Array.from({ length: paused.delivery.queued }, (_, i) =>
        node(
          "i",
          "",
          i < p.inbox ? "confirmed" : i < p.published ? "sent" : "",
        ),
      ),
    );
    scrub.value = index;
  }
  let timer;
  function stop() {
    clearInterval(timer);
    timer = null;
    by("restartWorker").textContent = "Replay recovery";
  }
  by("restartWorker").onclick = () => {
    if (timer) {
      stop();
      return;
    }
    frame(0);
    by("restartWorker").textContent = "Pause replay";
    timer = setInterval(() => {
      const i = Number(scrub.value) + 1;
      frame(i);
      if (i === points.length - 1) stop();
    }, 1050);
  };
  scrub.oninput = () => {
    stop();
    frame(Number(scrub.value));
  };
  frame(points.length - 1);
  const stock = recovered.inventory;
  for (const [key, label] of [
    ["available", "Available"],
    ["allocated", "Reserved"],
    ["consumed", "Consumed"],
  ]) {
    const div = node("div", label);
    div.prepend(node("strong", stock[key]));
    by("stock").append(div);
    const bar = node("i", "");
    bar.style.flex = String(stock[key]);
    by("stockBar").append(bar);
  }
  by("stockInfo").textContent =
    traces.filter((t) => t.workflowStatus === "Completed").length +
    " completed orders · " +
    recovered.deadLetters +
    " unreplayed dead letter" +
    (recovered.deadLetters === 1 ? "" : "s");
  function view(id) {
    document.querySelectorAll("[data-view]").forEach((b) => {
      by(b.dataset.view).hidden = id !== b.dataset.view;
      b.setAttribute("aria-pressed", String(id === b.dataset.view));
    });
  }
  for (const button of document.querySelectorAll("[data-view]"))
    button.onclick = () => view(button.dataset.view);
  function inspect(t, button) {
    for (const item of by("orderlist").children)
      item.setAttribute("aria-pressed", String(item === button));
    by("selected").textContent = "#" + short(t.workflowId);
    by("reservation").textContent =
      t.stock.activeUnits +
      " reserved · " +
      t.stock.consumedUnits +
      " consumed · " +
      t.stock.releasedUnits +
      " released";
    by("requestIds").textContent = requests[t.workflowId]
      .map((r) => r.action + " · " + r.trace)
      .join("\n");
    by("timeline").replaceChildren();
    const max = Math.max(
      ...t.events.map((e) => {
        const s = spans[e.eventId];
        return s.publishUs + s.consumeUs;
      }),
      1,
    );
    for (const e of t.events) {
      const s = spans[e.eventId];
      const item = node("button", e.eventType.replace(/\.v\d+$/, ""), "event");
      const bar = node("span", "");
      for (const us of [s.publishUs, s.consumeUs]) {
        const chunk = node("i", "");
        chunk.style.width = (100 * us) / max + "%";
        bar.append(chunk);
      }
      item.append(bar);
      item.onclick = () => {
        for (const entry of by("timeline").children)
          entry.setAttribute("aria-pressed", String(entry === item));
        by("spanDetail").textContent = [
          s.topic + " · P" + s.partition + " / offset " + s.offset,
          "Trace  " + s.trace,
          "Send   " + s.producer + "  " + fmt(s.publishUs / 1000) + " ms",
          "Read   " + s.consumer + "  " + fmt(s.consumeUs / 1000) + " ms",
          "Receipt " +
            (e.matches ? "matched" : "check") +
            " · " +
            e.retries +
            " retries",
        ].join("\n");
      };
      by("timeline").append(item);
    }
    by("timeline").firstChild.click();
    if (
      button.offsetTop < by("orderlist").scrollTop ||
      button.offsetTop + button.offsetHeight >
        by("orderlist").scrollTop + by("orderlist").clientHeight
    )
      by("orderlist").scrollTop = button.offsetTop;
  }
  const filter = by("filter");
  for (const status of new Set(traces.map((t) => t.workflowStatus)))
    filter.add(new Option(status, status));
  function list(id) {
    const result = traces.filter(
      (t) => !filter.value || t.workflowStatus === filter.value,
    );
    by("orderCount").textContent = result.length;
    by("orderlist").replaceChildren();
    for (const t of result) {
      const row = node("button", "", "orderrow");
      row.append(
        node("code", "#" + short(t.workflowId)),
        node("b", t.workflowStatus, t.workflowStatus),
        node("span", t.window.matched + " / " + t.window.count),
      );
      row.onclick = () => inspect(t, row);
      by("orderlist").append(row);
      if (t.workflowId === id || (!id && t === result[0])) inspect(t, row);
    }
  }
  list();
  filter.onchange = () => list();
  for (const p of partitions) {
    const row = node("article", "");
    row.append(
      node("b", p.topic + " · P" + p.partition),
      node(
        "p",
        "Committed " + p.committed + " / end " + p.end + " · lag " + p.lag,
      ),
    );
    by("partitions").append(row);
  }
  const retry = traces.find((t) =>
    requests[t.workflowId].some((r) => r.action.includes("3 attempts")),
  );
  const fault = traces.find((t) =>
    requests[t.workflowId].some((r) => r.action === "Dispatch failed"),
  );
  for (const [label, value] of [
    ["Broker retries", recovered.delivery.retries],
    ["Failed publishes", recovered.delivery.failed],
    ["Carrier retry attempts", retry ? 2 : 0],
    ["Unreplayed dead letters", recovered.deadLetters],
  ]) {
    const row = node("p", label);
    row.append(node("b", value));
    by("exceptions").append(row);
  }
  for (const [t, label] of [
    [fault, "Failed dispatch"],
    [retry, "Recovered dispatch"],
  ]) {
    if (!t) continue;
    const button = node("button", label + " · #" + short(t.workflowId) + " →");
    button.onclick = () => {
      view("orders");
      filter.value = "";
      list(t.workflowId);
      by("requestList").open = true;
      by("selected").scrollIntoView({ block: "center" });
    };
    by("exceptions").append(button);
  }
  const series = batches.map((b) => {
    const sorted = [...b.ms].sort((a, b) => a - b);
    return {
      ...b,
      percentiles: [50, 95, 99].map(
        (q) => sorted[Math.ceil((q * sorted.length) / 100) - 1],
      ),
    };
  });
  const peak = Math.max(...series.flatMap((b) => b.percentiles));
  for (const b of series) {
    const block = node("article", "");
    const label =
      b.clients +
      " client" +
      (b.clients === 1 ? "" : "s") +
      " · " +
      b.ms.length +
      " reads";
    block.append(node("b", label));
    b.percentiles.forEach((v, i) => {
      const line = node("div", ["p50", "p95", "p99"][i], "metric");
      const meter = node("meter", "");
      meter.max = peak;
      meter.value = v;
      line.append(meter, node("b", fmt(v) + " ms"));
      block.append(line);
    });
    by("latency").append(block);
    const rate = node("article", label);
    rate.append(node("strong", fmt(b.ms.length / b.seconds) + " req/s"));
    by("throughput").append(rate);
  }
})();
