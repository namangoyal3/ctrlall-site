/* Lottie stages. Each .mo-fig[data-lottie] loads its JSON and the pinned lottie-web light player only when it
   scrolls near the viewport, plays while it is on screen, and pauses when it is not. data-from / data-to on
   overlays and captions are frame numbers. With prefers-reduced-motion the animation shows its last frame and
   every caption stays visible as a plain list. */
(function () {
  var figs = document.querySelectorAll('.mo-fig[data-lottie]');
  var secs = document.querySelectorAll('.mo-sec .mo-copy, .mo-sec .mo-fig');
  if (!figs.length && !secs.length) return;
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var PLAYER = '/assets/vendor/lottie_light-5.12.2.min.js';
  var MAX_PLAYS = 3, REST_MS = 2600;

  /* entrance: fade and rise once. Elements start visible without JS (the hidden state hangs off .js-mo). */
  if (!reduce && 'IntersectionObserver' in window) {
    document.documentElement.classList.add('js-mo');
    var rio = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); rio.unobserve(e.target); } });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    secs.forEach(function (el) { rio.observe(el); });
  }
  if (!figs.length || !('IntersectionObserver' in window)) return;

  var playerPromise = null;
  function loadPlayer() {
    if (window.lottie) return Promise.resolve(window.lottie);
    if (playerPromise) return playerPromise;
    playerPromise = new Promise(function (ok, fail) {
      var s = document.createElement('script');
      s.src = PLAYER; s.async = true;
      s.onload = function () { ok(window.lottie); };
      s.onerror = fail;
      document.head.appendChild(s);
    });
    return playerPromise;
  }

  function setup(fig) {
    var stage = fig.querySelector('.mo-stage'), host = fig.querySelector('.mo-canvas');
    var timed = fig.querySelectorAll('[data-from]');
    var state = { anim: null, visible: false, plays: 0, timer: 0, finished: false };

    function frame(f) {
      for (var i = 0; i < timed.length; i++) {
        var el = timed[i], from = +el.getAttribute('data-from'), to = el.hasAttribute('data-to') ? +el.getAttribute('data-to') : 1e9;
        el.classList.toggle('on', f >= from && f < to);
      }
    }
    function start() {
      if (!state.anim) return;
      clearTimeout(state.timer);
      if (state.finished) { state.finished = false; state.plays = 0; frame(0); state.anim.goToAndPlay(0, true); }
      else state.anim.play();
    }
    function rest() {
      state.plays++; state.finished = true;
      if (state.plays >= MAX_PLAYS) return;
      state.timer = setTimeout(function () {
        if (!state.visible) return;
        stage.classList.add('fade');
        state.timer = setTimeout(function () {
          state.finished = false; state.anim.goToAndPlay(0, true); frame(0);
          stage.classList.remove('fade');
        }, 380);
      }, REST_MS);
    }

    function init() {
      loadPlayer().then(function (lottie) {
        var anim = lottie.loadAnimation({
          container: host, renderer: 'svg', loop: false, autoplay: false,
          path: fig.getAttribute('data-lottie'),
          rendererSettings: { preserveAspectRatio: 'xMidYMid meet', progressiveLoad: false }
        });
        state.anim = anim;
        anim.addEventListener('DOMLoaded', function () {
          host.setAttribute('data-ready', ''); stage.classList.add('ready');
          if (reduce) {
            anim.goToAndStop(anim.totalFrames - 1, true);
            frame(anim.totalFrames - 1);
            return;
          }
          stage.classList.add('live');
          anim.addEventListener('enterFrame', function (e) { frame(e.currentTime); });
          anim.addEventListener('complete', rest);
          frame(0);
          if (state.visible) start();
        });
      }).catch(function () { /* player failed: the captions stay as a plain list */ });
    }

    /* load a little before it is visible, play only while it is */
    var near = new IntersectionObserver(function (es) {
      if (es[0].isIntersecting) { near.disconnect(); init(); }
    }, { rootMargin: '300px 0px' });
    near.observe(fig);

    var vis = new IntersectionObserver(function (es) {
      state.visible = es[0].isIntersecting;
      if (reduce || !state.anim) return;
      if (state.visible) start(); else { state.anim.pause(); clearTimeout(state.timer); stage.classList.remove('fade'); }
    }, { threshold: 0.35 });
    vis.observe(fig);

    document.addEventListener('visibilitychange', function () {
      if (reduce || !state.anim) return;
      if (document.hidden) { state.anim.pause(); clearTimeout(state.timer); }
      else if (state.visible) start();
    });
  }
  figs.forEach(setup);
})();
