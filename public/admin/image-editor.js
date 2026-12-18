/* محرر صور الوثائق (هويات العملاء): تدوير، تقويم، قلب، قص، إضاءة/تباين/تشبع، حدّة، تحسين تلقائي، أبيض وأسود.
 * يعمل بالكامل في المتصفح (Canvas). الناتج صورة JPEG تُحفظ كنسخة جديدة ويبقى الأصل كما هو.
 * الاستخدام: ImageEditor.open({ src: url, title }) → Promise<{ data: dataURL, ops: [..] } | null>
 */
(function (root) {
  'use strict';
  var el = UI.el, icon = UI.icon, clear = UI.clear;
  var PREVIEW_MAX = 1400, OUTPUT_MAX = 2400, TARGET_BYTES = 1400 * 1024;
  var ASPECTS = [
    { key: 'free', label: 'حر', r: null },
    { key: 'card', label: 'بطاقة هوية', r: 85.6 / 53.98 },
    { key: 'cardv', label: 'بطاقة طولية', r: 53.98 / 85.6 },
    { key: 'a4', label: 'صفحة A4', r: 210 / 297 },
    { key: 'sq', label: 'مربع', r: 1 },
  ];
  var DEFAULTS = { rot: 0, flipH: false, flipV: false, angle: 0, crop: null, bri: 0, con: 0, sat: 0, sharp: 0, gray: false, auto: false };

  function copy(o) { return JSON.parse(JSON.stringify(o)); }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function canvas(w, h) { var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
  function scaled(img, max) {
    var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height, k = Math.min(1, max / Math.max(w, h));
    var c = canvas(w * k, h * k); var x = c.getContext('2d');
    x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }

  // ───────── خط المعالجة ─────────
  /** التحويلات الهندسية: تدوير بزوايا قائمة + تقويم بزاوية حرة + قلب. الزوايا الفارغة تُملأ بالأبيض. */
  function geometry(src, s) {
    var deg = s.rot + s.angle, rad = deg * Math.PI / 180;
    var w = src.width, h = src.height, cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    var W = w * cos + h * sin, H = w * sin + h * cos;
    var c = canvas(W, H), x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.imageSmoothingQuality = 'high';
    x.translate(c.width / 2, c.height / 2);
    x.rotate(rad);
    x.scale(s.flipH ? -1 : 1, s.flipV ? -1 : 1);
    x.drawImage(src, -w / 2, -h / 2);
    return c;
  }
  function cropped(c, crop) {
    if (!crop) return c;
    var sx = Math.round(crop.x * c.width), sy = Math.round(crop.y * c.height);
    var sw = Math.max(1, Math.round(crop.w * c.width)), sh = Math.max(1, Math.round(crop.h * c.height));
    var o = canvas(sw, sh); o.getContext('2d').drawImage(c, sx, sy, sw, sh, 0, 0, sw, sh);
    return o;
  }
  /** تحسين تلقائي: مدّ المستويات حسب السطوع (نفس المنحنى لكل القنوات حتى لا تتغير الألوان) + تصحيح غاما للظلال */
  function levels(d) {
    var hh = new Uint32Array(256), n = d.length / 4, step = n > 400000 ? 4 : 1, cnt = 0, sum = 0;
    for (var i = 0; i < d.length; i += 4 * step) { var l = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; hh[l]++; sum += l; cnt++; }
    var cut = cnt * 0.005, lo = 0, hi = 255, acc = 0;
    while (lo < 255 && (acc += hh[lo]) < cut) lo++;
    acc = 0; while (hi > 0 && (acc += hh[hi]) < cut) hi--;
    if (hi - lo < 32) { lo = 0; hi = 255; }
    var mean = (sum / cnt - lo) / (hi - lo); // متوسط السطوع بعد المدّ (0..1)
    // أس غاما يرفع متوسط الصور المعتمة نحو المنتصف، ولا يُعتّم الصور الفاتحة (أوراق بيضاء)
    var gamma = mean > 0.02 && mean < 0.5 ? Math.max(0.55, Math.log(0.5) / Math.log(mean)) : 1;
    return { lo: lo, hi: hi, gamma: gamma };
  }
  /** التعديلات اللونية + الحدّة على البكسلات مباشرة (نتيجة متطابقة في كل المتصفحات) */
  function adjust(c, s) {
    if (!s.auto && !s.bri && !s.con && !s.sat && !s.gray && !s.sharp) return c;
    var x = c.getContext('2d'), img = x.getImageData(0, 0, c.width, c.height), d = img.data;
    var lv = s.auto ? levels(d) : null;
    var t = new Uint8ClampedArray(256), lo = lv ? lv.lo : 0, hi = lv ? lv.hi : 255, gm = lv ? lv.gamma : 1;
    var cf = (259 * (s.con * 1.28 + 255)) / (255 * (259 - s.con * 1.28)), b = s.bri * 1.28;
    for (var v = 0; v < 256; v++) {
      var y = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
      y = Math.pow(y, gm) * 255;
      t[v] = cf * (y + b - 128) + 128;
    }
    var lut = [t, t, t];
    var sat = 1 + s.sat / 100, gray = s.gray;
    for (var i = 0; i < d.length; i += 4) {
      var r = lut[0][d[i]], g = lut[1][d[i + 1]], bl = lut[2][d[i + 2]];
      var l = 0.299 * r + 0.587 * g + 0.114 * bl;
      if (gray) { r = g = bl = l; } else if (sat !== 1) { r = l + (r - l) * sat; g = l + (g - l) * sat; bl = l + (bl - l) * sat; }
      d[i] = r; d[i + 1] = g; d[i + 2] = bl;
    }
    if (s.sharp) sharpen(img, s.sharp / 100 * 1.2);
    x.putImageData(img, 0, 0);
    return c;
  }
  function sharpen(img, a) {
    var w = img.width, h = img.height, d = img.data, src = new Uint8ClampedArray(d), k = 1 + 4 * a;
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var i = (y * w + x) * 4;
        for (var ch = 0; ch < 3; ch++) {
          var j = i + ch;
          d[j] = k * src[j] - a * (src[j - 4] + src[j + 4] + src[j - w * 4] + src[j + w * 4]);
        }
      }
    }
  }
  function pipeline(src, s) { return adjust(cropped(geometry(src, s), s.crop), s); }

  function toJpeg(c) {
    var out, size, tries = [0.9, 0.85, 0.8, 0.72, 0.65], cur = c;
    for (var t = 0; t < tries.length; t++) {
      out = cur.toDataURL('image/jpeg', tries[t]);
      size = Math.round((out.length - out.indexOf(',') - 1) * 3 / 4);
      if (size <= TARGET_BYTES) break;
      if (t === 2) { var k = 0.8; var n = canvas(cur.width * k, cur.height * k); n.getContext('2d').drawImage(cur, 0, 0, n.width, n.height); cur = n; }
    }
    return { data: out, size: size, width: cur.width, height: cur.height };
  }
  function describe(s) {
    var ops = [];
    if (s.rot) ops.push('تدوير ' + s.rot + '°');
    if (s.angle) ops.push('تقويم ' + s.angle + '°');
    if (s.flipH) ops.push('قلب أفقي');
    if (s.flipV) ops.push('قلب عمودي');
    if (s.crop) ops.push('قص');
    if (s.auto) ops.push('تحسين تلقائي');
    if (s.bri) ops.push('إضاءة ' + (s.bri > 0 ? '+' : '') + s.bri);
    if (s.con) ops.push('تباين ' + (s.con > 0 ? '+' : '') + s.con);
    if (s.sat) ops.push('تشبع ' + (s.sat > 0 ? '+' : '') + s.sat);
    if (s.sharp) ops.push('حدّة ' + s.sharp);
    if (s.gray) ops.push('أبيض وأسود');
    return ops;
  }

  function loadImage(src) {
    return fetch(src, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error('تعذّر تحميل الصورة');
      return r.blob();
    }).then(function (blob) {
      return new Promise(function (resolve, reject) {
        var rd = new FileReader();
        rd.onload = function () {
          var img = new Image();
          img.onload = function () { resolve(img); };
          img.onerror = function () { reject(new Error('صيغة الصورة غير مدعومة')); };
          img.src = String(rd.result);
        };
        rd.onerror = function () { reject(new Error('تعذّرت قراءة الصورة')); };
        rd.readAsDataURL(blob);
      });
    });
  }

  // ───────── الواجهة ─────────
  function open(opts) {
    return new Promise(function (resolve) {
      var prevFocus = document.activeElement;
      var state = copy(DEFAULTS), history = [], future = [];
      var full = null, preview = null, geoCache = null, geoKey = '';
      var cropMode = false, cropRect = null, aspect = ASPECTS[0];
      var zoom = 'fit';

      var stageCanvas = el('canvas', { class: 'ie-canvas', 'aria-label': 'معاينة الصورة' });
      var cropBox = el('div', { class: 'ie-crop', hidden: true });
      ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach(function (h) { cropBox.appendChild(el('span', { class: 'ie-h ie-h-' + h, dataset: { h: h } })); });
      cropBox.appendChild(el('span', { class: 'ie-grid', 'aria-hidden': 'true' }));
      var frame = el('div', { class: 'ie-frame' }, [stageCanvas, cropBox]);
      var stage = el('div', { class: 'ie-stage' }, [el('div', { class: 'ie-loading' }, [el('div', { class: 'spinner' }), el('span', { text: 'جارٍ تحميل الصورة…' })])]);
      var info = el('span', { class: 'ie-info' });
      var saveBtn = el('button', { class: 'btn btn-accent btn-sm', type: 'button', disabled: true }, [icon('check', 16), 'حفظ كنسخة معدّلة']);
      var undoBtn = el('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', title: 'تراجع (Ctrl+Z)', 'aria-label': 'تراجع', disabled: true }, icon('undo', 17));
      var redoBtn = el('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', title: 'إعادة (Ctrl+Y)', 'aria-label': 'إعادة', disabled: true }, icon('redo', 17));
      var compareBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'اضغط مطولاً لعرض الأصل' }, [icon('eye', 16), 'الأصل']);
      var head = el('div', { class: 'ie-head' }, [
        el('div', { class: 'ie-title' }, [icon('edit', 18), el('strong', { text: 'محرر الصور' }), el('span', { class: 'ie-sub', text: opts.title || '' })]),
        el('div', { class: 'ie-head-actions' }, [undoBtn, redoBtn, compareBtn, info,
          el('button', { class: 'btn btn-ghost btn-sm ie-cancel', type: 'button', onclick: function () { done(null); } }, 'إلغاء'), saveBtn]),
      ]);

      // لوحة الأدوات
      var sliders = {};
      function slider(key, label, min, max) {
        var out = el('output', { class: 'ie-val', text: '0' });
        var inp = el('input', { type: 'range', min: min, max: max, step: 1, value: state[key], 'aria-label': label });
        var started = false;
        inp.addEventListener('input', function () { if (!started) { push(); started = true; } state[key] = Number(inp.value); out.textContent = fmt(state[key]); if (key === 'angle') { state.crop = null; } schedule(); });
        inp.addEventListener('change', function () { started = false; });
        inp.addEventListener('dblclick', function () { push(); state[key] = 0; sync(); schedule(); });
        sliders[key] = { input: inp, out: out };
        return el('label', { class: 'ie-slider' }, [el('span', { class: 'ie-sl-head' }, [el('span', { text: label }), out]), inp]);
      }
      function fmt(v) { return (v > 0 ? '+' : '') + v; }
      function toolBtn(ic, label, fn, extraClass) {
        return el('button', { class: 'btn btn-secondary btn-sm ie-tool' + (extraClass ? ' ' + extraClass : ''), type: 'button', title: label, onclick: fn }, [icon(ic, 16), el('span', { text: label })]);
      }
      var autoBtn = toolBtn('sparkles', 'تحسين تلقائي', function () { push(); state.auto = !state.auto; sync(); schedule(); }, 'ie-auto');
      var grayBtn = toolBtn('contrast', 'أبيض وأسود', function () { push(); state.gray = !state.gray; sync(); schedule(); });
      var flipHBtn = toolBtn('flip-h', 'قلب أفقي', function () { push(); state.flipH = !state.flipH; state.crop = null; sync(); schedule(); });
      var flipVBtn = toolBtn('flip-v', 'قلب عمودي', function () { push(); state.flipV = !state.flipV; state.crop = null; sync(); schedule(); });
      var rotL = toolBtn('rotate-ccw', 'تدوير يسار', function () { rotate(-90); });
      var rotR = toolBtn('rotate-cw', 'تدوير يمين', function () { rotate(90); });
      var cropBtn = toolBtn('crop', 'قص الصورة', function () { startCrop(); }, 'ie-crop-btn');
      var aspectRow = el('div', { class: 'ie-aspects', hidden: true, role: 'group', 'aria-label': 'نسبة القص' });
      ASPECTS.forEach(function (a) {
        var b = el('button', { class: 'chip-btn' + (a === aspect ? ' on' : ''), type: 'button', text: a.label, onclick: function () {
          aspect = a; aspectRow.querySelectorAll('.chip-btn').forEach(function (x) { x.classList.toggle('on', x === b); });
          if (a.r) fitAspect(); drawCrop();
        } });
        aspectRow.appendChild(b);
      });
      var cropActions = el('div', { class: 'ie-crop-actions', hidden: true }, [
        el('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: function () { applyCrop(); } }, [icon('check', 16), 'تطبيق القص']),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: function () { cancelCrop(); } }, 'إلغاء'),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: function () { push(); state.crop = null; cancelCrop(); schedule(); } }, 'إزالة القص'),
      ]);
      var resetBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: function () { if (same(state, DEFAULTS)) return; push(); state = copy(DEFAULTS); cancelCrop(); sync(); schedule(); } }, [icon('x', 16), 'إعادة الضبط']);
      var zoomOut = el('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'تصغير', onclick: function () { setZoom(-1); } }, icon('minus', 16));
      var zoomIn = el('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'تكبير', onclick: function () { setZoom(1); } }, icon('plus', 16));
      var zoomFit = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: function () { zoom = 'fit'; layout(); } }, 'ملاءمة');
      var zoomLbl = el('span', { class: 'ie-zoom-lbl', text: '' });

      var panel = el('div', { class: 'ie-panel' }, [
        el('section', null, [el('h4', { text: 'التدوير والقص' }),
          el('div', { class: 'ie-tools' }, [rotL, rotR, flipHBtn, flipVBtn]),
          slider('angle', 'تقويم الميلان (°)', -45, 45),
          el('div', { class: 'ie-tools' }, [cropBtn]), aspectRow, cropActions]),
        el('section', null, [el('h4', { text: 'الإضاءة والوضوح' }),
          el('div', { class: 'ie-tools' }, [autoBtn, grayBtn]),
          slider('bri', 'الإضاءة', -100, 100), slider('con', 'التباين', -100, 100), slider('sat', 'التشبع', -100, 100), slider('sharp', 'الحدّة', 0, 100)]),
        el('section', { class: 'ie-foot' }, [el('div', { class: 'ie-zoom' }, [zoomOut, zoomLbl, zoomIn, zoomFit]), resetBtn,
          el('p', { class: 'hint', text: 'تُحفظ الصورة المعدّلة كنسخة جديدة في السجل، ويبقى الأصل محفوظاً كما هو للمراجعة والامتثال. نقرة مزدوجة على أي شريط تعيده إلى الصفر.' })]),
      ]);
      var dialog = el('div', { class: 'ie', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'محرر الصور' }, [head, stage, panel]);
      var backdrop = el('div', { class: 'ie-backdrop' }, dialog);
      document.body.appendChild(backdrop);
      document.body.classList.add('ie-open');

      function done(v) {
        document.removeEventListener('keydown', onKey);
        window.removeEventListener('resize', layout);
        backdrop.remove();
        document.body.classList.remove('ie-open');
        if (prevFocus && prevFocus.focus) prevFocus.focus();
        resolve(v);
      }
      function onKey(e) {
        if (e.key === 'Escape') { if (cropMode) cancelCrop(); else if (dirty()) { UI.confirm('إغلاق المحرر', 'ستُفقد التعديلات غير المحفوظة.', 'إغلاق', true).then(function (ok) { if (ok) done(null); }); } else done(null); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
      }
      document.addEventListener('keydown', onKey);
      window.addEventListener('resize', layout);

      function dirty() { return !same(state, DEFAULTS); }
      function push() { history.push(copy(state)); if (history.length > 40) history.shift(); future = []; syncHist(); }
      function undo() { if (!history.length) return; future.push(copy(state)); state = history.pop(); cancelCrop(); sync(); schedule(); }
      function redo() { if (!future.length) return; history.push(copy(state)); state = future.pop(); cancelCrop(); sync(); schedule(); }
      undoBtn.addEventListener('click', undo); redoBtn.addEventListener('click', redo);
      function syncHist() { undoBtn.disabled = !history.length; redoBtn.disabled = !future.length; saveBtn.disabled = !dirty() || !full; }
      function rotate(d) { push(); state.rot = (state.rot + d + 360) % 360; state.crop = null; cancelCrop(); sync(); schedule(); }
      function sync() {
        Object.keys(sliders).forEach(function (k) { sliders[k].input.value = state[k]; sliders[k].out.textContent = fmt(state[k]); });
        autoBtn.classList.toggle('on', state.auto); autoBtn.setAttribute('aria-pressed', String(state.auto));
        grayBtn.classList.toggle('on', state.gray); grayBtn.setAttribute('aria-pressed', String(state.gray));
        flipHBtn.classList.toggle('on', state.flipH); flipVBtn.classList.toggle('on', state.flipV);
        syncHist();
      }

      // ───── المعاينة ─────
      var raf = 0, showOriginal = false;
      function schedule() { if (raf) return; raf = requestAnimationFrame(function () { raf = 0; draw(); }); }
      function geo() {
        var key = [state.rot, state.angle, state.flipH, state.flipV].join(',');
        if (key !== geoKey) { geoCache = geometry(preview, state); geoKey = key; }
        return geoCache;
      }
      function draw() {
        if (!preview) return;
        var out;
        if (showOriginal) out = preview;
        else if (cropMode) out = adjust(copyCanvas(geo()), state); // نعرض الصورة كاملة أثناء تحديد القص
        else { var g2 = geo(); out = state.crop ? adjust(cropped(g2, state.crop), state) : adjust(copyCanvas(g2), state); }
        stageCanvas.width = out.width; stageCanvas.height = out.height;
        stageCanvas.getContext('2d').drawImage(out, 0, 0);
        info.textContent = showOriginal ? 'تعرض الآن: الأصل' : '';
        layout();
      }
      function copyCanvas(c) { var o = canvas(c.width, c.height); o.getContext('2d').drawImage(c, 0, 0); return o; }
      function fitScale() {
        var r = stage.getBoundingClientRect(), pad = 32;
        return Math.min((r.width - pad) / stageCanvas.width, (r.height - pad) / stageCanvas.height, 2);
      }
      function setZoom(dir) {
        var cur = zoom === 'fit' ? fitScale() : zoom;
        zoom = Math.max(0.1, Math.min(4, dir > 0 ? cur * 1.25 : cur / 1.25));
        layout();
      }
      function layout() {
        if (!stageCanvas.width) return;
        var k = zoom === 'fit' ? fitScale() : zoom;
        frame.style.width = Math.round(stageCanvas.width * k) + 'px';
        frame.style.height = Math.round(stageCanvas.height * k) + 'px';
        stage.classList.toggle('ie-scroll', zoom !== 'fit');
        zoomLbl.textContent = Math.round(k * (preview ? preview.width / (full.naturalWidth || 1) : 1) * 100) + '%';
        if (cropMode) drawCrop();
      }
      function hold(on) { showOriginal = on; draw(); }
      compareBtn.addEventListener('pointerdown', function () { hold(true); });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) { compareBtn.addEventListener(ev, function () { if (showOriginal) hold(false); }); });

      // ───── القص ─────
      function startCrop() {
        cropMode = true;
        cropRect = state.crop ? copy(state.crop) : { x: 0.05, y: 0.05, w: 0.9, h: 0.9 };
        if (aspect.r) fitAspect();
        cropBox.hidden = false; aspectRow.hidden = false; cropActions.hidden = false;
        cropBtn.hidden = true;
        dialog.classList.add('cropping');
        draw();
      }
      function cancelCrop() {
        if (!cropMode) return;
        cropMode = false; cropBox.hidden = true; aspectRow.hidden = true; cropActions.hidden = true;
        cropBtn.hidden = false;
        dialog.classList.remove('cropping');
        draw();
      }
      function applyCrop() {
        if (!cropMode) return;
        var r = cropRect;
        var full0 = r.x <= 0.001 && r.y <= 0.001 && r.w >= 0.999 && r.h >= 0.999;
        if (!same(full0 ? null : r, state.crop)) { push(); state.crop = full0 ? null : copy(r); }
        cancelCrop(); sync(); schedule();
      }
      /** يضبط مستطيل القص على النسبة المختارة (بالبكسل الفعلي) مع إبقائه داخل الصورة */
      function fitAspect() {
        var g = geo(), W = g.width, H = g.height, r = aspect.r;
        var cx = (cropRect.x + cropRect.w / 2) * W, cy = (cropRect.y + cropRect.h / 2) * H;
        var w = cropRect.w * W, h = w / r;
        if (h > H * 0.98) { h = H * 0.98; w = h * r; }
        if (w > W * 0.98) { w = W * 0.98; h = w / r; }
        var x = Math.min(Math.max(0, cx - w / 2), W - w), y = Math.min(Math.max(0, cy - h / 2), H - h);
        cropRect = { x: x / W, y: y / H, w: w / W, h: h / H };
      }
      function drawCrop() {
        var fw = frame.clientWidth, fh = frame.clientHeight;
        cropBox.style.left = (cropRect.x * fw) + 'px';
        cropBox.style.top = (cropRect.y * fh) + 'px';
        cropBox.style.width = (cropRect.w * fw) + 'px';
        cropBox.style.height = (cropRect.h * fh) + 'px';
      }
      var drag = null;
      cropBox.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        cropBox.setPointerCapture(e.pointerId);
        drag = { h: e.target.dataset && e.target.dataset.h || 'move', sx: e.clientX, sy: e.clientY, r: copy(cropRect) };
      });
      cropBox.addEventListener('pointermove', function (e) {
        if (!drag) return;
        var fw = frame.clientWidth, fh = frame.clientHeight, g = geo();
        var dx = (e.clientX - drag.sx) / fw, dy = (e.clientY - drag.sy) / fh, r = copy(drag.r), h = drag.h, min = 0.04;
        if (h === 'move') {
          r.x = Math.min(Math.max(0, r.x + dx), 1 - r.w); r.y = Math.min(Math.max(0, r.y + dy), 1 - r.h);
        } else {
          var L = r.x, T = r.y, R = r.x + r.w, B = r.y + r.h;
          if (h.indexOf('w') !== -1) L = Math.min(Math.max(0, L + dx), R - min);
          if (h.indexOf('e') !== -1) R = Math.max(Math.min(1, R + dx), L + min);
          if (h.indexOf('n') !== -1) T = Math.min(Math.max(0, T + dy), B - min);
          if (h.indexOf('s') !== -1) B = Math.max(Math.min(1, B + dy), T + min);
          if (aspect.r) {
            // نحافظ على النسبة: العرض يقود الارتفاع (أو العكس للمقابض العلوية/السفلية)
            var ratioN = aspect.r * g.height / g.width;
            if (h === 'n' || h === 's') { var wN = (B - T) * ratioN, cx = (L + R) / 2; L = cx - wN / 2; R = cx + wN / 2; }
            else { var hN = (R - L) / ratioN; if (h.indexOf('n') !== -1) T = B - hN; else B = T + hN; }
            if (L < 0 || R > 1 || T < 0 || B > 1) return;
          }
          r = { x: L, y: T, w: R - L, h: B - T };
        }
        cropRect = r; drawCrop();
      });
      function endDrag() { drag = null; }
      cropBox.addEventListener('pointerup', endDrag); cropBox.addEventListener('pointercancel', endDrag);

      // ───── الحفظ ─────
      saveBtn.addEventListener('click', function () {
        if (cropMode) applyCrop();
        if (!dirty()) return;
        UI.setBusy(saveBtn, true, 'جارٍ المعالجة…');
        setTimeout(function () {
          try {
            var src = scaled(full, OUTPUT_MAX);
            var res = toJpeg(pipeline(src, state));
            var save = opts.onSave ? opts.onSave({ data: res.data, ops: describe(state), size: res.size }) : null;
            if (save && save.then) {
              save.then(function () { done({ data: res.data, ops: describe(state) }); })
                .catch(function (e) { UI.setBusy(saveBtn, false); UI.toast(e.message || 'تعذّر الحفظ', 'error'); });
            } else done({ data: res.data, ops: describe(state) });
          } catch (e) { UI.setBusy(saveBtn, false); UI.toast('تعذّرت معالجة الصورة: ' + e.message, 'error'); }
        }, 30);
      });

      loadImage(opts.src).then(function (img) {
        full = img;
        preview = scaled(img, PREVIEW_MAX);
        clear(stage); stage.appendChild(frame);
        sync(); draw();
        saveBtn.focus();
      }).catch(function (e) {
        clear(stage); stage.appendChild(el('div', { class: 'ie-loading' }, [icon('alert', 22), el('span', { text: e.message })]));
      });
    });
  }

  root.ImageEditor = { open: open, _pipeline: pipeline, _describe: describe };
})(window);
