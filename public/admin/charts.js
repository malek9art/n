/* رسوم Chart.js بهوية الشركة: خطوط رفيعة، نهايات مستديرة، تسميات انتقائية، دعم الوضع الداكن والنقر للتفاصيل. */
(function (root) {
  'use strict';
  var registry = [];

  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function dark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }

  function colors() {
    var d = dark();
    return {
      text: css('--text-2') || '#4A5E75',
      grid: d ? 'rgba(166,184,204,.14)' : 'rgba(8,45,89,.07)',
      surface: css('--surface') || '#fff',
      primary: d ? '#3FB8CF' : '#079BB5',      // series hue
      emphasis: d ? '#D9EFF8' : '#082D59',     // highlighted bar (leader)
      muted: d ? '#27466A' : '#C9DCE8',
      // diverging (1 → 5): red pole · neutral gray · turquoise/navy pole
      diverging: d ? ['#E5677A', '#B07A84', '#7D8B9A', '#4FAFC2', '#7FD6E6'] : ['#C8354A', '#E39AA4', '#AEB8C3', '#4FB3C7', '#0A6F86'],
    };
  }

  // value labels at bar tips (selective: one number per bar)
  var tipLabels = {
    id: 'tipLabels',
    afterDatasetsDraw: function (chart, args, opts) {
      if (!opts || !opts.enabled) return;
      var c = colors();
      var ctx = chart.ctx;
      var horizontal = chart.options.indexAxis === 'y';
      chart.data.datasets.forEach(function (ds, di) {
        var meta = chart.getDatasetMeta(di);
        if (meta.hidden) return;
        meta.data.forEach(function (bar, i) {
          var v = ds.data[i];
          if (v == null) return;
          var label = opts.format ? opts.format(v, i) : String(v);
          ctx.save();
          ctx.font = '500 12px ' + (css('--font') || 'sans-serif');
          ctx.fillStyle = c.text;
          if (horizontal) {
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, bar.x - 6, bar.y);
          } else {
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            ctx.fillText(label, bar.x, bar.y - 4);
          }
          ctx.restore();
        });
      });
    },
  };

  function baseOptions(o) {
    var c = colors();
    var font = { family: css('--font') || 'sans-serif', size: 12.5 };
    Chart.defaults.font.family = font.family;
    Chart.defaults.color = c.text;
    var horizontal = !!o.horizontal;
    var valueAxis = {
      beginAtZero: true, max: o.max, suggestedMax: o.suggestedMax,
      grid: { color: c.grid, drawTicks: false, lineWidth: 1 }, border: { display: false },
      ticks: { color: c.text, font: font, padding: 8, precision: o.precision != null ? o.precision : 0, stepSize: o.stepSize, callback: o.tickFormat },
    };
    var catAxis = {
      grid: { display: false }, border: { color: c.grid },
      ticks: { color: c.text, font: font, padding: 6, autoSkip: false, callback: function (v) {
        var l = this.getLabelForValue(v);
        var max = o.labelMax || 34;
        return l && l.length > max ? l.slice(0, max - 1) + '…' : l;
      } },
    };
    if (horizontal) { valueAxis.position = 'bottom'; valueAxis.reverse = true; catAxis.position = 'right'; }
    return {
      responsive: true, maintainAspectRatio: false, indexAxis: horizontal ? 'y' : 'x',
      animation: o.animation === false ? false : { duration: 500 },
      layout: { padding: horizontal ? { left: 40 } : { top: 22 } },
      scales: horizontal ? { x: valueAxis, y: catAxis } : { x: catAxis, y: valueAxis },
      plugins: {
        legend: { display: false },
        tooltip: {
          rtl: true, textDirection: 'rtl', backgroundColor: '#082D59', padding: 10, cornerRadius: 10,
          titleFont: { family: font.family, size: 13, weight: '600' }, bodyFont: { family: font.family, size: 12.5 },
          displayColors: false,
          callbacks: { label: o.tooltip || function (ctx) { return String(ctx.formattedValue); } },
        },
        tipLabels: { enabled: o.tipLabels !== false, format: o.tipFormat },
      },
      onHover: function (evt, els) { evt.native.target.style.cursor = els.length && o.onClick ? 'pointer' : 'default'; },
      onClick: function (evt, els) { if (els.length && o.onClick) o.onClick(els[0].index); },
    };
  }

  /** bar(canvas, { labels, values, colors?, horizontal, onClick, tooltip, tipFormat, max }) */
  function bar(canvas, o) {
    var c = colors();
    var bg = o.colorFn ? o.colorFn(c) : o.values.map(function (_, i) { return o.highlight === i ? c.emphasis : c.primary; });
    var chart = new Chart(canvas, {
      type: 'bar',
      data: { labels: o.labels, datasets: [{ data: o.values, backgroundColor: bg, hoverBackgroundColor: bg,
        borderRadius: 4, borderSkipped: 'start', maxBarThickness: 24, categoryPercentage: 0.72, barPercentage: 0.9 }] },
      options: baseOptions(o),
      plugins: [tipLabels],
    });
    chart.$opts = o;
    registry.push({ canvas: canvas, chart: chart, type: 'bar', o: o });
    return chart;
  }

  function destroyAll() {
    registry.forEach(function (r) { try { r.chart.destroy(); } catch (e) { /* ignore */ } });
    registry = [];
  }

  /** Re-creates charts after a theme change so colors are re-selected for the surface. */
  function retheme() {
    var old = registry;
    registry = [];
    old.forEach(function (r) {
      try { r.chart.destroy(); } catch (e) { /* ignore */ }
      if (document.body.contains(r.canvas)) bar(r.canvas, r.o);
    });
  }

  root.Charts = { bar: bar, colors: colors, destroyAll: destroyAll, retheme: retheme };
})(window);
