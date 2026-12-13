'use strict';
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const { createEmployeeRouter } = require('./routes/employee');
const { createAdminRouter } = require('./routes/admin');
const { createAccountsRouter } = require('./routes/accounts');
const { createPortalRouter } = require('./routes/portal');
const { createKioskRouter } = require('./routes/hr-attendance');
const { createAssetVersioner } = require('./lib/static-cache');

function createApp(config, db) {
  if (!db) throw new Error("createApp: db required");
  const app = express();
  // ضغط gzip/brotli للنصوص (JS/CSS/HTML/JSON): كان حجم لوحة التحكم ~500KB غير مضغوط
  app.use(compression({ threshold: 1024 }));
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'"],
        'img-src': ["'self'", 'data:'],
        'font-src': ["'self'"],
        'connect-src': ["'self'"],
        'object-src': ["'none'"],
        'frame-ancestors': ["'none'"],
        'form-action': ["'self'"],
        'upgrade-insecure-requests': config.cookieSecure ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    hsts: config.cookieSecure,
  }));
  app.use((req, res, next) => { // الكاميرا مسموحة فقط لصفحة طلب فتح الحساب (صورة السيلفي مع الهوية)
    const cam = ['/open-account', '/open-account/', '/open-account.html', '/employee', '/employee/'].includes(req.path) ? 'camera=(self)' : 'camera=()';
    res.setHeader('Permissions-Policy', `${cam}, microphone=(), geolocation=()`); next(); });

  // JSON only for the API; requests must declare JSON (blocks cross-site simple form posts)
  const jsonOnly = (req, res, next) => {
    const cl = req.headers['content-length'];
    const hasBody = (cl && cl !== '0') || !!req.headers['transfer-encoding'];
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && hasBody && !req.is('application/json')) {
      return res.status(415).json({ error: 'يجب إرسال البيانات بصيغة JSON.' });
    }
    next();
  };
  const noStore = (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); };

  app.use('/api', noStore, jsonOnly);
  // نموذج فتح الحساب يحمل صور المستندات (حتى 4 ملفات × 6 ميجابايت بترميز base64)
  app.use(['/api/accounts/submit', '/api/admin/customers'], express.json({ limit: '36mb' }));
  app.use(['/api/admin/hr'], express.json({ limit: '8mb' }));
  app.use('/api', express.json({ limit: '3mb' }));
  app.get('/api/health', async (req, res) => {
    try {
      await db.prepare('SELECT 1 AS ok').get();
      res.json({ ok: true, db: db.dialect || 'sqlite', demo: !!config.demo });
    } catch (e) {
      console.error('[health] db error:', e.message);
      res.status(503).json({ ok: false, error: 'تعذّر الاتصال بقاعدة البيانات.' });
    }
  });
  app.use('/api/employee', createEmployeeRouter({ db, config }));
  app.use('/api/admin', createAdminRouter({ db, config }));
  app.use('/api/accounts', createAccountsRouter({ db, config }));
  app.use('/api/portal', createPortalRouter({ db, config }));
  app.use('/api/kiosk', createKioskRouter({ db, config }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'المسار غير موجود.' }));

  // vendor assets served locally (no CDN; nothing leaves the company network)
  const nm = path.join(config.root, 'node_modules');
  const pub = path.join(config.root, 'public');
  const VENDOR = {
    '/vendor/chart.umd.min.js': path.join(nm, 'chart.js', 'dist', 'chart.umd.min.js'),
    '/vendor/jspdf.umd.min.js': path.join(nm, 'jspdf', 'dist', 'jspdf.umd.min.js'),
    '/vendor/html2canvas.min.js': path.join(nm, 'html2canvas-pro', 'dist', 'html2canvas-pro.min.js'),
    '/vendor/jsQR.js': path.join(nm, 'jsqr', 'dist', 'jsQR.js'),
  };
  const fontsDir = path.join(nm, '@fontsource', 'ibm-plex-sans-arabic', 'files');
  // بصمة المحتوى: HTML بلا تخزين وروابطه مُبصَّمة؛ الملفات المُبصَّمة تُخزَّن سنة، وغيرها يُعاد التحقق منه (ETag قوي)
  const assets = createAssetVersioner({ publicDir: pub, vendorMap: VENDOR, fontsDir });
  app.get(['/admin', '/admin/', '/admin/index.html'], (req, res) => res.redirect(301, '/'));
  app.use(assets.cacheHeaders);
  const sendStatic = (file) => (req, res) => res.sendFile(file, { etag: false, lastModified: false, cacheControl: false });
  for (const [url, file] of Object.entries(VENDOR)) app.get(url, sendStatic(file));
  app.use('/vendor/fonts', express.static(fontsDir, { etag: false, lastModified: false, cacheControl: false }));

  app.get('/config.js', (req, res) => {
    res.type('application/javascript').setHeader('Cache-Control', 'no-store');
    res.send(`window.APP_CONFIG=${JSON.stringify({ demo: !!config.demo })};`);
  });
  // الروابط: «/» لوحة التحكم (بكلمة مرور)، «/survey» استبيان الموظفين، «/open-account» نموذج فتح حساب العملاء
  const page = (file) => (req, res) => assets.sendPage(res, path.join(pub, file));
  app.get('/', page('admin/index.html'));
  app.get(['/survey', '/survey/'], page('survey.html'));
  app.get(['/open-account', '/open-account/'], page('open-account.html'));
  // بوابة الموظف (تُثبَّت على الجوال كتطبيق)
  app.get(['/employee', '/employee/'], page('employee.html'));
  app.get(['/attendance-screen', '/attendance-screen/'], page('attendance-screen.html'));
  app.get('/employee-sw.js', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.setHeader('Service-Worker-Allowed', '/employee'); res.sendFile(path.join(pub, 'employee-sw.js')); });
  for (const m of ['employee.webmanifest', 'admin.webmanifest']) {
    app.get('/' + m, (req, res) => { res.type('application/manifest+json').setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(pub, m)); });
  }
  app.use(express.static(pub, { index: false, etag: false, lastModified: false, cacheControl: false }));

  app.use((req, res) => assets.sendPage(res, path.join(pub, '404.html'), 404));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'صيغة JSON غير صحيحة.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'حجم البيانات كبير جداً.' });
    console.error('[server] error:', err);
    res.status(500).json({ error: 'حدث خطأ غير متوقع في الخادم.' });
  });

  app.locals.db = db;
  return app;
}

module.exports = { createApp };
