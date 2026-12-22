"use strict";
(() => {
  const file = document.getElementById("file");
  const notice = document.getElementById("notice");
  const output = document.getElementById("snapshot");
  const count = (n) => Number.isSafeInteger(n) && n >= 0;
  const uuid = (id) =>
    typeof id === "string" &&
    /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);
  const timestamp = (s) =>
    typeof s === "string" && s.length <= 40 && Number.isFinite(Date.parse(s));
  const status = (s) =>
    typeof s === "string" && /^[a-z][a-z0-9.]{0,63}$/i.test(s);
  function validRow(r) {
    return (
      r &&
      uuid(r.eventId) &&
      status(r.eventType) &&
      count(r.retries) &&
      ["Pending", "Processing", "Published", "Failed"].includes(r.dispatch) &&
      timestamp(r.createdAt) &&
      (r.publishedAt === null || timestamp(r.publishedAt)) &&
      (r.receivedAt === null
        ? r.matches === null
        : timestamp(r.receivedAt) && typeof r.matches === "boolean")
    );
  }

  function show(data) {
    const stock = data?.stock;
    if (
      stock !== undefined &&
      (!stock ||
        !count(stock.activeUnits) ||
        !count(stock.releasedUnits) ||
        !count(stock.consumedUnits))
    )
      throw new Error("Invalid stock");
    if (
      data?.schema !== "blackbox.workflow.v1" ||
      !uuid(data.workflowId) ||
      !status(data.workflowStatus) ||
      !count(data.version) ||
      !count(data.projected) ||
      typeof data.truncated !== "boolean" ||
      !Array.isArray(data.events) ||
      data.events.length > 100 ||
      !data.events.every(validRow)
    ) {
      throw new Error("Invalid snapshot");
    }
    const list = document.createDocumentFragment();
    const categories = {
      matched: "Matched",
      mismatched: "Payload differs",
      publishedWithoutReceipt: "Published without receipt",
      failedWithoutReceipt: "Dispatch failed",
      awaitingDispatch: "Pending dispatch",
    };
    function classify(event) {
      if (event.matches !== null)
        return event.matches ? "matched" : "mismatched";
      if (event.dispatch === "Published") return "publishedWithoutReceipt";
      if (event.dispatch === "Failed") return "failedWithoutReceipt";
      return "awaitingDispatch";
    }
    const counts = Object.fromEntries(
      Object.keys(categories).map((k) => [k, 0]),
    );
    for (const event of data.events) counts[classify(event)]++;
    if (
      data.window !== undefined &&
      (!data.window ||
        data.window.count !== data.events.length ||
        Object.keys(counts).some((k) => data.window[k] !== counts[k]))
    )
      throw new Error("Trace totals disagree");
    const filters = document.createElement("div");
    filters.className = "filters";
    for (const [key, label] of Object.entries({
      all: "All visible",
      ...categories,
    })) {
      const button = document.createElement("button");
      button.textContent =
        label + " · " + (key === "all" ? data.events.length : counts[key]);
      button.setAttribute("aria-pressed", String(key === "all"));
      button.onclick = () => {
        for (const other of filters.children)
          other.setAttribute("aria-pressed", String(other === button));
        for (const row of output.querySelectorAll(".trace-row"))
          row.hidden = key !== "all" && row.dataset.category !== key;
      };
      filters.append(button);
    }
    list.append(filters);
    if (stock) {
      const summary = document.createElement("p");
      summary.textContent =
        "Inventory · " +
        stock.activeUnits +
        " reserved · " +
        stock.consumedUnits +
        " consumed · " +
        stock.releasedUnits +
        " released";
      list.append(summary);
      if (
        stock.activeUnits &&
        ["Completed", "Failed", "Cancelled"].includes(data.workflowStatus)
      ) {
        const warning = document.createElement("strong");
        warning.className = "warn";
        warning.textContent =
          "Review stock. This terminal workflow still holds reserved units.";
        list.append(warning);
      }
    }
    for (const event of data.events) {
      const row = document.createElement("div");
      row.className = "trace-row";
      row.dataset.category = classify(event);
      const identity = document.createElement("code");
      identity.textContent =
        event.eventType + " · " + event.eventId.slice(0, 8);
      const dispatch = document.createElement("span");
      dispatch.textContent = event.dispatch + " · retries " + event.retries;
      const receipt = document.createElement("strong");
      receipt.className = event.matches ? "good" : "warn";
      receipt.textContent =
        event.matches === null
          ? "No receipt"
          : event.matches
            ? "Payload matches"
            : "Payload differs";
      const times = document.createElement("span");
      times.className = "mini";
      times.textContent =
        "Outbox " +
        event.createdAt +
        " · Published " +
        (event.publishedAt || "unknown") +
        " · Inbox " +
        (event.receivedAt || "unknown");
      row.append(identity, dispatch, receipt, times);
      list.append(row);
    }
    output.replaceChildren(list);
    document.getElementById("clear").hidden = false;
    notice.textContent =
      data.workflowStatus +
      " · v" +
      data.version +
      " · " +
      data.projected +
      " projected events · " +
      (data.truncated
        ? "first 100 Outbox rows only"
        : data.events.length + " Outbox rows") +
      " · " +
      data.workflowId;
  }

  function clearTrace() {
    file.value = "";
    notice.textContent = "";
    output.replaceChildren();
    document.getElementById("clear").hidden = true;
  }
  document.getElementById("clear").onclick = clearTrace;
  document.getElementById("sample").onclick = () => {
    clearTrace();
    const id = (n) =>
      String(n).padStart(8, "0") + "-1234-4555-8000-000000000001";
    const stamp = (s) => "2026-10-01T10:00:0" + s + "Z";
    const events = [
      "WorkflowCreated",
      "WorkflowValidated",
      "ResourceReserved",
      "ProcessingStarted",
    ].map((eventType, i) => ({
      eventId: id(i + 1),
      eventType,
      retries: i === 3 ? 3 : 0,
      dispatch: i === 3 ? "Failed" : "Published",
      createdAt: stamp(i),
      publishedAt: i === 3 ? null : stamp(i + 1),
      receivedAt: i < 2 ? stamp(i + 2) : null,
      matches: i < 2 ? i === 0 : null,
    }));
    show({
      schema: "blackbox.workflow.v1",
      workflowId: id(10),
      workflowStatus: "Processing",
      version: 4,
      projected: 1,
      truncated: false,
      events,
      stock: { activeUnits: 2, releasedUnits: 0, consumedUnits: 0 },
    });
    notice.textContent = "Synthetic sample · " + notice.textContent;
  };
  file.onchange = async () => {
    document.getElementById("clear").hidden = true;
    const current = file.files[0];
    output.replaceChildren();
    notice.textContent = "";
    if (!current) return;
    if (current.size > 256 * 1024) {
      notice.textContent =
        "File exceeds 256 KiB. Choose a workflow trace from Blackbox.";
      return;
    }
    try {
      const content = await current.text();
      if (current === file.files[0]) show(JSON.parse(content));
    } catch {
      if (current === file.files[0])
        notice.textContent =
          "Cannot read this file. Choose a blackbox.workflow.v1 JSON snapshot.";
    }
  };
})();
