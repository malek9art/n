'use strict';
/* واجهة قاعدة بيانات غير متزامنة موحّدة لمحرّكين:
   - SQLite (node:sqlite) للتشغيل المحلي والاختبارات وخادم بقرص دائم.
   - PostgreSQL (pg) للنشر السحابي (مثل Supabase)، داخل مخطط مستقل فقط.
   الواجهة: db.prepare(sql).get/all/run(...params) و db.exec(sql) و db.tx(fn)، وكلها تُرجع Promise.
   تُكتب الاستعلامات بصيغة SQLite (علامات ?) وتُترجم تلقائياً إلى PostgreSQL. */

// ───────────── SQLite ─────────────
function createSqliteDriver(raw) {
  let lock = Promise.resolve();

  function wrapStmt(sql) {
    const run = async (method, params) => {
      const st = raw.prepare(sql);
      const out = st[method](...params.map(sqliteParam));
      if (method === 'run') return { changes: Number(out.changes), lastInsertRowid: Number(out.lastInsertRowid) };
      return out;
    };
    return {
      get: (...p) => run('get', p),
      all: (...p) => run('all', p),
      run: (...p) => run('run', p),
    };
  }

  function handle() {
    return {
      dialect: 'sqlite',
      prepare: (sql) => wrapStmt(sql),
      exec: async (sql) => { raw.exec(sql); },
    };
  }

  const db = handle();
  db.raw = raw;
  db.tx = (fn) => {
    const job = lock.then(async () => {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const res = await fn(handle());
        raw.exec('COMMIT');
        return res;
      } catch (err) {
        try { raw.exec('ROLLBACK'); } catch { /* already rolled back */ }
        throw err;
      }
    });
    lock = job.catch(() => {});
    return job;
  };
  db.close = async () => raw.close();
  return db;
}

function sqliteParam(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === undefined) return null;
  return v;
}

// ───────────── PostgreSQL ─────────────
// جداول بلا عمود id رقمي: لا نضيف RETURNING id لها
const NO_ID_TABLES = new Set(['schema_meta', 'survey_settings', 'admin_sessions', 'hr_profiles', 'employee_accounts', 'hr_schedule_weeks', 'ag_balances', 'agent_links', 'agent_operators']);

/** يحوّل استعلاماً بصيغة SQLite إلى PostgreSQL. */
function toPg(sql) {
  let out = '';
  let n = 0;
  let quote = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote) { out += c; if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"') { quote = c; out += c; continue; }
    if (c === '?') { out += '$' + (++n); continue; }
    out += c;
  }
  out = out
    .replace(/strftime\('%Y-%m-%dT%H:%M:%fZ',\s*'now'\)/g, 'now_iso()')
    .replace(/\bLIKE\b/g, 'ILIKE')
    .replace(/\s+COLLATE NOCASE/gi, '');
  const ins = /^\s*INSERT\s+INTO\s+([a-z_]+)/i.exec(out);
  if (ins && !NO_ID_TABLES.has(ins[1]) && !/\bRETURNING\b/i.test(out)) out += ' RETURNING id';
  return out;
}

function pgParam(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === undefined) return null;
  if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v);
  return v;
}

function createPgDriver(pool, { schema }) {
  const cache = new Map();
  const translate = (sql) => { let t = cache.get(sql); if (!t) { t = toPg(sql); cache.set(sql, t); } return t; };

  function handle(q) {
    return {
      dialect: 'pg',
      prepare(sql) {
        const text = translate(sql);
        const exec = async (params) => q(text, params.map(pgParam));
        return {
          get: async (...p) => (await exec(p)).rows[0],
          all: async (...p) => (await exec(p)).rows,
          run: async (...p) => {
            const r = await exec(p);
            return { changes: r.rowCount, lastInsertRowid: r.rows && r.rows[0] && r.rows[0].id != null ? Number(r.rows[0].id) : undefined };
          },
        };
      },
      exec: async (sql) => { await q(sql); },
    };
  }

  const db = handle((text, params) => pool.query(text, params));
  db.pool = pool;
  db.schema = schema;
  db.tx = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const res = await fn(handle((text, params) => client.query(text, params)));
      await client.query('COMMIT');
      return res;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    } finally {
      client.release();
    }
  };
  db.close = () => pool.end();
  return db;
}

/** يحوّل أخطاء القيود في المحرّكين إلى رمز موحّد. */
function isUniqueViolation(err) {
  return !!err && (err.code === '23505' || /UNIQUE constraint failed/i.test(String(err.message)));
}

module.exports = { createSqliteDriver, createPgDriver, toPg, isUniqueViolation };
