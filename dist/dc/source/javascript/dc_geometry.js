'use strict';
/**
 * DC's geometry on the 1920x720 instrument cluster: the one place every coordinate lives. The shaders
 * (dc_shaders.js) are generated from these numbers and the text layers (dc_cluster.js) lay out against them, so a shape
 * and its readout cannot drift apart.
 *
 *   ┌──────── 0  1  2  3  4  5  6  7  8 ────────┐            the rev bar: straight, slanted, red zone from the redline
 *   │                                  ╱╱ ┌──────────────┐
 *   │   Waze map (or now playing)     ╱╱  │  63  mph     │   speed
 *   │                                ╱╱ ┌────┐ BOOST ▮▮▮ │   big gear, two gauges (the BC button cycles them)
 *   │            [ SPORT ]          ╱╱  │ 4  │ OIL   ▮▮▮ │
 *   └───────────────────────────────────────────────────┘
 *    ⛽ 261 mi | E ▮▮▮▮▯▯ F   (car, tyres) 🔋64% 18 mi [BMW strip]   🌡 198 °F | +45 °F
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

/** The speed block's frame (the whole right-hand panel). */
const FRAME = [[1500, 150], [1856, 150], [1890, 190], [1890, 530], [1842, 594], [lean(1500, 150, 594), 594]];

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
    { textY: 514, textH: 36, barY0: 554, barY1: 568, l: 1512, r: 1846 },
];
GAUGES.segs = 8;
GAUGES.gap = 6;
/** The gauge bars' live layer. */
GAUGES.layer = { x: 1496, y: 470, w: 360, h: 104 };

/** The speed's text box and its unit's, centred on cx. */
const SPEED = { cx: 1686, y: 218, h: 112, unitY: 334, unitH: 36 };

/** The drive mode badge under the map: a long hexagon, blue on the left fading to red on the right. */
const MODE = { y0: 572, y1: 628, l: 748, r: 1128, tip: 16 };
MODE.poly = [[MODE.l, MODE.y0], [MODE.r, MODE.y0], [MODE.r + MODE.tip, (MODE.y0 + MODE.y1) / 2], [MODE.r - MODE.tip, MODE.y1],
    [MODE.l - (MODE.y1 - MODE.y0) * 0.5, MODE.y1]];
MODE.flag = { x: 806, y: 586, w: 44, h: 28 };          // the chequered flag
MODE.text = { x: 872, y: 584, w: 240, h: 34 };

/** Where Waze's map goes: the left area up to the stripe. The window's shape is cut in the backdrop; this is its box. */
const MAP = { x: 12, y: 150, w: STRIPE.x - 12, h: 456, fade: 36 };
/** Where in the box the map's centre (the car's arrow) sits: low-ish and left of centre, clear of the mode badge. */
MAP.aim = [0.40, 0.58];

/** The speed limit sign (dc_sign.js): top left of the map, clear of the hood (y 111 at x 150). A portrait box: the US
 *  SPEED LIMIT sign fills it, the round km/h sign takes its width. */
const LIMIT = { x: 150, y: 168, w: 90, h: 112 };

/** Now playing, shown where the map would be while the map is off. */
const MEDIA = { x: 80, y: 318, w: 1000, titleY: 0, artistY: 62, barY: 118, barH: 6 };

/** The lines under the map and the block. */
const LINES = { y: 610, mapR: 706, blockL: 1150, blockR: 1866, low: 648 };

/** The bottom row: text centreline and boxes. The strip hole is BMW's own gear block, left uncovered. */
const BOTTOM = { y: 660, h: 50, strip: [1214, 650, 1525, 720], belt: [587, 663, 626, 700] };
BOTTOM.fuelIcon = { x: 66, y: 666, w: 36, h: 38 };
BOTTOM.range = { x: 104, w: 104 };                          // the range's number, right-aligned, then its unit
BOTTOM.sep1 = 280;
BOTTOM.fuelE = 296;
BOTTOM.fuel = { l: 326, r: 528, y0: 678, y1: 692, segs: 8 };
BOTTOM.fuelF = 540;
BOTTOM.car = { cx: 922, cy: 685, len: 120, wid: 46 };       // the car seen from above, nose to the right
/** A plug-in hybrid's battery (330e): the charge and the electric range, between the car and BMW's strip. */
BOTTOM.batt = { x: 996, iconW: 30, iconY: 674, iconH: 22, text: 1031, w: 180 };   // ends at 1211, before BMW's strip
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
    right: { x: 1196, y: 210, w: 690, h: 362 },     // speed, unit, gear, gauge labels and values
    left: { x: 64, y: 160, w: 1076, h: 462 },       // the speed limit sign, now playing, the drive mode badge's flag and name
    bottom: { x: 40, y: 656, w: 1860, h: 56 },      // the bottom row
};

module.exports = { W, H, REV, SLANT, lean, STRIPE, FRAME, GEAR, GAUGES, SPEED, MODE, MAP, LIMIT, MEDIA, LINES, BOTTOM, TEXT };
