'use strict';
/**
 * تخزين مؤقت للملفات الثابتة مبني على بصمة المحتوى (لا على تاريخ التعديل).
 *
 * المشكلة: Vercel يوحّد تاريخ تعديل الملفات، فبصمة express الافتراضية (الحجم + التاريخ) قد لا تتغير
 * عند تعديل ملف بنفس الحجم فيبقى المتصفح على نسخة قديمة. وملفات /admin كانت تُرسل no-store فيُعاد تنزيلها كاملة كل مرة.
 *
 * الحل:
 *  - صفحات HTML تُرسل no-store، وكل رابط محلي فيها (/assets و/admin و/vendor) يُلحق به ?v=<بصمة المحتوى>.
 *  - الطلب الذي يحمل البصمة الصحيحة يُخزَّن سنة كاملة (immutable)؛ أي تعديل يغيّر البصمة فيتغير الرابط تلقائياً.
 *  - الطلب بلا بصمة يُرسل no-cache مع ETag قوي من المحتوى (إعادة تحقق سريعة 304).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function createAssetVersioner({ publicDir, vendorMap = {}, fontsDir = null }) {
  const cache = new Map(); // file -> { key, hash }

  function hashFile(file) {
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    if (!st.isFile()) return null;
    const key = `${st.size}:${st.mtimeMs}`;
    const hit = cache.get(file);
    if (hit && hit.key === key) return hit.hash;
    const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12);
    cache.set(file, { key, hash });
    return hash;
  }

  /** يحوّل مسار URL محلي إلى ملف على القرص (أو null إن لم يكن ملفاً ثابتاً معروفاً). */
  function fileFor(urlPath) {
    let p;
    try { p = decodeURIComponent(urlPath); } catch { return null; }
    if (p.includes('\0')) return null;
    if (vendorMap[p]) return vendorMap[p];
    if (fontsDir && p.startsWith('/vendor/fonts/')) {
      const f = path.join(fontsDir, path.basename(p));
      return f;
    }
    const f = path.join(publicDir, path.normalize(p));
    if (!f.startsWith(publicDir + path.sep)) return null; // منع الخروج من مجلد public
    return f;
  }

  const VERSIONABLE = /((?:src|href)=")(\/(?:assets|admin|vendor)\/[^"?#]+)(")/g;
  const htmlCache = new Map(); // file -> { key, html }

  /** يقرأ صفحة HTML ويُلحق بصمة المحتوى بروابط الملفات المحلية. */
  function renderHtml(file) {
    const st = fs.statSync(file);
    const key = `${st.size}:${st.mtimeMs}`;
    const hit = htmlCache.get(file);
    if (hit && hit.key === key) return hit.html;
    const html = fs.readFileSync(file, 'utf8').replace(VERSIONABLE, (m, pre, url, post) => {
      const f = fileFor(url);
      const h = f && hashFile(f);
      return h ? `${pre}${url}?v=${h}${post}` : m;
    });
    htmlCache.set(file, { key, html });
    return html;
  }

  /** يرسل صفحة HTML مع روابط مُبصَّمة (لا تُخزَّن الصفحة نفسها). */
  function sendPage(res, file, status = 200) {
    res.status(status).setHeader('Cache-Control', 'no-store');
    res.type('html').send(renderHtml(file));
  }

  /** وسيط يسبق express.static: يحدد سياسة التخزين ويرد 304 عند تطابق البصمة. */
  function cacheHeaders(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (/\.html?$/i.test(req.path)) {
      const f = fileFor(req.path);
      if (f && hashFile(f)) return sendPage(res, f);
      return next();
    }
    const f = fileFor(req.path);
    const h = f && hashFile(f);
    if (!h) return next();
    const etag = `"${h}"`;
    res.setHeader('ETag', etag);
    // ملفات الخطوط أسماؤها ثابتة لكل إصدار من الحزمة ويُشار إليها من CSS (لا يمكن إلحاق بصمة بها) فتُخزَّن 30 يوماً
    const policy = req.query.v === h ? 'public, max-age=31536000, immutable'
      : req.path.startsWith('/vendor/fonts/') ? 'public, max-age=2592000' : 'no-cache';
    res.setHeader('Cache-Control', policy);
    const inm = req.headers['if-none-match'];
    if (inm && inm.split(/\s*,\s*/).some((t) => t === etag || t === `W/${etag}`)) return res.status(304).end();
    next();
  }

  return { hashFile, fileFor, renderHtml, sendPage, cacheHeaders };
}

module.exports = { createAssetVersioner };
