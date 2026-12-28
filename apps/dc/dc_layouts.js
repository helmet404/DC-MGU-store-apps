'use strict';
/**
 * The cluster layouts (setting "Cluster layout"): DC's own (dc_geometry.js) and four more that show the same readings in
 * another look. Each is one geometry table with the fields dc_cluster.js draws from, so a reading is worked out once and
 * only its place, font and colour differ.
 *
 *   dc        DC: the rev bar along the top, the map on the left, the speed and gear on the right
 *   cockpit   Live Cockpit: two open neon outlines, the speed on the left and the revs on the right
 *   dials     Round dials: two round dials with needles, and small round gauges beside them
 *   g80       G80 inspired: two angular scales with a thick lit band
 *   msport    M Sport: two dark plates, each with a segmented bar on top
 *
 *   ┌───────────────────────────────────────────────────────────┐      the four others share one plan:
 *   │   ╭──160          ┌───────────────────┐          8──╮     │      the speed's instrument on the left, the revs' on the
 *   │  ╱                │ (70)  the map     │              ╲(P)│      right (the same shape, mirrored), the map between them
 *   │ │     63 mph      │                   │    4  2.1    │   │      with the speed limit sign, the drive mode badge and now
 *   │ │   cruise        │ [SPORT]           │   BOOST      │   │      playing, and DC's bottom row under it all
 *   │  ╲___ 20 0        │ [art] title       │   OIL   0 __╱    │
 *   ├───────────────────┴───────────────────┴───────────────────┤
 *   │ ⛽ 261 mi 62% | E ▮▮▮▯ F  (car) 🔋64% 18 mi [BMW]  🌡 92 | +8 │
 *   └───────────────────────────────────────────────────────────┘
 *
 * Coordinates of the two instruments are the left one's; the right one's x is 1920 less that. The KOMBI's warning-light box
 * (dc_geometry.js TELLTALE: from x 1770, y 170..265) is then x under 150 on the left: both instruments stay clear of it, so
 * they match. The hood's corners and BMW's gear block in the bottom strip are DC's (dc_geometry.js header).
 */
const DC = require('./dc_geometry');

const W = DC.W, H = DC.H;
/** The scales' ends. Speed: the 330e does 143 mph (230 km/h). [end, a number every, small marks between two numbers] */
const SPEED_SCALE = { mph: [160, 20, 2], 'km/h': [260, 20, 2] };
const REV_SCALE = [8, 1, 2];

/* ---------------------------------------------------------------- a scale along a line of straight parts */

/**
 * An open scale outline: straight parts through `pts` (convex, clockwise on screen, from the scale's 0 to its end), the
 * corners rounded over about `k` px (1: sharp). { parts, len, k, field(x, y) -> [d, s], at(s, d) -> [x, y] }: d is the
 * distance outside the line (negative inside), s the px along it from its start. dc_layout_shaders.js writes the same sum
 * in GLSL, so the numbers sit exactly at the marks.
 */
function outline(pts, k) {
    const parts = [];
    let len = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], dx = pts[i + 1][0] - a[0], dy = pts[i + 1][1] - a[1], l = Math.sqrt(dx * dx + dy * dy);
        parts.push({ a, t: [dx / l, dy / l], n: [dy / l, -dx / l], s: len, l });
        len += l;
    }
    const field = (x, y) => {
        let d = 0, s = 0;
        parts.forEach((p, i) => {
            const px = x - p.a[0], py = y - p.a[1], pd = px * p.n[0] + py * p.n[1], ps = p.s + px * p.t[0] + py * p.t[1];
            if (!i) { d = pd; s = ps; return; }
            const h = Math.max(0, Math.min(1, 0.5 + 0.5 * (pd - d) / k));
            d = d + (pd - d) * h + k * h * (1 - h);
            s = s + (ps - s) * h;
        });
        return [d, s];
    };
    /** The point `d` outside the line at `s` along it (Newton from the straight part's own point). */
    const at = (s, d) => {
        const p = parts.reduce((b, q) => (s >= q.s ? q : b), parts[0]);
        let x = p.a[0] + p.t[0] * (s - p.s) + p.n[0] * d, y = p.a[1] + p.t[1] * (s - p.s) + p.n[1] * d;
        for (let i = 0; i < 12; i++) {
            const f = field(x, y), fx = field(x + 0.5, y), fy = field(x, y + 0.5);
            const a = (fx[0] - f[0]) * 2, b = (fy[0] - f[0]) * 2, c = (fx[1] - f[1]) * 2, e = (fy[1] - f[1]) * 2, det = a * e - b * c;
            if (Math.abs(det) < 1e-3) break;
            const rd = d - f[0], rs = s - f[1];
            x += (rd * e - b * rs) / det; y += (a * rs - rd * c) / det;
        }
        return [x, y];
    };
    return { parts, len, k, field, at };
}

