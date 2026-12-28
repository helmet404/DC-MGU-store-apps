'use strict';
/**
 * DC's geometry on the 1920x720 instrument cluster: the one place every coordinate lives. The shaders
 * (dc_shaders.js) are generated from these numbers and the text layers (dc_cluster.js) lay out against them, so a shape
 * and its readout cannot drift apart.
 *
 *   ┌──────── 0  1  2  3  4  5  6  7  8 ────────┐            the rev bar: straight, slanted, red zone from the redline
 *   │                                  ╱╱ ┌─────────┐ [(P)]  (the KOMBI's warning-light box, parking brake, in the step)
 *   │   Waze map (or now playing)     ╱╱  │ SET 70  └────┐   cruise control or the speed limiter
 *   │                                ╱╱   │   63 mph     │   speed
 *   │  [ SPORT ]                    ╱╱ ┌────┐ BOOST ▮▮▮ │   big gear, two or three gauges (the BC button cycles them)
 *   │  [art] title / artist        ╱╱  │ 4  │ OIL   ▮▮▮ │   the drive mode above now playing
 *   └───────────────────────────────────────────────────┘
 *    ⛽ 261 mi 62% | E ▮▮▮▯ F   (car, tyres) 🔋64% 18 mi [BMW strip]   🌡 198 °F | +45 °F
 *
 * Panel facts this respects (shared/visible.js, from car photos): the hood hides the top corners (y 273 at the left edge,
 * 240 at the right, nothing at the centre); BMW's gear and drive programme block x 1214..1525 of the bottom strip must stay
 * uncovered (covering it gives M3 / M4 owners black boxes); BMW's seat-belt light sits over x 587..626, y 663..700.
 *
 * Shapes are convex polygons, clockwise on screen (y down), as [x, y] corners. Slants are x per px up.
 */

const W = 1920, H = 720;

/* The rev bar: thousands along its bottom line from x0 (0 rpm), sw px per thousand, top line `slant` px right of the
 * bottom one per px up; it runs `over` thousands past 0 and 8, and 0..8 is the whole scale. */
const REV = { x0: 282, sw: 158, top: 92, bot: 124, slant: 0.94, over: 0.32, max: 8 };
REV.xAt = (k, y) => REV.x0 + k * REV.sw + (REV.bot - y) * REV.slant;
REV.poly = [
    [REV.xAt(-REV.over, REV.top), REV.top], [REV.xAt(REV.max + REV.over, REV.top), REV.top],
    [REV.xAt(REV.max + REV.over, REV.bot), REV.bot], [REV.xAt(-REV.over, REV.bot), REV.bot],
];
/** The rev bar's live layer: its bounding box plus room for the glow. */
REV.layer = { x: 212, y: 84, w: 1424, h: 48 };

/* The right-hand block's left edges lean with the stripe: x falls by `slant` per px down. */
const SLANT = 0.66;
/** x on a line through (x, y0) leaning with the block, at height y. */
const lean = (x, y0, y) => x - (y - y0) * SLANT;

/** The red-and-blue diagonal between the map and the block: its red line's x at height y. */
const STRIPE = { x: 1452, y: 130, y1: 606, red: 16, gap: 10, blue: 34 };
STRIPE.xAt = (y) => lean(STRIPE.x, STRIPE.y, y);

/**
 * The KOMBI's reserved warning-light box at the top right: the parking brake's red (P) and the like. While a panel covers
 * the cluster, the KOMBI draws this box of its own OVER every app's layers, dark when no light is on (it looked like dead
 * pixels; eroobeeroo/idrive7-cluster-info layout_common.js EDRIVE_HOLE, measured on cars; the parking brake in it seen on
 * a 330e, Dec 28 2026). Nothing of ours goes under it: the frame steps round it, so it sits in the black.
 */
const TELLTALE = { x: 1770, y: 170, w: 150, h: 95 };

/**
 * The speed block's frame (the whole right-hand panel), with a step at its top right round the warning-light box. Two convex
 * parts drawn as one (the union): A, the upper left, from the top down; B, the full width from under the box down.
 */
const FRAME_STEP = { x: 1744, y: 288 };             // the step's inner corner: clear of TELLTALE, with room for the rim's glow
const FRAME_A = [[1500, 150], [FRAME_STEP.x - 28, 150], [FRAME_STEP.x, 178], [FRAME_STEP.x, 594], [lean(1500, 150, 594), 594]];
const FRAME_B = [[lean(1500, 150, FRAME_STEP.y), FRAME_STEP.y], [1856, FRAME_STEP.y], [1890, FRAME_STEP.y + 34], [1890, 530], [1842, 594],
    [lean(1500, 150, 594), 594]];
/** The frame's box, for the shader's early test. */
const FRAME = { x0: lean(1500, 150, 594), y0: 150, x1: 1890, y1: 594 };

