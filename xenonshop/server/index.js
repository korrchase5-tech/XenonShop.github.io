require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const store = require('./store');
const PRODUCTS = require('./products.json');

const PORT = Number(process.env.PORT) || 3000;
const SITE_URL = (process.env.SITE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const FILES_DIR = path.join(__dirname, 'files');
const LINK_DAYS = 7;
const MAX_DOWNLOADS = 5;
const MAX_QTY = 5;

const productById = id => PRODUCTS.find(p => p.id === id);
const fmt = n => 'CA$' + Number(n).toFixed(2);

/* ---------- helpers shared with the bot ---------- */
const events = new (require('events'))();

function markPaid(order, staffTag) {
  if (order.status !== 'pending') return { ok: false, error: `Order is ${order.status}, not pending.` };
  order.status = 'paid'; order.paidAt = new Date().toISOString(); order.verifiedBy = staffTag || null;
  store.save(); return { ok: true };
}
function deliver(order, staffTag) {
  if (order.status !== 'paid') return { ok: false, error: order.status === 'delivered' ? 'Already delivered.' : `Order must be paid first (currently ${order.status}).` };
  const missing = order.items.filter(i => !fs.existsSync(path.join(FILES_DIR, productById(i.id)?.file || '')));
  if (missing.length) return { ok: false, error: 'Missing file(s) in server/files: ' + missing.map(m => productById(m.id)?.file).join(', ') };
  order.status = 'delivered'; order.deliveredAt = new Date().toISOString(); order.deliveredBy = staffTag || null;
  order.downloadToken = crypto.randomBytes(24).toString('hex');
  order.expiresAt = new Date(Date.now() + LINK_DAYS * 864e5).toISOString();
  order.downloadsLeft = MAX_DOWNLOADS;
  store.save(); return { ok: true };
}
function cancel(order, staffTag) {
  if (order.status === 'delivered') return { ok: false, error: 'Delivered orders cannot be cancelled.' };
  if (order.status === 'cancelled') return { ok: false, error: 'Already cancelled.' };
  order.status = 'cancelled'; order.cancelledAt = new Date().toISOString(); order.cancelledBy = staffTag || null;
  store.save(); return { ok: true };
}
function downloadLinks(order) {
  if (order.status !== 'delivered') return [];
  return order.items.map(i => ({ id: i.id, title: i.title, url: `/download/${order.downloadToken}/${i.id}` }));
}
const normName = s => String(s || '').trim().replace(/^@/, '').replace(/#\d{4}$/, '').toLowerCase();

/* ---------- tiny rate limiter ---------- */
function limiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, 60000).unref();
  return (req, res, next) => {
    const key = req.ip, now = Date.now();
    let h = hits.get(key);
    if (!h || h.reset < now) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
    if (++h.n > max) return res.status(429).json({ error: 'Too many requests. Try again in a few minutes.' });
    next();
  };
}

/* ---------- app ---------- */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
  next();
});

app.get('/api/products', (req, res) => res.json(PRODUCTS.map(({ id, title, price }) => ({ id, title, price }))));

app.post('/api/orders', limiter(6, 60 * 60 * 1000), (req, res) => {
  const b = req.body || {};
  if (b.website) return res.status(201).json({ orderNumber: 'XEN-000000', total: 0 }); // honeypot: pretend success
  const email = String(b.email || '').trim().slice(0, 160);
  const discord = String(b.discord || '').trim().replace(/^@/, '').slice(0, 40);
  const giftCardType = ['Steam', 'Visa'].includes(b.giftCardType) ? b.giftCardType : null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (discord.length < 2 || /\s/.test(discord)) return res.status(400).json({ error: 'Enter your Discord username (no spaces).' });
  if (!giftCardType) return res.status(400).json({ error: 'Choose Steam or Visa.' });
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 10) return res.status(400).json({ error: 'Your cart is empty.' });

  const merged = new Map();
  for (const it of b.items) {
    const p = productById(it && it.id), q = Number(it && it.quantity);
    if (!p || !Number.isInteger(q) || q < 1 || q > MAX_QTY) return res.status(400).json({ error: 'Invalid item in cart.' });
    merged.set(p.id, Math.min(MAX_QTY, (merged.get(p.id) || 0) + q));
  }
  const items = [...merged].map(([id, quantity]) => { const p = productById(id); return { id, title: p.title, price: p.price, quantity }; });
  const total = items.reduce((s, i) => s + i.price * i.quantity, 0); // price always comes from the server

  const order = store.create({
    email, discord, giftCardType, items, total, status: 'pending',
    createdAt: new Date().toISOString(), ip: req.ip,
  });
  events.emit('order:created', order);
  res.status(201).json({ orderNumber: order.orderNumber, total: order.total });
});

app.post('/api/orders/track', limiter(20, 10 * 60 * 1000), (req, res) => {
  const o = store.find(req.body && req.body.orderNumber);
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  // Same message for "no such order" and "wrong email" so order numbers can't be probed.
  if (!o || o.email.toLowerCase() !== email) return res.status(404).json({ error: 'No order matches that number and email.' });
  res.json({
    orderNumber: o.orderNumber, status: o.status, total: o.total,
    items: o.items.map(i => ({ title: i.title, quantity: i.quantity })),
    downloads: downloadLinks(o), expiresAt: o.expiresAt || null,
  });
});

app.get('/download/:token/:productId', limiter(30, 10 * 60 * 1000), (req, res) => {
  const o = store.all().find(x => x.downloadToken && x.downloadToken === req.params.token);
  if (!o || o.status !== 'delivered') return res.status(404).send('Link not found.');
  if (new Date(o.expiresAt) < new Date()) return res.status(410).send('This link has expired. Ask staff in Discord for a new one.');
  if (o.downloadsLeft <= 0) return res.status(410).send('Download limit reached. Ask staff in Discord.');
  const item = o.items.find(i => i.id === req.params.productId);
  const p = item && productById(item.id);
  const file = p && path.join(FILES_DIR, p.file);
  if (!file || !fs.existsSync(file)) return res.status(404).send('File unavailable. Contact staff.');
  o.downloadsLeft--; store.save();
  res.download(file, p.file);
});

app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'], maxAge: '1h' }));

app.listen(PORT, () => console.log(`[web] XenonShop running at ${SITE_URL} (port ${PORT})`));

/* ---------- Discord bot ---------- */
if (process.env.DISCORD_TOKEN) {
  require('./bot')({ store, events, PRODUCTS, SITE_URL, fmt, markPaid, deliver, cancel, downloadLinks, normName, LINK_DAYS });
} else {
  console.log('[bot] DISCORD_TOKEN not set, running the website without the bot.');
}
