'use strict';
(() => {
  const file = document.getElementById('file');
  const notice = document.getElementById('notice');
  const output = document.getElementById('snapshot');
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const uuid = id => typeof id === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);
  const timestamp = s => typeof s === 'string' && s.length <= 40 && Number.isFinite(Date.parse(s));
  const status = s => typeof s === 'string' && /^[a-z][a-z0-9.]{0,63}$/i.test(s);
  function validRow(r) {
    return r && uuid(r.eventId) && status(r.eventType) && count(r.retries) &&
      ['Pending', 'Processing', 'Published', 'Failed'].includes(r.dispatch) &&
      timestamp(r.createdAt) && (r.publishedAt === null || timestamp(r.publishedAt)) &&
      (r.receivedAt === null ? r.matches === null : timestamp(r.receivedAt) && typeof r.matches === 'boolean');
  }

  function show(data) {
    const stock = data?.stock;
    if (stock !== undefined && (!stock || !count(stock.activeUnits) ||
        !count(stock.releasedUnits) || !count(stock.consumedUnits))) throw new Error('Invalid stock');
    if (data?.schema !== 'blackbox.workflow.v1' || !uuid(data.workflowId) ||
        !status(data.workflowStatus) || !count(data.version) || !count(data.projected) ||
        typeof data.truncated !== 'boolean' || !Array.isArray(data.events) ||
        data.events.length > 100 || !data.events.every(validRow)) {
      throw new Error('Invalid snapshot');
    }
    const list = document.createDocumentFragment();
    if (stock) {
      const summary = document.createElement('p');
      summary.textContent = 'Inventory · ' + stock.activeUnits + ' reserved · ' +
        stock.consumedUnits + ' consumed · ' + stock.releasedUnits + ' released';
      list.append(summary);
      if (stock.activeUnits && ['Completed', 'Failed', 'Cancelled'].includes(data.workflowStatus)) {
        const warning = document.createElement('strong');
        warning.className = 'warn';
        warning.textContent = 'Review stock. This terminal workflow still holds reserved units.';
        list.append(warning);
      }
    }
    for (const event of data.events) {
      const row = document.createElement('div');
      row.className = 'trace-row';
      const identity = document.createElement('code');
      identity.textContent = event.eventType + ' · ' + event.eventId.slice(0, 8);
      const dispatch = document.createElement('span');
      dispatch.textContent = event.dispatch + ' · retries ' + event.retries;
      const receipt = document.createElement('strong');
      receipt.className = event.matches ? 'good' : 'warn';
      receipt.textContent = event.matches === null ? 'No receipt' : event.matches ? 'Payload matches' : 'Payload differs';
      const times = document.createElement('span');
      times.className = 'mini';
      times.textContent = 'Outbox ' + event.createdAt + ' · Published ' + (event.publishedAt || 'unknown') +
        ' · Inbox ' + (event.receivedAt || 'unknown');
      row.append(identity, dispatch, receipt, times);
      list.append(row);
    }
    output.replaceChildren(list);
    notice.textContent = data.workflowStatus + ' · v' + data.version + ' · ' + data.projected +
      ' projected events · ' + (data.truncated ? 'first 100 Outbox rows only' : data.events.length + ' Outbox rows') +
      ' · ' + data.workflowId;
  }

  file.onchange = async () => {
    const current = file.files[0];
    output.replaceChildren();
    notice.textContent = '';
    if (!current) return;
    if (current.size > 256 * 1024) {
      notice.textContent = 'File exceeds 256 KiB. Choose a workflow trace from Blackbox.';
      return;
    }
    try {
      const content = await current.text();
      if (current === file.files[0]) show(JSON.parse(content));
    } catch {
      if (current === file.files[0]) notice.textContent = 'Cannot read this file. Choose a blackbox.workflow.v1 JSON snapshot.';
    }
  };
})();