/** Cruise control or the speed limiter, as the car's own cluster shows it: in the frame's upper part, left of the step. */
const CRUISE = { x: 1468, y: 168, w: FRAME_STEP.x - 1468 - 14, h: 104 };

/** The big gear's box, inside the frame. */
const GEAR = { y0: 428, y1: 578, l: 1356, r: 1500 };
GEAR.poly = [[GEAR.l, GEAR.y0], [GEAR.r, GEAR.y0], [lean(GEAR.r, GEAR.y0, GEAR.y1), GEAR.y1], [lean(GEAR.l, GEAR.y0, GEAR.y1), GEAR.y1]];

/** The gauge panel: two rows, each a label, a value and an 8-segment bar. */
const GAUGES = { y0: 428, y1: 582, l: 1548, r: 1866 };
GAUGES.poly = [[GAUGES.l, GAUGES.y0], [GAUGES.r, GAUGES.y0], [GAUGES.r, 540], [GAUGES.r - 34, GAUGES.y1], [lean(GAUGES.l, GAUGES.y0, GAUGES.y1), GAUGES.y1]];
GAUGES.split = 506;   // the line between the two rows
/** Each row: the label's and value's text box (top y, height), the bar's top and bottom and its left and right x along
 *  the bottom line; segments lean with the block. */
GAUGES.rows = [
    { textY: 436, textH: 36, barY0: 476, barY1: 490, l: 1560, r: 1846 },
    { textY: 514, textH: 36, barY0: 554, barY1: 568, l: 1512, r: 1826 },          // clear of the panel's cut corner
];
/** The three-row view (boost, torque, power): thinner bars, the lines between the rows at split3. */
GAUGES.rows3 = [
    { textY: 430, textH: 34, barY0: 465, barY1: 472, l: 1556, r: 1846 },
    { textY: 480, textH: 34, barY0: 515, barY1: 522, l: 1523, r: 1846 },
    { textY: 530, textH: 34, barY0: 565, barY1: 572, l: 1490, r: 1826 },
];
GAUGES.split3 = [477, 527];
GAUGES.segs = 8;
GAUGES.gap = 6;
/** The gauge bars' live layer. */
GAUGES.layer = { x: 1480, y: 460, w: 376, h: 116 };

/** The speed's number, its unit right of it on the same baseline, the pair centred on cx: under the warning-light box. */
const SPEED = { cx: 1648, y: 296, h: 116, gap: 10 };

/** The drive mode badge at the map's bottom left, above the now playing card (its slanted left foot lines up with the
 *  card's left edge): a long hexagon, blue on the left fading to red on the right. */
const MODE = { y0: 412, y1: 468, l: 100, r: 480, tip: 16 };
MODE.poly = [[MODE.l, MODE.y0], [MODE.r, MODE.y0], [MODE.r + MODE.tip, (MODE.y0 + MODE.y1) / 2], [MODE.r - MODE.tip, MODE.y1],
    [MODE.l - (MODE.y1 - MODE.y0) * 0.5, MODE.y1]];
MODE.flag = { x: MODE.l + 58, y: MODE.y0 + 14, w: 44, h: 28 };          // the chequered flag
MODE.text = { x: MODE.l + 124, y: MODE.y0 + 12, w: 240, h: 34 };

/** Where Waze's map goes: the left area up to the stripe. The window's shape is cut in the backdrop; this is its box. */
const MAP = { x: 12, y: 150, w: STRIPE.x - 12, h: 456, fade: 36 };
/** Where in the box the map's centre (the car's arrow) sits: low-ish and right of centre, clear of the mode badge and
 *  the now playing card at the bottom left. */
MAP.aim = [0.60, 0.58];

/** The speed limit sign (dc_sign.js): top left of the map, clear of the hood (y 111 at x 150). A portrait box: the US
 *  SPEED LIMIT sign fills it, the round km/h sign takes its width. */
const LIMIT = { x: 150, y: 168, w: 90, h: 112 };

/**
 * Now playing, with its album tile (dc_art.js). While the map is off: large, in the map's place (MEDIA). While the map
 * shows: a card at the map's bottom left, under the drive mode badge (NP_CARD; its plate is drawn by the backdrop).
 * While nothing plays the badge moves down into the card's place (MODE.low).
 */
const MEDIA = { x: 290, y: 172, w: 830, art: 220, tx: 254, titleY: 40, artistY: 100, barY: 196, barW: 400, barH: 6 };   // ends by y 400, above the badge
const NP_CARD = { x: 72, y: 484, w: 640, h: 108, art: 92, pad: 8, r: 12 };
/** How far down the drive mode badge sits while nothing plays: on the card's bottom line, in its place. */
MODE.low = NP_CARD.y + NP_CARD.h - MODE.y1;

/** The lines under the map and the block. */
const LINES = { y: 610, mapR: 1128, blockL: 1150, blockR: 1866, low: 648 };