/* ---------------------------------------------------------------- what the four share */

const mirror = (box) => ({ x: W - box.x - box.w, y: box.y, w: box.w, h: box.h });
const FONT = { speed: 'ly_speed', unit: 'ly_unit', gear: 'ly_gear', scale: 'ly_scale', big: 'ly_big', small: 'ly_small', val: 'ly_val', lab: 'ly_lab', mode: 'ly_mode', rpm: 'ly_unit', rpmNum: 'ly_num' };
const WHITE = [246, 248, 252, 255];
const RED = [255, 84, 84, 255];

/** The drive mode badge in a w x 56 box at x, y: its flag and its text. */
function badge(x, y, w) {
    return { y0: y, y1: y + 56, l: x, r: x + w, flag: { x: x + 24, y: y + 14, w: 44, h: 28 }, text: { x: x + 88, y: y + 12, w: w - 108, h: 34 } };
}

/**
 * A layout of the shared plan. o: id, spd (the left instrument's live layer; the revs' is its mirror), left (the left text
 * layer's box; the right one's is its mirror), scale(s) for the numbers, and any field that differs.
 */
function plan(o) {
    const NP = o.NP_CARD || { x: 546, y: 484, w: 640, h: 108, art: 92, pad: 8, r: 12 };
    const M = o.MODE || badge(NP.x, 414, 380);
    M.low = NP.y + NP.h - M.y1;
    const G = Object.assign({
        W, H, TELLTALE: DC.TELLTALE, BOTTOM: DC.BOTTOM, LINES: DC.LINES,
        MAP: { x: 530, y: 108, w: 860, h: 496, r: 26, fade: 10, aim: [0.6, 0.48] },
        LIMIT: { x: 552, y: 132, w: 90, h: 112 },
        MEDIA: { x: 672, y: 172, w: 690, art: 220, tx: 254, titleY: 40, artistY: 100, barY: 196, barW: 400, barH: 6 },
        AT: { speed: 'left', cruise: 'left', gear: 'right', rows: 'right', rpm: 'right', mid: 'mid' },
        FONT, NP_CARD: NP, MODE: M,
        COL: { label: [120, 200, 255, 255], gear: WHITE, artist: [110, 195, 255, 255], bar: [60, 180, 255, 255], track: [44, 60, 84, 255] },
    }, o);
    G.EFFECTS = [['plate', { x: 0, y: 0, w: W, h: H }, 0], ['spd', o.spd, 1], ['rev', mirror(o.spd), 1], ['bottom', DC.BOTTOM.layer, 1]];
    G.TEXT = { left: o.left, right: mirror(o.left), mid: o.mid || { x: 540, y: 124, w: 840, h: 476 }, bottom: DC.TEXT.bottom };
    /** The numbers of both scales. unit: 'mph' or 'km/h'; red: the red zone's start in thousands. */
    G.labels = (unit, red) => {
        const out = [], S = SPEED_SCALE[unit], R = REV_SCALE;
        const add = (at, key, v, end, colour) => {
            const p = G.numberAt(v / end, at);
            if (p) out.push({ at, key, text: String(v), x: at === 'right' ? W - p[0] : p[0], y: p[1], centre: true, colour });
        };
        for (let v = 0; v <= S[0]; v += G.speedStep ? G.speedStep[unit] : S[1]) add('left', 'v' + unit + v, v, S[0], G.COL.number || WHITE);
        for (let v = 0; v <= R[0]; v += G.revStep || R[1]) add('right', 'r' + v, v, R[0], v >= red ? RED : G.COL.number || WHITE);
        return out;
    };
    return G;
}

