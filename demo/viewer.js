'use strict';
const $ = (id) => document.getElementById(id);

let deliveries, pending;
function reset() {
  deliveries = [{ event: 1 }, { event: 1 }];
  pending = null;
  $('mode').value = 'event';
  render();
}
function render() {
  const stable = $('mode').value === 'event';
  const receipts = new Set();
  const events = new Set();
  const log = document.createDocumentFragment();
  deliveries.forEach(({ event, rollback }, index) => {
    const offset = 8420 + index;
    const key = stable ? event : offset;
    const duplicate = receipts.has(key);
    const repeated = events.has(event);
    if (!rollback && !duplicate) {
      receipts.add(key);
      events.add(event);
    }
    const row = document.createElement('div');
    row.className = 'entry';
    row.setAttribute('role', 'listitem');
    const id = document.createElement('code');
    id.textContent = 'evt-' + String(event).padStart(3, '0');
    const record = document.createElement('span');
    record.textContent = 'Offset ' + offset;
    const result = document.createElement('b');
    result.className = rollback ? 'warn' : duplicate ? 'good' : repeated ? 'bad' : '';
    result.textContent = rollback
      ? 'Rolled back'
      : duplicate
        ? 'Duplicate ignored'
        : repeated
          ? 'Applied again'
          : 'Applied';
    row.append(id, record, result);
    log.prepend(row);
  });
  $('log').replaceChildren(log);
  $('log').scrollTop = 0;
  const sent = new Set(deliveries.map((d) => d.event)).size;
  $('events').textContent = sent + (sent === 1 ? ' event' : ' events');
  $('sends').textContent = deliveries.length + ' records';
  $('writes').textContent = receipts.size + (receipts.size === 1 ? ' receipt' : ' receipts');
  $('effects').textContent = receipts.size;
  $('badge').textContent = receipts.size > events.size ? 'Duplicate writes' : 'Once per event';
  $('badge').classList.toggle('bad', receipts.size > events.size);
  $('explain').textContent = pending
    ? 'Both the receipt and the projection rolled back. Retry this event to apply it once.'
    : stable
      ? 'The repeated event ID matches the stored receipt. Each new Kafka offset leaves the projection unchanged.'
      : 'An offset identifies a record. Republishing the same event gives it another offset and repeats the write.';
  $('retry').disabled = pending === null;
  $('fail').disabled = pending !== null;
}
$('mode').onchange = render;
$('restart').onclick = reset;
$('replay').onclick = () => {
  deliveries.push({ event: 1 });
  render();
};
$('fail').onclick = () => {
  pending = deliveries.length + 1;
  deliveries.push({ event: pending, rollback: true });
  render();
};
$('retry').onclick = () => {
  deliveries.push({ event: pending });
  pending = null;
  render();
};
reset();
