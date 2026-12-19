/* Feature scenes. Each .mo-fig[data-scene] fetches its scene (plain HTML; the CSS is in motion.css) when it
   scrolls near the viewport, plays while it is on screen, and pauses when it is not. data-from / data-to on
   captions are frames at 30 per second; data-end is the length of the scene in seconds. With
   prefers-reduced-motion the scene shows its last frame and every caption stays visible as a plain list. */
(function () {
  var figs = document.querySelectorAll('.mo-fig[data-scene]');
  var secs = document.querySelectorAll('.mo-sec .mo-copy, .mo-sec .mo-fig');
  if (!figs.length && !secs.length) return;
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var MAX_PLAYS = 3, REST_MS = 2600, FPS = 30;

  /* entrance: fade and rise once. Elements start visible without JS (the hidden state hangs off .js-mo). */
  if (!reduce && 'IntersectionObserver' in window) {
    document.documentElement.classList.add('js-mo');
    var rio = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); rio.unobserve(e.target); } });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    secs.forEach(function (el) { rio.observe(el); });
  }
  if (!figs.length || !('IntersectionObserver' in window) || !window.fetch) return;
  var canPath = window.CSS && CSS.supports && CSS.supports('offset-path', "path('M 0 0')");

  /* where an element sits in its scene: offsets ignore the transforms the scene animates */
  function at(sc, el, fx, fy) {
    var x = el.offsetWidth * fx, y = el.offsetHeight * fy;
    for (; el && el !== sc; el = el.offsetParent) { x += el.offsetLeft; y += el.offsetTop; }
    return [x, y];
  }
  /* aim the cursors, taps and light beams at what they point to */
  function layout(sc) {
    sc.querySelectorAll('[data-at]').forEach(function (el) {
      var t = sc.querySelector(el.getAttribute('data-at'));
      if (!t) return;
      var p = at(sc, t, 0.5, 0.5);
      el.style.setProperty('--tx', p[0] + 'px'); el.style.setProperty('--ty', p[1] + 'px');
    });
    sc.querySelectorAll('[data-beam]').forEach(function (b) {
      var q = b.getAttribute('data-beam').split('|'), from = sc.querySelector(q[0]), to = sc.querySelector(q[1]);
      if (!canPath || !from || !to) { b.style.display = 'none'; return; }
      var a = at(sc, from, 0.5, 0.5), z = at(sc, to, 0.72, 0.5), k = sc.offsetWidth / 960;
      var d = 'M ' + a[0] + ' ' + a[1] + ' C ' + (a[0] - 30 * k) + ' ' + (a[1] - 170 * k) + ', ' + (z[0] + 90 * k) + ' ' + (z[1] - 150 * k) + ', ' + z[0] + ' ' + z[1];
      b.style.offsetPath = "path('" + d + "')";
      var trail = sc.querySelector(b.getAttribute('data-trail')), flash = sc.querySelector(b.getAttribute('data-flash'));
      if (trail) trail.setAttribute('d', d);
      if (flash) { flash.style.left = (z[0] - flash.offsetWidth / 2) + 'px'; flash.style.top = (z[1] - flash.offsetHeight / 2) + 'px'; }
    });
  }

  function setup(fig) {
    var stage = fig.querySelector('.mo-stage'), host = fig.querySelector('.mo-canvas');
    var timed = fig.querySelectorAll('[data-from]'), end = (+fig.getAttribute('data-end') || 8) * 1000;
    var st = { sc: null, visible: false, running: false, plays: 0, t: 0, last: 0, raf: 0, timer: 0 };

    function frame(ms) {
      var f = ms * FPS / 1000;
      for (var i = 0; i < timed.length; i++) {
        var el = timed[i], from = +el.getAttribute('data-from'), to = el.hasAttribute('data-to') ? +el.getAttribute('data-to') : 1e9;
        el.classList.toggle('on', f >= from && f < to);
      }
    }
    function seek(ms) {
      if (!st.sc.getAnimations) return;
      st.sc.getAnimations({ subtree: true }).forEach(function (a) { a.currentTime = ms; });
    }
    function tick(now) {
      st.t += now - st.last; st.last = now; frame(st.t);
      if (st.t >= end) { stop(); rest(); return; }
      st.raf = requestAnimationFrame(tick);
    }
    function play() {
      if (!st.sc || st.running) return;
      clearTimeout(st.timer);
      if (st.t >= end) { st.plays = 0; st.t = 0; seek(0); frame(0); }
      st.running = true; st.sc.classList.add('sc-play');
      st.last = performance.now(); st.raf = requestAnimationFrame(tick);
    }
    function stop() {
      st.running = false; cancelAnimationFrame(st.raf);
      if (st.sc) st.sc.classList.remove('sc-play');
    }
    function rest() {
      st.plays++;
      if (st.plays >= MAX_PLAYS) return;
      st.timer = setTimeout(function () {
        if (!st.visible) return;
        stage.classList.add('fade');
        st.timer = setTimeout(function () {
          st.t = 0; seek(0); frame(0); stage.classList.remove('fade'); play();
        }, 380);
      }, REST_MS);
    }

    function init() {
      var src = fig.getAttribute('data-scene');
      if (!/^\/assets\/scenes\/[a-z0-9-]+\.html$/.test(src)) return; // only our own scene files
      fetch(src).then(function (r) {
        if (!r.ok) throw new Error('scene ' + r.status);
        if ((r.headers.get('content-type') || '').indexOf('text/html') !== 0) throw new Error('scene type');
        return r.text();
      }).then(function (html) {
        host.innerHTML = html; st.sc = host.firstElementChild;
        layout(st.sc);
        if ('ResizeObserver' in window) new ResizeObserver(function () { layout(st.sc); }).observe(stage);
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { layout(st.sc); });
        host.setAttribute('data-ready', ''); stage.classList.add('ready');
        if (reduce) { seek(end); frame(end); return; }
        stage.classList.add('live'); frame(0);
        if (st.visible) play();
      }).catch(function () { /* no scene: the captions stay as a plain list */ });
    }

    /* load a little before it is visible, play only while it is */
    var near = new IntersectionObserver(function (es) {
      if (es[0].isIntersecting) { near.disconnect(); init(); }
    }, { rootMargin: '300px 0px' });
    near.observe(fig);

    var vis = new IntersectionObserver(function (es) {
      st.visible = es[0].isIntersecting;
      if (reduce || !st.sc) return;
      if (st.visible) play(); else { stop(); clearTimeout(st.timer); stage.classList.remove('fade'); }
    }, { threshold: 0.35 });
    vis.observe(fig);

    document.addEventListener('visibilitychange', function () {
      if (reduce || !st.sc) return;
      if (document.hidden) { stop(); clearTimeout(st.timer); }
      else if (st.visible) play();
    });
  }
  figs.forEach(setup);
})();
