// Pure geometry for the tray icon digits (no Firefox or Windows calls, so it
// can be tested on its own). Bars are sized from one thickness each, so every
// bar of a digit has the same thickness at any icon size: no 5-pixel top bar
// over a 6-pixel bottom bar, which rounding each edge separately gave.
//
// Design grid (32 x 32, like Dockium): digit cell 13 x 28, horizontal bars 5
// thick, vertical strokes 4 thick, 2 apart, bottom aligned.

const CELL_W = 13;
const CELL_H = 28;
const GAP = 2;
const BAR_H = 5; // horizontal bars
const BAR_V = 4; // vertical strokes

// SOFT_EDGES: keep the exact scaled size instead of snapping every edge to a
// whole pixel. A bar that does not land on a pixel edge then ends in a
// partly transparent pixel (like Dockium's digits), and bars of the same
// design thickness always look equally thick. At full size (32 px) nothing
// changes. Set to false for hard, whole-pixel edges.
const SOFT_EDGES = true;

const px = (value, k) =>
  SOFT_EDGES ? value * k : Math.max(1, Math.round(value * k));
const snap = value => (SOFT_EDGES ? value : Math.round(value));

export function metrics(size) {
  const k = size / 32;
  const H = px(CELL_H, k);
  return {
    k,
    W: px(CELL_W, k),
    H,
    gap: px(GAP, k),
    bh: px(BAR_H, k),
    bv: px(BAR_V, k),
    top: Math.max(0, size - H), // digits sit on the bottom edge
  };
}

// -> { w, rects: [[x, y, w, h], ...] }, relative to the top-left of the cell
function glyph(ch, m) {
  const { W, H, bh, bv, k } = m;
  const midY = snap((H - bh) / 2); // middle bar, centred
  const seg = {
    a: [0, 0, W, bh],
    d: [0, H - bh, W, bh],
    g: [0, midY, W, bh],
    f: [0, 0, bv, midY + bh],
    e: [0, midY, bv, H - midY],
    b: [W - bv, 0, bv, midY + bh],
    c: [W - bv, midY, bv, H - midY],
  };
  const digits = {
    0: "abcdef",
    1: "bc",
    2: "abged",
    3: "abgcd",
    4: "fgbc",
    5: "afgcd",
    6: "afgedc",
    7: "abc",
    8: "abcdefg",
    9: "abfgcd",
  };
  if (ch === "1") {
    // Dockium's "1": stem, a flag on the left and a full-width foot
    const stemX = snap((W - bh) / 2);
    return {
      w: W,
      rects: [
        [stemX, 0, bh, H],
        [0, px(6, k), stemX + bh, px(6, k)],
        [0, H - bh, W, bh],
      ],
    };
  }
  if (ch in digits) {
    return { w: W, rects: [...digits[ch]].map(s => seg[s]) };
  }
  if (ch === ":") {
    return {
      w: bh,
      rects: [
        [0, px(7, k), bh, bh],
        [0, px(17, k), bh, bh],
      ],
    };
  }
  // "D": a zero with the right-hand corners cut off
  return {
    w: W,
    rects: [
      [0, 0, bv, H],
      [0, 0, W - bv, bh],
      [0, H - bh, W - bv, bh],
      [W - bv, bh - 1, bv, H - 2 * bh + 2],
    ],
  };
}

// -> { rects: [[x, y, w, h], ...] in icon pixels, right, top, k }
// right = x just after the last digit, top = y of the top of the digits.
export function layout(text, size) {
  const m = metrics(size);
  const glyphs = [...text].map(ch => glyph(ch, m));
  const width =
    glyphs.reduce((sum, g) => sum + g.w, 0) + m.gap * (glyphs.length - 1);
  const area = 2 * m.W + m.gap; // room for two digits
  const x0 = Math.max(0, snap((area - width) / 2));
  const rects = [];
  let x = x0;
  for (const g of glyphs) {
    for (const [rx, ry, rw, rh] of g.rects) {
      rects.push([x + rx, m.top + ry, rw, rh]);
    }
    x += g.w + m.gap;
  }
  return { rects, right: x0 + width, top: m.top, k: m.k };
}
