'use strict';
const $ = (id) => document.getElementById(id);

const limit = 100;
let deliveries, pending, nextEvent, nextOffset, csv;
function reset() {
  deliveries = [{ event: 1, offset: 8420 }, { event: 1, offset: 8421 }];
  nextEvent = 2;
  nextOffset = 8422;
  pending = null;
  $('mode').value = 'event';
  render();
}
function render() {
  const stable = $('mode').value === 'event';
  const receipts = new Map();
  const conflicts = new Set();
  const events = new Set();
  const log = document.createDocumentFragment();
  csv = ['source,key_mode,attempt,event_id,offset,payload_revision,outcome,cumulative_updates'];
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
    const row = document.createElement('div');
    row.className = 'entry';
    row.setAttribute('role', 'listitem');
    const attempt = document.createElement('span');
    attempt.textContent = String(index + 1).padStart(2, '0');
    const id = document.createElement('code');
    id.textContent = 'evt-' + String(event).padStart(3, '0') + (revision === 2 ? ' *' : '');
    const record = document.createElement('span');
    record.textContent = offset;
    const result = document.createElement('b');
    result.className = rollback || conflict ? 'warn' : duplicate ? 'good' : repeated ? 'bad' : '';
    result.textContent = rollback
      ? 'Rolled back'
      : conflict
        ? 'Quarantined'
      : duplicate
        ? 'Duplicate ignored'
        : repeated
          ? 'Applied again'
          : 'Applied';
    csv.push(['synthetic', $('mode').value, index + 1, event, offset, revision, result.textContent, receipts.size].join(','));
    row.append(attempt, id, record, result);
    log.prepend(row);
  });
  $('log').replaceChildren(log);
  $('log').scrollTop = 0;
  const sent = new Set(deliveries.map((d) => d.event)).size;
  $('events').textContent = sent + (sent === 1 ? ' event' : ' events');
  $('sends').textContent = (nextOffset - 8420) + ' records';
  $('summary').textContent = deliveries.length + ' attempts · ' + conflicts.size + ' distinct conflicts held'
    + (deliveries.some(d => d.revision === 2) ? ' · * changed payload' : '');
  $('writes').textContent = receipts.size + (receipts.size === 1 ? ' receipt' : ' receipts');
  $('effects').textContent = receipts.size;
  $('badge').textContent = receipts.size > events.size ? 'Duplicate writes'
    : pending ? 'Awaiting retry' : 'Once per event';
  $('badge').classList.toggle('bad', receipts.size > events.size);
  const full = deliveries.length >= limit;
  const explanation = $('explain');
  if (full) explanation.textContent = 'Trace complete. Export CSV or reset to start over.';
  else if (pending) explanation.textContent = 'Receipt and projection rolled back together. Retry offset ' + pending.offset + ' to commit both.';
  else if (deliveries.at(-2)?.rollback) explanation.textContent = 'The retry reused the original offset. Only the successful attempt left a receipt.';
  else if (!stable) explanation.textContent = 'A new offset bypasses this key. Even a changed payload with the same event ID is applied again.';
  else if (deliveries.at(-1).revision === 2) explanation.textContent = 'Same ID, different JSON. The consumer keeps the original write and records the conflict once.';
  else explanation.textContent = 'The Inbox recognizes the event ID across offsets. A matching payload adds no new write.';
  if (!pending && deliveries.length === limit - 1) explanation.textContent += ' One slot left. Rollback needs two.';
  $('retry').hidden = !pending;
  $('fail').hidden = !!pending;
  $('replay').disabled = $('conflict').disabled = full || !!pending;
  $('fail').disabled = deliveries.length >= limit - 1;
}
// The selected section also follows manual scrolling.
const sections = Array.from(document.querySelectorAll('main > section'));
const navigation = document.querySelectorAll('.navgroup a[href^="#"]');
function updateNavigation() {
  const end = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
  const section = end ? sections.at(-1) : sections.filter(s => s.getBoundingClientRect().top <= 130).at(-1) || sections[0];
  for (const link of navigation) {
    if (link.hash === '#' + section.id) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
window.addEventListener('scroll', updateNavigation, { passive: true });
window.addEventListener('resize', updateNavigation);
updateNavigation();
$('mode').onchange = render;
$('restart').onclick = reset;
$('replay').onclick = () => {
  deliveries.push({ event: 1, offset: nextOffset++ });
  render();
};
$('conflict').onclick = () => {
  deliveries.push({ event: 1, offset: nextOffset++, revision: 2 });
  render();
};
$('fail').onclick = () => {
  pending = { event: nextEvent++, offset: nextOffset++ };
  deliveries.push({ ...pending, rollback: true });
  render();
  $('retry').focus();
};
$('retry').onclick = () => {
  deliveries.push(pending);
  pending = null;
  render();
  $('fail').focus();
};
$('export').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv.join('\r\n')+'\r\n'], {type:'text/csv;charset=utf-8'}));
  link.download = 'blackbox-synthetic-' + $('mode').value + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
reset();
