'use strict';
/* العهد والأصول الثابتة: التصنيفات والحالات، الإهلاك بالقسط الثابت، والأرقام المرجعية. */

const CATEGORIES = {
  computer: 'أجهزة حاسوب', printer: 'طابعات وماسحات', cash_equipment: 'أجهزة عدّ النقود وكشف التزوير', safe: 'خزائن',
  furniture: 'أثاث', vehicle: 'مركبات', phone: 'جوالات وأجهزة اتصال', network: 'أجهزة شبكة', cctv: 'كاميرات مراقبة',
  power: 'مولدات وأنظمة طاقة', other: 'أخرى',
};
// العمر الإنتاجي الافتراضي بالأشهر (يمكن تعديله لكل أصل)
const DEFAULT_LIFE = { computer: 36, printer: 36, cash_equipment: 60, safe: 120, furniture: 60, vehicle: 60, phone: 24, network: 48, cctv: 48, power: 60, other: 60 };
const STATUS_LABEL = { available: 'متاح في المخزن', assigned: 'مسلّم كعهدة', maintenance: 'في الصيانة', lost: 'مفقود', disposed: 'مُستبعَد' };
const CONDITION_LABEL = { new: 'جديد', good: 'جيد', fair: 'مقبول', damaged: 'تالف' };
const CUSTODY_KIND = { asset: 'أصل', cash: 'عهدة نقدية', item: 'غرض آخر' };
const CUSTODY_STATUS = { active: 'لدى الموظف', returned: 'مُسترجعة', lost: 'مفقودة' };
const EVENT_LABEL = {
  created: 'تسجيل الأصل', updated: 'تعديل البيانات', assigned: 'تسليم كعهدة', returned: 'استرجاع العهدة', lost: 'الإبلاغ عن فقد',
  maintenance: 'إرسال للصيانة', repaired: 'عودة من الصيانة', disposed: 'استبعاد', restored: 'إعادة للخدمة', acknowledged: 'إقرار الموظف بالاستلام',
};

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
function monthsBetween(from, to) {
  const a = new Date(from + 'T00:00:00Z'); const b = new Date(to + 'T00:00:00Z');
  let m = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  if (b.getUTCDate() < a.getUTCDate()) m -= 1;
  return Math.max(0, m);
}

/** الإهلاك بالقسط الثابت: (التكلفة − الخردة) ÷ العمر الإنتاجي لكل شهر كامل منذ الشراء. */
function depreciation(a, today) {
  const cost = a.purchase_cost == null ? null : Number(a.purchase_cost);
  if (cost == null || !a.purchase_date || !a.useful_life_months) return { book_value: cost, accumulated: null, monthly: null, months_used: null, fully_depreciated: false };
  const salvage = Math.min(Number(a.salvage_value) || 0, cost);
  const life = Number(a.useful_life_months);
  const end = a.status === 'disposed' && a.disposed_at ? a.disposed_at.slice(0, 10) : today;
  const used = Math.min(life, monthsBetween(a.purchase_date, end));
  const monthly = (cost - salvage) / life;
  const accumulated = r2(monthly * used);
  return { book_value: r2(cost - accumulated), accumulated, monthly: r2(monthly), months_used: used, fully_depreciated: used >= life };
}

async function nextNumber(db, table, column, prefix) {
  const rows = await db.prepare(`SELECT ${column} AS c FROM ${table} WHERE ${column} LIKE ?`).all(prefix + '%');
  let max = 0;
  for (const r of rows) { const n = Number(String(r.c).slice(prefix.length)); if (Number.isInteger(n) && n > max) max = n; }
  return prefix + String(max + 1).padStart(4, '0');
}
const nextAssetCode = (db) => nextNumber(db, 'assets', 'code', 'AS-');
const nextCustodyRef = (db) => nextNumber(db, 'asset_custody', 'reference', `CU-${new Date().getUTCFullYear()}-`);

module.exports = {
  CATEGORIES, DEFAULT_LIFE, STATUS_LABEL, CONDITION_LABEL, CUSTODY_KIND, CUSTODY_STATUS, EVENT_LABEL,
  isDate, r2, monthsBetween, depreciation, nextAssetCode, nextCustodyRef,
};
