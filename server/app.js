'use strict';
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const { openDatabase } = require('./db');
const { createEmployeeRouter } = require('./routes/employee');
const { createAdminRouter } = require('./routes/admin');

function createApp(config, db = openDatabase(config.dbFile)) {
  const app = express();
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
  app.use((req, res, next) => { res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()'); next(); });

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

  app.use('/api', noStore, jsonOnly, express.json({ limit: '3mb' }));
  app.get('/api/health', (req, res) => res.json({ ok: true, demo: !!config.demo }));
  app.use('/api/employee', createEmployeeRouter({ db, config }));
  app.use('/api/admin', createAdminRouter({ db, config }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'المسار غير موجود.' }));

  // vendor assets served locally (no CDN; nothing leaves the company network)
  const nm = path.join(config.root, 'node_modules');
  app.use('/vendor/chart.umd.min.js', (req, res) => res.sendFile(path.join(nm, 'chart.js', 'dist', 'chart.umd.min.js')));
  app.use('/vendor/fonts', express.static(path.join(nm, '@fontsource', 'ibm-plex-sans-arabic', 'files'), { maxAge: '30d', immutable: true }));

  const pub = path.join(config.root, 'public');
  app.get('/config.js', (req, res) => {
    res.type('application/javascript').setHeader('Cache-Control', 'no-store');
    res.send(`window.APP_CONFIG=${JSON.stringify({ demo: !!config.demo })};`);
  });
  app.use('/admin', noStore, express.static(path.join(pub, 'admin'), { index: 'index.html' }));
  app.use(express.static(pub, { index: 'index.html', maxAge: '1h' }));

  app.use((req, res) => res.status(404).sendFile(path.join(pub, '404.html')));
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