/** The bottom row: text centreline and boxes. The strip hole is BMW's own gear block, left uncovered. */
const BOTTOM = { y: 660, h: 50, strip: [1214, 650, 1525, 720], belt: [587, 663, 626, 700] };
BOTTOM.fuelIcon = { x: 66, y: 666, w: 36, h: 38 };
BOTTOM.range = { x: 104, w: 104 };                          // the range's number, right-aligned, then its unit
BOTTOM.fuelPct = { x: 270, w: 114 };                       // the fuel's %, after the range's unit ('100%' fits)
BOTTOM.sep1 = 391;
BOTTOM.fuelE = 402;
BOTTOM.fuel = { l: 424, r: 548, y0: 678, y1: 692, segs: 8 }; // F ends by 580, clear of BMW's seat-belt light (587)
BOTTOM.fuelF = 557;
BOTTOM.car = { cx: 886, cy: 685, len: 120, wid: 46 };       // the car seen from above, nose to the right
/** A plug-in hybrid's battery (330e): the charge and the electric range, between the car and BMW's strip. */
BOTTOM.batt = { x: 960, iconW: 30, iconY: 674, iconH: 22, text: 995, w: 216 };   // '100%  50 km' fits; ends at 1211, before BMW's strip
BOTTOM.coolIcon = { x: 1560, y: 664, w: 40, h: 40 };
BOTTOM.cool = { x: 1612, w: 96 };
BOTTOM.sep2 = 1772;
BOTTOM.amb = { x: 1784, w: 76 };
/** The bottom row's live layer: the fuel bar and the car. */
BOTTOM.layer = { x: 310, y: 654, w: 690, h: 60 };

/** The text layers (image layers): kept to the boxes their text needs, since each costs w * h * 8 bytes of cluster-render's
 *  16 MiB of pixel memory (shared with every other app). */
const TEXT = {
    top: { x: 262, y: 50, w: 1360, h: 104 },        // the rev bar's numbers and "RPM x 1000"
    right: { x: 1196, y: 160, w: 690, h: 420 },     // cruise / limiter, speed, unit, gear, gauge labels and values
    left: { x: 64, y: 160, w: 1076, h: 462 },       // the speed limit sign, now playing and its album tile, the drive mode badge
    bottom: { x: 40, y: 656, w: 1860, h: 56 },      // the bottom row
};

/** What the drawing code (dc_cluster.js) needs to know of a layout beyond its boxes. The other layouts (dc_layouts.js) give
 *  the same fields. */
/** The effect layers: [name, box, z]; the text layers of TEXT come on top. */
const EFFECTS = [
    ['plate', { x: 0, y: 0, w: W, h: H }, 0], ['rev', REV.layer, 1], ['gauges', GAUGES.layer, 1], ['bottom', BOTTOM.layer, 1],
];
/** The text layer each readout is drawn on ('mid': the speed limit sign, now playing, the drive mode badge). */
const AT = { speed: 'right', cruise: 'right', gear: 'right', rows: 'right', rpm: 'top', mid: 'left' };
/** The gear's centre and its slot's width. */
GEAR.cx = lean((GEAR.l + GEAR.r) / 2, GEAR.y0, (GEAR.y0 + GEAR.y1) / 2);
GEAR.cy = (GEAR.y0 + GEAR.y1) / 2;
GEAR.w = 150;
/** The line under the rev bar's right end: its unit, eDRIVE, or that there is no reading. */
const RPM = { x: REV.xAt(REV.max + REV.over, REV.bot) - 150, y: 128, w: 150, h: 26, align: 'right', label: 'RPM x 1000' };
SPEED.w = 476;
CRUISE.style = 'row';
GAUGES.style = 'lean';
/** The scale's numbers: { key, text, at (its text layer), x (the number's centre), y (its cell's top; centre: true, its middle),
 *  w (its slot's width; the number's own without), colour }. */
const labels = () => {
    const out = [];
    for (let k = 0; k <= REV.max; k++) out.push({ key: 'n' + k, at: 'top', text: String(k), x: REV.xAt(k, REV.top) - 8, y: 56, w: 60 });
    return out;
};
const FONT = { speed: 'dc_speed', unit: 'dc_unit', gear: 'dc_gear', scale: 'dc_scale', big: 'dc_big', small: 'dc_small', val: 'dc_val', lab: 'dc_lab', mode: 'dc_mode', rpm: 'dc_lab' };
/** The colours that differ between layouts: the gauge labels, the gear, the song's artist, its progress bar and its track. */
const COL = { label: [60, 170, 255, 255], gear: [246, 248, 252, 255], artist: [110, 195, 255, 255], bar: [60, 180, 255, 255], track: [40, 70, 110, 255] };

module.exports = { id: 'dc', W, H, REV, SLANT, lean, STRIPE, TELLTALE, FRAME_STEP, FRAME_A, FRAME_B, FRAME, CRUISE, GEAR, GAUGES, SPEED, MODE, MAP,
    LIMIT, MEDIA, NP_CARD, LINES, BOTTOM, TEXT, EFFECTS, AT, RPM, FONT, COL, labels };
