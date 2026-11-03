/* Grid layout maths: tiles are {x, y, w, h} in grid cells. */
(function () {
  'use strict';
  var L = CD.layout = {};

  L.rectOf = function (t) { return { id: t.id, x: t.x, y: t.y, w: t.w, h: t.h }; };
  L.overlaps = function (a, b) { return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h; };
  L.same = function (a, b) { return !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h; };

  function anyOverlap(list, r) {
    for (var i = 0; i < list.length; i++) if (L.overlaps(list[i], r)) return true;
    return false;
  }
  function readingOrder(a, b) { return a.y - b.y || a.x - b.x; }

  // Push `others` down (in reading order) until none overlaps anything already placed.
  L.settle = function (placed, others) {
    others.sort(readingOrder);
    for (var i = 0; i < others.length; i++) {
      var t = others[i];
      while (anyOverlap(placed, t)) t.y++;
      placed.push(t);
    }
  };

  // Move/resize tile `id` to `rect`. Dropping onto a single same-size tile swaps the two;
  // anything else in the way is pushed down.
  L.resolve = function (rects, id, rect) {
    var out = rects.map(function (r) { return CD.u.extend({}, r); });
    var moved = CD.u.find(out, function (r) { return r.id === id; });
    var orig = CD.u.extend({}, moved);
    moved.x = rect.x; moved.y = rect.y; moved.w = rect.w; moved.h = rect.h;
    var hits = out.filter(function (r) { return r !== moved && L.overlaps(r, moved); });
    if (hits.length === 1 && hits[0].w === orig.w && hits[0].h === orig.h && rect.w === orig.w && rect.h === orig.h) {
      var other = hits[0];
      var spot = { x: orig.x, y: orig.y, w: other.w, h: other.h };
      var clear = !L.overlaps(spot, moved) && !anyOverlap(out.filter(function (r) { return r !== other && r !== moved; }), spot);
      if (clear) {
        other.x = orig.x;
        other.y = orig.y;
        return out;
      }
    }
    L.settle([moved], out.filter(function (r) { return r !== moved; }));
    return out;
  };

  L.firstFree = function (rects, w, h, cols) {
    w = Math.min(w, cols);
    for (var y = 0; y < 1000; y++) {
      for (var x = 0; x + w <= cols; x++) {
        var r = { x: x, y: y, w: w, h: h };
        if (!anyOverlap(rects, r)) return r;
      }
    }
    return { x: 0, y: 1000, w: w, h: h };
  };

  // Narrow screens: keep reading order, pack into fewer columns.
  L.flow = function (rects, cols) {
    var out = [];
    rects.slice().sort(readingOrder).forEach(function (r) {
      var p = L.firstFree(out, r.w, r.h, cols);
      p.id = r.id;
      out.push(p);
    });
    return out;
  };

  L.fitToColumns = function (tiles, cols) {
    var rects = tiles.map(function (t) {
      var w = Math.min(t.w, cols);
      return { id: t.id, x: Math.min(t.x, cols - w), y: t.y, w: w, h: t.h };
    });
    L.settle([], rects);
    var byId = {};
    rects.forEach(function (r) { byId[r.id] = r; });
    tiles.forEach(function (t) { var r = byId[t.id]; t.x = r.x; t.y = r.y; t.w = r.w; t.h = r.h; });
  };
})();
