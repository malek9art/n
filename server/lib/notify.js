'use strict';
/* إشعارات الموظفين: تُحفظ في قاعدة البيانات (تظهر في البوابة) وتُرسل إلى الجوال عبر Web Push إن فعّلها الموظف.
   مفاتيح VAPID تُولَّد مرة واحدة وتُحفظ في schema_meta مشفّرة بـ AES-256-GCM بمفتاح مشتق من SESSION_SECRET. */
const crypto = require('node:crypto');
const webpush = require('web-push');

const META_KEY = 'vapid_keys_v1';
let cached = null;

function keyFrom(secret) { return crypto.createHash('sha256').update('vapid:' + secret).digest(); }
function encrypt(text, secret) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyFrom(secret), iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
function decrypt(blob, secret) {
  const [iv, tag, enc] = String(blob).split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', keyFrom(secret), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

/** مفاتيح VAPID (عامة + خاصة). تُنشأ عند أول استخدام. */
async function vapidKeys(db, secret) {
  if (cached && cached.secret === secret) return cached.keys;
  const row = await db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(META_KEY);
  let keys = null;
  if (row) {
    try { keys = JSON.parse(decrypt(row.value, secret)); } catch { keys = null; }
  }
  if (!keys) {
    keys = webpush.generateVAPIDKeys();
    const blob = encrypt(JSON.stringify(keys), secret);
    if (row) await db.prepare('UPDATE schema_meta SET value = ? WHERE key = ?').run(blob, META_KEY);
    else await db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING').run(META_KEY, blob);
    // في حال سباق بين طلبين: نعتمد ما حُفظ فعلاً
    const saved = await db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(META_KEY);
    try { keys = JSON.parse(decrypt(saved.value, secret)); } catch { /* keep generated */ }
  }
  cached = { secret, keys };
  return keys;
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((res) => setTimeout(() => res({ timeout: true }), ms))]);

/** يرسل إشعار جوال لكل أجهزة الموظفين المحددين. لا يرمي أخطاء؛ يحذف الاشتراكات المنتهية. */
async function pushTo(db, config, employeeIds, payload) {
  if (!employeeIds.length || config.disablePush) return { sent: 0 };
  const subs = [];
  for (const id of employeeIds) subs.push(...await db.prepare('SELECT * FROM push_subscriptions WHERE employee_id = ?').all(id));
  if (!subs.length) return { sent: 0 };
  let keys;
  try { keys = await vapidKeys(db, config.secret); } catch (e) { console.error('[push] keys:', e.message); return { sent: 0 }; }
  const opts = { vapidDetails: { subject: 'mailto:noreply@hudhaifa-portal.invalid', publicKey: keys.publicKey, privateKey: keys.privateKey }, TTL: 24 * 3600, timeout: 5000 };
  const body = JSON.stringify(payload);
  let sent = 0;
  await withTimeout(Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, opts);
      sent++;
      await db.prepare('UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), s.id);
    } catch (e) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) await db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id).catch(() => {});
      else console.error('[push] send failed:', e && (e.statusCode || e.message));
    }
  })), 8000);
  return { sent };
}

/**
 * يحفظ إشعاراً لكل موظف ويرسله للجوال.
 * n: { kind, title, body, link }
 */
async function notifyEmployees(db, config, employeeIds, n, { adminId = null, batchId = null } = {}) {
  const ids = [...new Set(employeeIds.map(Number).filter(Number.isInteger))];
  if (!ids.length) return { count: 0, pushed: 0 };
  const batch = batchId || crypto.randomUUID();
  for (const id of ids) {
    await db.prepare('INSERT INTO employee_notifications (employee_id, batch_id, kind, title, body, link, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, batch, n.kind || 'general', n.title, n.body || null, n.link || null, adminId);
  }
  const { sent } = await pushTo(db, config, ids, { title: n.title, body: n.body || '', url: '/employee' + (n.link || '') });
  return { count: ids.length, pushed: sent, batch_id: batch };
}

module.exports = { vapidKeys, pushTo, notifyEmployees };
