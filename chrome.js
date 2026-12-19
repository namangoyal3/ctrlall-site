/* Shared site chrome behaviour: the light switch and the phone menu.
   The saved theme is applied before first paint by the inline head script that build-chrome.py stamps. */
(function () {
  var root = document.documentElement;
  var KEY = 'ctrlall-site-theme';
  var btn = document.querySelector('[data-theme-toggle]');
  var meta = document.querySelector('meta[name="theme-color"]');
  function sync() {
    var light = root.dataset.theme === 'light';
    if (btn) {
      btn.setAttribute('aria-label', light ? 'Switch to dark theme' : 'Switch to light theme');
      btn.setAttribute('aria-pressed', light ? 'true' : 'false');
    }
    if (meta) meta.setAttribute('content', light ? '#ffffff' : '#07080a');
  }
  sync();
  if (btn) btn.addEventListener('click', function () {
    var next = root.dataset.theme === 'light' ? 'dark' : 'light';
    root.dataset.theme = next;
    try { localStorage.setItem(KEY, next); } catch (_) {}
    sync();
  });

  /* phone menu: a native popover. Close it when a link inside is followed (same-page anchors do not unload). */
  var menu = document.getElementById('nav-menu');
  var menuBtn = document.querySelector('.menu-btn');
  if (!menu || !menuBtn) return;
  if (typeof menu.showPopover !== 'function') {
    /* no popover support: a plain toggle */
    menu.hidden = true; menu.removeAttribute('popover');
    menuBtn.addEventListener('click', function () { menu.hidden = !menu.hidden; menuBtn.setAttribute('aria-expanded', String(!menu.hidden)); });
    menu.addEventListener('click', function (e) { if (e.target.closest('a')) { menu.hidden = true; menuBtn.setAttribute('aria-expanded', 'false'); } });
    return;
  }
  menu.addEventListener('toggle', function (e) { menuBtn.setAttribute('aria-expanded', e.newState === 'open' ? 'true' : 'false'); });
  menu.addEventListener('click', function (e) { if (e.target.closest('a')) menu.hidePopover(); });
})();

/* a box that scrolls sideways (wide table, code block) must be reachable by keyboard; Safari does not do it alone */
document.querySelectorAll('main pre, main .tbl, main .cmp-scroll').forEach(function (box) {
  if (box.scrollWidth > box.clientWidth) box.tabIndex = 0;
});
