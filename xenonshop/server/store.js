// Tiny JSON-file database. Writes are queued and atomic (write temp file, then rename).
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'orders.json');
fs.mkdirSync(DIR, { recursive: true });

let db = { orders: [] };
try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first run */ }
if (!Array.isArray(db.orders)) db.orders = [];

let writing = Promise.resolve();
function persist() {
  const snapshot = JSON.stringify(db, null, 2);
  writing = writing.then(async () => {
    const tmp = FILE + '.tmp';
    await fs.promises.writeFile(tmp, snapshot);
    await fs.promises.rename(tmp, FILE);
  }).catch(err => console.error('[store] write failed:', err));
  return writing;
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
function newOrderNumber() {
  const crypto = require('crypto');
  for (;;) {
    let s = '';
    for (const b of crypto.randomBytes(6)) s += ALPHABET[b % ALPHABET.length];
    const n = 'XEN-' + s;
    if (!db.orders.some(o => o.orderNumber === n)) return n;
  }
}

module.exports = {
  all: () => db.orders,
  find: n => db.orders.find(o => o.orderNumber === String(n || '').trim().toUpperCase()),
  findByChannel: id => db.orders.find(o => o.channelId === id),
  create(order) { order.orderNumber = newOrderNumber(); db.orders.push(order); persist(); return order; },
  save: persist,
};
