"use strict";
const $ = (id) => document.getElementById(id);

const glyphs = {
  box: "M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5M12 12v10M7 5l9 5",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  network: "M4 3h6v6H4z M14 15h6v6h-6z M4 15h6v6H4z M7 9v6m0-3h10v3",
  reset: "M4 10a8 8 0 1 1 2 8 M4 4v6h6",
  send: "M3 4l18 8-18 8 3-8z M6 12h14",
  conflict: "M12 3 2 21h20L12 3z M12 9v5m0 3v.2",
  undo: "M9 5l-6 6 6 6 M3 11h11a6 6 0 0 1 6 6v2",
  settings: "M3 7h6m4 0h8M3 17h10m4 0h4 M9 5h4v4H9zM13 15h4v4h-4z",
  list: "M3 6h2m4 0h12M3 12h2m4 0h12M3 18h2m4 0h12",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
};
for (const slot of document.querySelectorAll("[data-icon]")) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", glyphs[slot.dataset.icon]);
  svg.append(path);
  slot.replaceWith(svg);
}
const limit = 100;
let deliveries, pending, nextEvent, nextOffset, csv;
function reset() {
  deliveries = [
    { event: 1, offset: 8420 },
    { event: 1, offset: 8421 },
  ];
  nextEvent = 2;
  nextOffset = 8422;
  pending = null;
  $("mode").value = "event";
  render();
}
function render() {
  const stable = $("mode").value === "event";
  const receipts = new Map();
  const conflicts = new Set();
  const events = new Set();
  const log = document.createDocumentFragment();
  csv = [
    "source,key_mode,attempt,event_id,offset,payload_revision,outcome,cumulative_updates",
  ];
  deliveries.forEach(({ event, offset, revision = 1, rollback }, index) => {
    const key = stable ? event : offset;
    const duplicate = receipts.has(key);
    const conflict = duplicate && receipts.get(key) !== revision;
    if (conflict) conflicts.add(key);
    const repeated = events.has(event);
    if (!rollback && !duplicate) {
      receipts.set(key, revision);
      events.add(event);
    }
    const row = document.createElement("div");
    row.className = "delivery";
    const inspect = document.createElement("button");
    inspect.className = "inspect";
    inspect.setAttribute("aria-pressed", "false");
    row.setAttribute("role", "listitem");
    const attempt = document.createElement("span");
    attempt.textContent = String(index + 1).padStart(2, "0");
    const id = document.createElement("code");
    id.textContent =
      "evt-" + String(event).padStart(3, "0") + (revision === 2 ? " *" : "");
    const record = document.createElement("span");
    record.textContent = offset;
    const result = document.createElement("b");
    result.className =
      rollback || conflict
        ? "warn"
        : duplicate
          ? "good"
          : repeated
            ? "bad"
            : "";
    result.textContent = rollback
      ? "Rolled back"
      : conflict
        ? "Quarantined"
        : duplicate
          ? "Duplicate ignored"
          : repeated
            ? "Applied again"
            : "Applied";
    csv.push(
      [
        "synthetic",
        $("mode").value,
        index + 1,
        event,
        offset,
        revision,
        result.textContent,
        receipts.size,
      ].join(","),
    );
    const prior = receipts.get(key);
    const reason = rollback
      ? "The transaction aborted. Neither the receipt nor the projection was committed."
      : conflict
        ? "The existing receipt holds revision " +
          prior +
          ". Revision " +
          revision +
          " is quarantined."
        : duplicate
          ? "This key already has a committed receipt for revision " +
            revision +
            ". No second write."
          : repeated
            ? "A new offset generated a different key for an event already applied."
            : "This key has no prior receipt. The projection and receipt commit together.";
    const decisionKey = stable
      ? "evt-" + String(event).padStart(3, "0")
      : "offset " + offset;
    inspect.onclick = () => {
      for (const item of $("log").querySelectorAll(".inspect"))
        item.setAttribute("aria-pressed", "false");
      inspect.setAttribute("aria-pressed", "true");
      const title = document.createElement("b");
      title.textContent =
        "Attempt " +
        attempt.textContent +
        " · " +
        decisionKey +
        " · revision " +
        revision;
      $("decision").replaceChildren(title, document.createTextNode(reason));
    };
    inspect.append(attempt, id, record, result);
    row.append(inspect);
    log.prepend(row);
  });
  $("log").replaceChildren(log);
  $("log").scrollTop = 0;
  $("log").querySelector(".inspect").click();
  const committed = deliveries.filter((d) => !d.rollback);
  const eventWrites = new Set(committed.map((d) => d.event)).size;
  const offsetWrites = new Set(committed.map((d) => d.offset)).size;
  $("stableCount").textContent = eventWrites;
  $("offsetCount").textContent = offsetWrites;
  $("diff").textContent = offsetWrites - eventWrites;
  $("routeMode").textContent = stable
    ? "Consumer + EventId"
    : "Consumer + offset";
  document.querySelector(".flow").classList.toggle("unsafe", !stable);
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    document
      .querySelectorAll(".unit")
      .forEach((el, i) =>
        el.animate(
          [
            { transform: "translateY(0)" },
            { transform: "translateY(-7px)" },
            { transform: "translateY(0)" },
          ],
          { duration: 420, delay: i * 145 },
        ),
      );
  const sent = new Set(deliveries.map((d) => d.event)).size;
  $("events").textContent = sent + (sent === 1 ? " event" : " events");
  $("sends").textContent = nextOffset - 8420 + " records";
  $("summary").textContent =
    deliveries.length +
    " attempts · " +
    conflicts.size +
    " distinct conflicts held" +
    (deliveries.some((d) => d.revision === 2) ? " · * changed payload" : "");
  $("writes").textContent =
    receipts.size + (receipts.size === 1 ? " receipt" : " receipts");
  $("effects").textContent = receipts.size;
  $("badge").textContent =
    receipts.size > events.size
      ? "Duplicate writes"
      : pending
        ? "Awaiting retry"
        : "Once per event";
  $("badge").classList.toggle("bad", receipts.size > events.size);
  const full = deliveries.length >= limit;
  const explanation = $("explain");
  if (full)
    explanation.textContent =
      "Trace complete. Export CSV or reset to start over.";
  else if (pending)
    explanation.textContent =
      "Receipt and projection rolled back together. Retry offset " +
      pending.offset +
      " to commit both.";
  else if (deliveries.at(-2)?.rollback)
    explanation.textContent =
      "The retry reused the original offset. Only the successful attempt left a receipt.";
  else if (!stable)
    explanation.textContent =
      "A new offset bypasses this key. Even a changed payload with the same event ID is applied again.";
  else if (deliveries.at(-1).revision === 2)
    explanation.textContent =
      "Same ID, different JSON. The consumer keeps the original write and records the conflict once.";
  else
    explanation.textContent =
      "The Inbox recognizes the event ID across offsets. A matching payload adds no new write.";
  if (!pending && deliveries.length === limit - 1)
    explanation.textContent += " One slot left. Rollback needs two.";
  $("retry").hidden = !pending;
  $("fail").hidden = !!pending;
  $("replay").disabled = $("conflict").disabled = full || !!pending;
  $("fail").disabled = deliveries.length >= limit - 1;
}
// The selected section also follows manual scrolling.
const sections = Array.from(document.querySelectorAll("main > section"));
const navigation = document.querySelectorAll('.navgroup a[href^="#"]');
function updateNavigation() {
  const end =
    window.scrollY + window.innerHeight >=
    document.documentElement.scrollHeight - 2;
  const section = end
    ? sections.at(-1)
    : sections.filter((s) => s.getBoundingClientRect().top <= 130).at(-1) ||
      sections[0];
  for (const link of navigation) {
    if (link.hash === "#" + section.id)
      link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("scroll", updateNavigation, { passive: true });
window.addEventListener("resize", updateNavigation);
updateNavigation();
$("mode").onchange = render;
$("restart").onclick = reset;
$("replay").onclick = () => {
  deliveries.push({ event: 1, offset: nextOffset++ });
  render();
};
$("conflict").onclick = () => {
  deliveries.push({ event: 1, offset: nextOffset++, revision: 2 });
  render();
};
$("fail").onclick = () => {
  pending = { event: nextEvent++, offset: nextOffset++ };
  deliveries.push({ ...pending, rollback: true });
  render();
  $("retry").focus();
};
$("retry").onclick = () => {
  deliveries.push(pending);
  pending = null;
  render();
  $("fail").focus();
};
$("export").onclick = () => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([csv.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }),
  );
  link.download = "blackbox-synthetic-" + $("mode").value + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
reset();
