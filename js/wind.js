/* UziWx animated wind: moving streaks that follow a model's 10 m wind (u10, v10 frames).
   One canvas over the map; particles live in screen space and are advected each frame by the
   wind sampled at their map position (bilinear on the value grid). Trails fade by redrawing the
   previous frame slightly transparent. Pauses when the tab is hidden; with reduced motion it
   draws a single still frame of short streaks instead of animating. */
(function (root) {
  "use strict";
  function WXWind(map) {
    var canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
    canvas.className = "windcanvas";
    canvas.setAttribute("aria-hidden", "true");
    map.getCanvasContainer().appendChild(canvas);
    var still = root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var data = null, parts = [], raf = 0, opacity = 0.9, dpr = 1, moving = false;

    function size() {
      var c = map.getCanvas(); dpr = Math.min(root.devicePixelRatio || 1, 2);
      canvas.width = c.clientWidth * dpr; canvas.height = c.clientHeight * dpr;
      canvas.style.width = c.clientWidth + "px"; canvas.style.height = c.clientHeight + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function sample(lon, lat) {
      var p = data.grid.toPixel(lon, lat), x = p[0], y = p[1], w = data.w, h = data.h;
      if (!(x >= 0 && y >= 0 && x < w - 1 && y < h - 1)) return null;
      var x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
      function bl(a) {
        var A = a[i], B = a[i + 1], C = a[i + w], D = a[i + w + 1];
        if (A !== A || B !== B || C !== C || D !== D) return NaN;
        return (A * (1 - fx) + B * fx) * (1 - fy) + (C * (1 - fx) + D * fx) * fy;
      }
      var u = bl(data.u), v = bl(data.v);
      return u === u && v === v ? [u, v] : null;
    }
    function spawn(p) {
      var W = canvas.width / dpr, H = canvas.height / dpr;
      p.x = Math.random() * W; p.y = Math.random() * H; p.age = 0; p.life = 40 + Math.random() * 70;
      return p;
    }
    function count() { var W = canvas.width / dpr, H = canvas.height / dpr; return Math.min(4500, Math.round(W * H / 380)); }
    function colour(mph) {
      // pale lavender for light wind, brand violet for moderate, near white for strong
      if (mph < 8) return "rgba(210,196,255,0.55)";
      if (mph < 16) return "rgba(196,163,255,0.75)";
      if (mph < 28) return "rgba(180,92,255,0.9)";
      if (mph < 45) return "rgba(230,190,255,0.95)";
      return "rgba(255,255,255,1)";
    }
    function step(drawOnly) {
      var W = canvas.width / dpr, H = canvas.height / dpr;
      // fade the trails
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = "rgba(0,0,0," + (still ? 1 : 0.9) + ")";
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = "source-over";
      ctx.lineWidth = 1.25; ctx.lineCap = "round";
      var z = map.getZoom(), k = 0.0009 * Math.pow(2, 6 - Math.min(z, 9)) * (still ? 6 : 1);   // degrees moved per mph per frame
      var groups = {};
      for (var n = 0; n < parts.length; n++) {
        var p = parts[n];
        if (p.age++ > p.life) { spawn(p); continue; }
        var ll = map.unproject([p.x, p.y]), uv = sample(ll.lng, ll.lat);
        if (!uv) { spawn(p); continue; }
        var spd = Math.sqrt(uv[0] * uv[0] + uv[1] * uv[1]);
        var lon2 = ll.lng + uv[0] * k / Math.max(0.2, Math.cos(ll.lat * Math.PI / 180)), lat2 = ll.lat + uv[1] * k;
        var q = map.project([lon2, lat2]);
        if (!(q.x >= 0 && q.y >= 0 && q.x <= W && q.y <= H) || Math.abs(q.x - p.x) > 40) { spawn(p); continue; }
        var c = colour(spd);
        (groups[c] || (groups[c] = [])).push(p.x, p.y, q.x, q.y);
        p.x = q.x; p.y = q.y;
      }
      ctx.globalAlpha = opacity;
      Object.keys(groups).forEach(function (c) {
        var g = groups[c]; ctx.strokeStyle = c; ctx.beginPath();
        for (var i = 0; i < g.length; i += 4) { ctx.moveTo(g[i], g[i + 1]); ctx.lineTo(g[i + 2], g[i + 3]); }
        ctx.stroke();
      });
      ctx.globalAlpha = 1;
    }
    function loop() {
      raf = 0;
      if (!data) return;
      if (!document.hidden && !moving) step();
      if (!still) raf = root.requestAnimationFrame(loop);
    }
    function restart() {
      if (!data) return;
      size(); parts = []; for (var i = 0, n = count(); i < n; i++) parts.push(spawn({}));
      if (still) { for (var s = 0; s < 4; s++) step(); return; }
      if (!raf) raf = root.requestAnimationFrame(loop);
    }
    map.on("movestart", function () { moving = true; ctx.clearRect(0, 0, canvas.width, canvas.height); });
    map.on("moveend", function () { moving = false; restart(); });
    map.on("resize", restart);
    return {
      // u, v: Float32 value arrays (mph) on the model grid; grid from WXModels.grid()
      set: function (u, v, w, h, grid, op) {
        var fresh = !data;
        data = { u: u, v: v, w: w, h: h, grid: grid }; opacity = op == null ? opacity : op;
        canvas.style.display = "block";
        if (fresh || still) restart(); else if (!raf && !still) raf = root.requestAnimationFrame(loop);
      },
      opacity: function (op) { opacity = op; if (still && data) restart(); },
      clear: function () {
        data = null; if (raf) { root.cancelAnimationFrame(raf); raf = 0; }
        ctx.clearRect(0, 0, canvas.width, canvas.height); canvas.style.display = "none";
      },
      speedAt: function (lon, lat) { if (!data) return null; var uv = sample(lon, lat); return uv ? { mph: Math.sqrt(uv[0] * uv[0] + uv[1] * uv[1]), from: (Math.atan2(-uv[0], -uv[1]) * 180 / Math.PI + 360) % 360 } : null; },
    };
  }
  root.WXWind = WXWind;
})(this);