/* ---------------------------------------------------------------- Live Cockpit */

/** The outline: along the bottom, up the outer side, over the top. On the right its slope passes under the warning-light box. */
const COCKPIT_LINE = outline([[352, 590], [168, 590], [80, 492], [80, 398], [240, 170], [486, 170]], 64);
const COCKPIT = plan({
    id: 'cockpit',
    LINE: COCKPIT_LINE,
    spd: { x: 56, y: 146, w: 452, h: 468 },
    left: { x: 96, y: 184, w: 420, h: 388 },
    numberAt: (fr) => COCKPIT_LINE.at(fr * COCKPIT_LINE.len, -42),
    SPEED: { cx: 373, y: 278, h: 100, w: 262, gap: 8 },
    RULE: { y: 385, x0: 190, x1: 500 },
    CRUISE: { style: 'row', x: 206, y: 395, w: 294, h: 104 },
    GEAR: { cx: W - 440, cy: 324, w: 100 },
    RPM: { x: W - 386, y: 328, w: 156, h: 44, align: 'right', number: true, unit: 'x1000' },
    GAUGES: {
        style: 'bar', l: W - 500, r: W - 204, barH: 6, textH: 40,
        rows: [{ textY: 397, barY: 439 }, { textY: 464, barY: 506 }],
        rows3: [{ textY: 391, barY: 430 }, { textY: 437, barY: 476 }, { textY: 483, barY: 522 }],
    },
});

/* ---------------------------------------------------------------- Round dials */

/** A dial: its centre, the rim's outer radius, the scale's radius; the scale runs 270 degrees from bottom left to bottom right. */
const DIAL = { x: 470, y: 336, r: 232, scale: 196, num: 146, hub: 24, sweep: 270 };
/** The small gauges' centres (the left one's coordinates) and radius: beside the dials, under the warning-light box. */
const POD = { x: 120, r: 80, top: 384, low: 560, scale: 64 };
const DIALS = plan({
    id: 'dials',
    DIAL, POD,
    spd: { x: DIAL.x - 206, y: DIAL.y - 206, w: 412, h: 412 },
    left: { x: 30, y: 172, w: 620, h: 472 },
    mid: { x: 644, y: 124, w: 632, h: 480 },
    numberAt: (fr, at) => {
        const a = (fr - 0.5) * DIAL.sweep * Math.PI / 180 * (at === 'right' ? -1 : 1);        // from straight up, clockwise on the panel
        return [DIAL.x + Math.sin(a) * DIAL.num, DIAL.y - Math.cos(a) * DIAL.num];
    },
    FONT: Object.assign({}, FONT, { speed: 'ly_dial', gear: 'ly_dial' }),
    SPEED: { cx: DIAL.x, y: 402, h: 72, w: 156, under: 480 },
    CRUISE: { style: 'stack', x: 30, y: 478, w: 180, h: 158 },
    GEAR: { cx: W - DIAL.x, cy: 437, w: 120 },
    RPM: { x: W - DIAL.x - 80, y: 240, w: 160, h: 28, align: 'center', label: 'x1000 rpm' },
    GAUGES: {
        style: 'pod',
        rows: [{ cx: POD.x, cy: POD.top, at: 'left' }, { cx: W - POD.x, cy: POD.top, at: 'right' }],
        rows3: [{ cx: POD.x, cy: POD.top, at: 'left' }, { cx: W - POD.x, cy: POD.top, at: 'right' }, { cx: W - POD.x, cy: POD.low, at: 'right' }],
    },
    MAP: { x: 620, y: 108, w: 680, h: 496, r: 26, fade: 34, aim: [0.5, 0.48] },
    LIMIT: { x: 726, y: 132, w: 90, h: 112 },
    NP_CARD: { x: 652, y: 492, w: 616, h: 108, art: 92, pad: 8, r: 12 },
    MODE: badge(770, 422, 380),
    // the cover on top, its text under it: there is no room for both side by side between the dials
    MEDIA: { stack: true, x: 712, y: 126, w: 496, art: 220, titleY: 230, artistY: 286, barY: 386, barW: 300, barH: 6 },
});

