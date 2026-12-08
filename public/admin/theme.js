/* يطبّق الوضع الفاتح/الداكن قبل الرسم لتجنب الوميض */
(function () {
  try {
    var t = localStorage.getItem('hs_theme');
    if (!t) t = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* ignore */ }
})();