/* ---------------------------------------------------------------- G80 inspired */

const G80_LINE = outline([[424, 600], [196, 586], [92, 446], [106, 372], [248, 170], [470, 170]], 1);
const G80 = plan({
    id: 'g80',
    LINE: G80_LINE,
    BAND: 11,                                                     // half the band's width
    spd: { x: 64, y: 144, w: 420, h: 478 },
    left: { x: 104, y: 184, w: 410, h: 386 },
    numberAt: (fr) => G80_LINE.at(fr * G80_LINE.len, -46),
    AT: { speed: 'left', cruise: 'left', gear: 'left', rows: 'right', rpm: 'right', mid: 'mid' },
    FONT: Object.assign({}, FONT, { gear: 'ly_gear_s', rpmNum: 'ly_speed' }),
    SPEED: { cx: 370, y: 238, h: 92, w: 192, under: 333 },
    GEAR: { cx: 370, cy: 388, w: 90 },
    CRUISE: { style: 'row', x: 222, y: 418, w: 284, h: 104 },
    RPM: { x: W - 480, y: 238, w: 220, h: 122, number: true, under: 95, unit: 'x1000 rpm' },
    GAUGES: {
        style: 'bar', l: W - 500, r: W - 212, barH: 6, textH: 40,
        rows: [{ textY: 380, barY: 422 }, { textY: 450, barY: 492 }],
        rows3: [{ textY: 372, barY: 411 }, { textY: 420, barY: 459 }, { textY: 468, barY: 507 }],
    },
});
G80.COL = Object.assign({}, G80.COL, { gear: [40, 170, 255, 255], number: [214, 222, 232, 255] });

/* ---------------------------------------------------------------- M Sport */

/** The plate, its bar on top (`segs` blocks) and the line over its caption. */
const PLATE = { x: 160, y: 142, w: 354, h: 462, r: 20, bar: { x0: 184, x1: 490, y0: 170, y1: 200, segs: 16 }, line: 556 };
const MSPORT = plan({
    id: 'msport',
    PLATE,
    spd: { x: PLATE.bar.x0 - 14, y: PLATE.bar.y0 - 14, w: PLATE.bar.x1 - PLATE.bar.x0 + 28, h: 58 },
    left: { x: 172, y: 204, w: 336, h: 396 },
    numberAt: (fr) => [PLATE.bar.x0 + 8 + (PLATE.bar.x1 - PLATE.bar.x0 - 28) * fr, 220],
    speedStep: { mph: 40, 'km/h': 60 }, revStep: 2,
    AT: { speed: 'left', cruise: 'left', gear: 'left', rows: 'right', rpm: 'right', mid: 'mid' },
    FONT: Object.assign({}, FONT, { gear: 'ly_gear_s', rpmNum: 'ly_speed' }),
    SPEED: { cx: 337, y: 250, h: 92, w: 220, under: 345 },
    GEAR: { cx: 337, cy: 404, w: 90 },
    CRUISE: { style: 'row', x: 204, y: 438, w: 270, h: 104 },
    RPM: { x: W - 447, y: 250, w: 220, h: 122, number: true, under: 95, unit: 'x1000 rpm' },
    CAPTIONS: [{ at: 'left', text: 'SPEED', x: 337, y: 568 }, { at: 'right', text: 'RPM', x: W - 337, y: 568 }],
    GAUGES: {
        style: 'bar', l: W - 490, r: W - 184, barH: 6, textH: 40,
        rows: [{ textY: 390, barY: 432 }, { textY: 466, barY: 508 }],
        rows3: [{ textY: 380, barY: 419 }, { textY: 432, barY: 471 }, { textY: 484, barY: 523 }],
    },
});
MSPORT.COL = Object.assign({}, MSPORT.COL, { gear: [40, 170, 255, 255], number: [170, 182, 198, 255] });

const ALL = { dc: DC, cockpit: COCKPIT, dials: DIALS, g80: G80, msport: MSPORT };
/** The layout of that name; DC's own for one this version doesn't know. */
function layout(id) { return Object.prototype.hasOwnProperty.call(ALL, id) ? ALL[id] : DC; }

module.exports = { layout, ALL, SPEED_SCALE, REV_SCALE, outline };
