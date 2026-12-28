'use strict';
/**
 * DC's GPU layers (GLSL ES 1.00, cluster-render effect layers), written from dc_geometry.js so every shape sits
 * where the text layers expect it. Four shaders, one layer each:
 *
 *   plate    the whole 1920x720 backdrop, opaque black: the rev bar's unlit track (navy, the red zone dim red, a divider
 *            each thousand), the diagonal red / blue stripe, the speed block's frame with its light beams, the gear box,
 *            the gauge panel, the drive mode badge, the lines, the now playing card's plate over the map (while u_map.y is
 *            1), and see-through cuts: the Waze map's window (while u_map.x is 1, soft at its edges), BMW's own map
 *            where that window meets the KOMBI's map slot u_oem (while u_map.z is 1: Waze not connected), and BMW's gear
 *            block in the bottom strip (always). The frame steps round the KOMBI's warning-light box, the parking brake's (dc_geometry.js TELLTALE).
 *            Changes only with the redline, the map or the card, so it costs the GPU next to nothing once drawn.
 *   rev      the lit part of the rev bar: cyan from 0 to the revs, red in the red zone, all red at the shift flash, a white
 *            edge with a glow at the revs. Moved every frame the revs change.
 *   gauges   the gauge rows' 8-segment bars (two rows, or three in the power view): lit blue up to the reading (red past
 *            its warning), outlined empty after.
 *   bottom   the fuel bar (8 segments, red at the last one) and the car seen from above, its tyres grey (no reading),
 *            green (fine) or red (under the warning pressure).
 *
 * Coordinates: v_uv has (0, 0) at the layer's top-left (cluster-render and the bench agree); each shader turns it into
 * panel px with its layer's own box (u_org, u_size) so every constant below is in panel px. Colours are straight RGBA.
 * Polygons are convex: distance = the largest of the edges' signed distances (negative inside), exact enough for the
 * 2..3 px lines drawn on them.
 */
const G = require('./dc_geometry');

const f = (v) => { const s = (Math.round(v * 1000) / 1000).toString(); return s.indexOf('.') < 0 && s.indexOf('e') < 0 ? s + '.0' : s; };
const v2 = (p) => 'vec2(' + f(p[0]) + ', ' + f(p[1]) + ')';

/** A GLSL function `float name(vec2 p)`: signed distance to the convex polygon `pts` (clockwise on screen, y down). */
function polyFn(name, pts) {
    const terms = pts.map((a, i) => {
        const b = pts[(i + 1) % pts.length];
        const dx = b[0] - a[0], dy = b[1] - a[1], n = Math.sqrt(dx * dx + dy * dy);
        return 'dot(p - ' + v2(a) + ', ' + v2([dy / n, -dx / n]) + ')';
    });
    return 'float ' + name + '(vec2 p) {\n    float d = ' + terms[0] + ';\n' +
        terms.slice(1).map((t) => '    d = max(d, ' + t + ');\n').join('') + '    return d;\n}\n';
}

const COMMON = `precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_org;      // this layer's x, y on the panel, 0, 0

// paint k at coverage v over (c, a): straight colour, straight alpha
void over(inout vec3 c, inout float a, vec3 k, float v) {
    v = clamp(v, 0.0, 1.0);
    float n = v + a * (1.0 - v);
    c = n > 0.0 ? (k * v + c * a * (1.0 - v)) / n : c;
    a = n;
}
// a line w px wide along the edge of a shape at distance d, anti-aliased
float edge(float d, float w) { return clamp(w * 0.5 + 0.5 - abs(d), 0.0, 1.0); }
// inside a shape (d < 0), anti-aliased
float fill(float d) { return clamp(0.5 - d, 0.0, 1.0); }
// a soft glow outside a shape, falling off over w px
float glow(float d, float w) { return d > 0.0 ? exp(-d * d / (w * w)) : 0.0; }
// signed distance to a box centred on c with half sizes h and corner radius r
float rbox(vec2 p, vec2 c, vec2 h, float r) { vec2 q = abs(p - c) - h + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
`;

const CYAN = 'vec3(0.10, 0.72, 1.0)';
const RED = 'vec3(1.0, 0.16, 0.22)';

/* ---------------------------------------------------------------- plate */

function plate() {
    const R = G.REV, S = G.STRIPE, M = G.MODE, L = G.LINES, B = G.BOTTOM, MP = G.MAP, NP = G.NP_CARD;
    const mapPoly = [[MP.x, MP.y], [S.xAt(MP.y), MP.y], [S.xAt(S.y1), S.y1], [MP.x, S.y1]];
    return `// DC's backdrop (dc_shaders.js plate): see the file's header.
${COMMON}
uniform vec4 u_map;      // 1 while Waze's map shows in its window, 1 while the now playing card shows over it,
                         // 1 while BMW's own map shows through it (Waze not connected), px the drive mode badge sits lower
uniform vec4 u_oem;      // BMW's map area on the panel (the KOMBI's map slot): x0, y0, x1, y1
uniform vec4 u_cfg;      // the red zone's start (thousands), 1 for the three-row gauges, 0, 0

${polyFn('dRev', R.poly)}
${polyFn('dFrameA', G.FRAME_A)}
${polyFn('dFrameB', G.FRAME_B)}
${polyFn('dGear', G.GEAR.poly)}
${polyFn('dGauges', G.GAUGES.poly)}
${polyFn('dMode', M.poly)}
${polyFn('dMap', mapPoly)}
void main() {
    vec2 p = v_uv * u_size + u_org.xy;
    vec3 c = vec3(0.0);
    float a = 1.0;

    // BMW's gear and drive programme block in the bottom strip: always left uncovered
    if (p.x > ${f(B.strip[0])} && p.x < ${f(B.strip[2])} && p.y > ${f(B.strip[1])}) { gl_FragColor = vec4(0.0); return; }

    // the map's window: see-through while the map shows, soft along its top and left edges
    float dm = dMap(p);
    if (u_map.x > 0.5 && dm < 0.0) a = 1.0 - clamp(-dm / ${f(MP.fade)}, 0.0, 1.0);
    // BMW's own map in its place while Waze isn't connected: see-through where the window and the KOMBI's map slot
    // overlap (the rest of the window stays covered, the stock dials beside the slot with it)
    if (u_map.z > 0.5 && dm < 0.0) {
        float dr = max(max(u_oem.x - p.x, p.x - u_oem.z), max(u_oem.y - p.y, p.y - u_oem.w));
        float d2 = max(dm, dr);
        if (d2 < 0.0) a = 1.0 - clamp(-d2 / ${f(MP.fade)}, 0.0, 1.0);
    }

    // the rev bar's unlit track
    if (p.y < ${f(R.bot + 24)}) {
        float d = dRev(p);
        float r = (p.x - (${f(R.bot)} - p.y) * ${f(R.slant)} - ${f(R.x0)}) / ${f(R.sw)};
        float v = clamp((p.y - ${f(R.top)}) / ${f(R.bot - R.top)}, 0.0, 1.0);
        bool redz = r >= u_cfg.x;
        vec3 track = redz ? mix(vec3(0.30, 0.03, 0.06), vec3(0.16, 0.01, 0.03), v) : mix(vec3(0.03, 0.10, 0.22), vec3(0.01, 0.04, 0.11), v);
        over(c, a, track, fill(d));
        float dd = abs(r - floor(r + 0.5)) * ${f(R.sw)} * ${f(1 / Math.sqrt(1 + R.slant * R.slant))};
        float on = step(0.5, floor(r + 0.5)) * step(floor(r + 0.5), 7.5);
        over(c, a, vec3(0.30, 0.55, 0.80), fill(d + 2.0) * on * clamp(1.4 - dd, 0.0, 1.0) * 0.55);
        vec3 rim = redz ? ${RED} : ${CYAN};
        over(c, a, rim, glow(d, 6.0) * 0.35);
        over(c, a, rim, edge(d, 2.0));
    }

    // the stripe between the map and the block: a red line, then a blue one, each with a soft glow
    if (p.y > ${f(S.y)} && p.y < ${f(S.y1 + 2)}) {
        float h = p.x - (${f(S.x)} - (p.y - ${f(S.y)}) * ${f(G.SLANT)});
        float fadeTop = smoothstep(${f(S.y)}, ${f(S.y + 60)}, p.y);
        float red = clamp(1.0 - abs(h - 6.0) / 6.0, 0.0, 1.0);
        over(c, a, mix(vec3(0.55, 0.02, 0.08), vec3(1.0, 0.22, 0.30), red), clamp(7.0 - abs(h - 6.0), 0.0, 1.0) * fadeTop);
        over(c, a, vec3(1.0, 0.10, 0.18), exp(-(h - 6.0) * (h - 6.0) / 120.0) * 0.45 * fadeTop);
        float blue = clamp(1.0 - abs(h - 24.0) / 6.0, 0.0, 1.0);
        over(c, a, mix(vec3(0.02, 0.20, 0.55), vec3(0.20, 0.70, 1.0), blue), clamp(6.5 - abs(h - 24.0), 0.0, 1.0) * fadeTop);
    }

    // the speed block's frame: deep navy, light beams leaning with it, a cyan rim with a glow
    if (p.x > ${f(G.FRAME.x0 - 20)} && p.y > ${f(G.FRAME.y0 - 20)} && p.y < ${f(G.FRAME.y1 + 20)}) {
        float d = min(dFrameA(p), dFrameB(p));
        float beam = p.x + (p.y - 150.0) * ${f(G.SLANT)};
        float b1 = smoothstep(60.0, 0.0, abs(beam - 1730.0)) * 0.55 + smoothstep(26.0, 0.0, abs(beam - 1812.0)) * 0.35;
        float sky = smoothstep(560.0, 150.0, p.y);
        vec3 body = mix(vec3(0.004, 0.02, 0.06), vec3(0.02, 0.12, 0.30), sky * 0.8);
        body += vec3(0.03, 0.22, 0.48) * b1 * sky;
        over(c, a, body, fill(d));
        over(c, a, ${CYAN}, glow(d, 9.0) * 0.45);
        over(c, a, vec3(0.45, 0.88, 1.0), edge(d, 2.4));

        // the gear box: darker, lit from its bottom-left
        float dg = dGear(p);
        vec3 gb = mix(vec3(0.0, 0.015, 0.05), vec3(0.02, 0.16, 0.38), smoothstep(${f(G.GEAR.y0)}, ${f(G.GEAR.y1)}, p.y) * 0.7);
        over(c, a, gb, fill(dg));
        over(c, a, ${CYAN}, edge(dg, 2.0) * 0.9);
        over(c, a, vec3(0.5, 0.95, 1.0), edge(abs(p.y - ${f(G.GEAR.y0)}), 2.0) * fill(dg - 1.0) * 0.6);

        // the gauge panel and the line between its rows
        float dk = dGauges(p);
        over(c, a, vec3(0.0, 0.02, 0.065), fill(dk) * 0.92);
        over(c, a, ${CYAN}, edge(dk, 2.0) * 0.85);
        // the lines between its rows: one for two rows, two for the three-row view (u_cfg.y 1)
        float sp = u_cfg.y > 0.5 ? max(edge(p.y - ${f(G.GAUGES.split3[0])}, 1.4), edge(p.y - ${f(G.GAUGES.split3[1])}, 1.4)) : edge(p.y - ${f(G.GAUGES.split)}, 1.4);
        over(c, a, vec3(0.20, 0.55, 0.85), sp * fill(dk + 10.0) * 0.6);
    }

    // the drive mode badge: dark inside, its rim blue on the left fading to red on the right
    // (u_map.w px lower while nothing plays: in the now playing card's place)
    float my = p.y - u_map.w;
    if (my > ${f(M.y0 - 20)} && my < ${f(M.y1 + 20)} && p.x > ${f(M.l - 60)} && p.x < ${f(M.r + 40)}) {
        float d = dMode(vec2(p.x, my));
        float t = smoothstep(${f(M.l + (M.r - M.l) * 0.45)}, ${f(M.r)}, p.x);
        vec3 rim = mix(${CYAN}, ${RED}, t);
        over(c, a, mix(vec3(0.0, 0.03, 0.08), vec3(0.08, 0.0, 0.03), t), fill(d));
        over(c, a, rim, glow(d, 8.0) * 0.5);
        over(c, a, mix(vec3(0.5, 0.9, 1.0), vec3(1.0, 0.45, 0.5), t), edge(d, 2.6));
    }

    // the now playing card over the map's bottom left: a dark plate with a soft cyan rim
    if (u_map.y > 0.5 && p.x < ${f(NP.x + NP.w + 20)} && p.y > ${f(NP.y - 20)} && p.y < ${f(NP.y + NP.h + 20)}) {
        float dc = rbox(p, ${v2([NP.x + NP.w / 2, NP.y + NP.h / 2])}, ${v2([NP.w / 2, NP.h / 2])}, ${f(NP.r)});
        over(c, a, vec3(0.0, 0.025, 0.07), fill(dc) * 0.94);
        over(c, a, ${CYAN}, glow(dc, 6.0) * 0.25);
        over(c, a, vec3(0.30, 0.70, 1.0), edge(dc, 1.6) * 0.8);
    }

    // the lines under the map (blue, fading in from the left) and under the block (red, fading to violet)
    float ly = abs(p.y - ${f(L.y)});
    float ml = clamp(1.6 - ly, 0.0, 1.0) * smoothstep(0.0, 160.0, p.x) * smoothstep(${f(L.mapR)}, ${f(L.mapR - 30)}, p.x);
    over(c, a, ${CYAN}, ml);
    over(c, a, ${CYAN}, exp(-ly * ly / 18.0) * 0.4 * smoothstep(0.0, 160.0, p.x) * smoothstep(${f(L.mapR)}, ${f(L.mapR - 30)}, p.x));
    float bt = clamp((p.x - ${f(L.blockL)}) / ${f(L.blockR - L.blockL)}, 0.0, 1.0);
    float bl = step(${f(L.blockL)}, p.x) * smoothstep(${f(L.blockR + 10)}, ${f(L.blockR - 30)}, p.x);
    over(c, a, mix(${RED}, vec3(0.65, 0.25, 1.0), bt * bt), clamp(1.6 - ly, 0.0, 1.0) * bl);
    over(c, a, ${RED}, exp(-ly * ly / 18.0) * 0.35 * bl);
    // the faint line over the bottom row
    float lo = abs(p.y - ${f(L.low)});
    over(c, a, vec3(0.08, 0.40, 0.75), clamp(1.2 - lo, 0.0, 1.0) * 0.6 * smoothstep(0.0, 300.0, p.x) * smoothstep(1920.0, 1620.0, p.x));

    gl_FragColor = vec4(c, a);
}
`;
}

/* ---------------------------------------------------------------- rev */

function rev() {
    const R = G.REV, cs = 1 / Math.sqrt(1 + R.slant * R.slant);
    return `// DC's lit rev bar (dc_shaders.js rev): see the file's header.
${COMMON}
uniform vec4 u_rev;      // the revs (thousands), the red zone's start (thousands), 0, the shift flash (0 / 1)

${polyFn('dRev', R.poly)}
void main() {
    vec2 p = v_uv * u_size + u_org.xy;
    float revs = clamp(u_rev.x, 0.0, ${f(R.max + R.over)});
    if (revs < 0.02) { gl_FragColor = vec4(0.0); return; }
    float d = dRev(p) + 3.0;                                       // kept 3 px inside the track's rim
    float r = (p.x - (${f(R.bot)} - p.y) * ${f(R.slant)} - ${f(R.x0)}) / ${f(R.sw)};
    float v = clamp((p.y - ${f(R.top)}) / ${f(R.bot - R.top)}, 0.0, 1.0);
    float tip = (revs - r) * ${f(R.sw * cs)};                     // px across the slant to the revs (> 0: lit)
    float lit = clamp(tip + 0.5, 0.0, 1.0) * fill(d);
    bool flash = u_rev.w > 0.5;
    bool redz = r >= u_rev.y;
    vec3 k = mix(vec3(0.72, 0.97, 1.0), vec3(0.05, 0.80, 1.0), smoothstep(0.0, 0.28, v));
    k = mix(k, vec3(0.0, 0.46, 0.92), smoothstep(0.38, 1.0, v));
    vec3 rk = mix(vec3(1.0, 0.64, 0.62), vec3(1.0, 0.16, 0.22), smoothstep(0.0, 0.3, v));
    rk = mix(rk, vec3(0.74, 0.04, 0.10), smoothstep(0.5, 1.0, v));
    vec3 c = vec3(0.0);
    float a = 0.0;
    over(c, a, flash || redz ? rk : k, lit);
    // the dividers over the lit part
    float dd = abs(r - floor(r + 0.5)) * ${f(R.sw * cs)};
    float on = step(0.5, floor(r + 0.5)) * step(floor(r + 0.5), 7.5);
    over(c, a, vec3(0.01, 0.03, 0.07), lit * on * clamp(1.6 - dd, 0.0, 1.0));
    // the edge at the revs: white, a soft glow ahead of it
    float e = fill(d);
    over(c, a, vec3(1.0, 0.98, 0.95), e * clamp(tip + 2.5, 0.0, 1.0) * clamp(0.5 - tip, 0.0, 1.0));
    over(c, a, flash || revs >= u_rev.y ? vec3(1.0, 0.5, 0.45) : vec3(0.6, 0.95, 1.0), e * 0.5 * exp(-tip * tip / 30.0) * step(-12.0, -tip));
    gl_FragColor = vec4(c, a);
}
`;
}

/* ---------------------------------------------------------------- gauges */

function gauges() {
    const K = G.GAUGES;
    // one call of bar() per row: its geometry as constants, its reading and warning from the uniforms
    const call = (r, i) => `        bar(p, ${f(r.barY0)}, ${f(r.barY1)}, ${f(r.l)}, ${f(r.r)}, u_val.${'xyz'[i]}, u_warn.${'xyz'[i]}, c, a);\n`;
    return `// DC's gauge bars (dc_shaders.js gauges): see the file's header.
${COMMON}
uniform vec4 u_val;      // the readings 0..1 (below 0: none), rows 1..3, 0
uniform vec4 u_warn;     // 1 while that reading is past its warning, rows 1..3; w: 1 for the three-row view

// one 8-segment bar, its segments leaning with the block; l and r along its bottom line
void bar(vec2 p, float y0, float y1, float l, float r, float val, float warn, inout vec3 c, inout float a) {
    float sw = (r - l) / ${f(K.segs)};
    float xb = p.x + (p.y - y1) * ${f(G.SLANT)};
    float t = (xb - l) / (r - l);
    float seg = floor(t * ${f(K.segs)});
    float u = (t * ${f(K.segs)} - seg) * sw;
    float inX = clamp(u - ${f(K.gap / 2)}, 0.0, 1.0) * clamp(sw - ${f(K.gap / 2)} - u, 0.0, 1.0);
    float inY = clamp(p.y - y0 + 0.5, 0.0, 1.0) * clamp(y1 - p.y + 0.5, 0.0, 1.0);
    float inside = inX * inY * step(0.0, t) * step(t, 1.0);
    float rim = max(clamp(1.3 - abs(u - ${f(K.gap / 2)}), 0.0, 1.0), clamp(1.3 - abs(u - sw + ${f(K.gap / 2)}), 0.0, 1.0));
    rim = max(rim, max(clamp(1.3 - abs(p.y - y0), 0.0, 1.0), clamp(1.3 - abs(p.y - y1), 0.0, 1.0)));
    float onSeg = step(${f(K.gap / 2 - 1)}, u) * step(u, sw - ${f(K.gap / 2 - 1)}) * step(y0 - 1.0, p.y) * step(p.y, y1 + 1.0) * step(0.0, t) * step(t, 1.0);
    float n = val < 0.0 ? 0.0 : floor(clamp(val, 0.0, 1.0) * ${f(K.segs)} + 0.5);
    float lit = step(seg + 0.5, n);
    float vv = clamp((p.y - y0) / (y1 - y0), 0.0, 1.0);
    vec3 k = warn > 0.5 ? mix(vec3(1.0, 0.45, 0.45), vec3(0.85, 0.06, 0.12), vv) : mix(vec3(0.35, 0.72, 1.0), vec3(0.05, 0.36, 0.95), vv);
    over(c, a, k, inside * lit);
    over(c, a, vec3(0.62, 0.74, 0.88), rim * onSeg * (1.0 - lit) * 0.85);
}

void main() {
    vec2 p = v_uv * u_size + u_org.xy;
    vec3 c = vec3(0.0);
    float a = 0.0;
    if (u_warn.w > 0.5) {
${K.rows3.map(call).join('')}    } else {
${K.rows.map(call).join('')}    }
    gl_FragColor = vec4(c, a);
}
`;
}

/* ---------------------------------------------------------------- bottom */

function bottom() {
    const F = G.BOTTOM.fuel, C = G.BOTTOM.car, segW = (F.r - F.l) / F.segs;
    const hl = C.len / 2, hw = C.wid / 2;
    return `// DC's fuel bar and tyre car (dc_shaders.js bottom): see the file's header.
${COMMON}
uniform vec4 u_fuel;     // the fuel 0..1 (below 0: none), 0, 0, 0
uniform vec4 u_ty;       // FL, FR, RL, RR: 0 no reading, 1 fine, 2 low

float box(vec2 p, vec2 c, vec2 h, float r) { vec2 q = abs(p - c) - h + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
vec3 tyreColour(float s) { return s > 1.5 ? vec3(1.0, 0.25, 0.25) : s > 0.5 ? vec3(0.25, 0.92, 0.45) : vec3(0.36, 0.40, 0.46); }

void main() {
    vec2 p = v_uv * u_size + u_org.xy;
    vec3 c = vec3(0.0);
    float a = 0.0;

    // the fuel bar: 8 upright segments, lit blue from E (the last one red), outlined empty after
    if (p.x < ${f(F.r + 6)}) {
        float t = (p.x - ${f(F.l)}) / ${f(F.r - F.l)};
        float seg = floor(t * ${f(F.segs)});
        float u = (t * ${f(F.segs)} - seg) * ${f(segW)};
        float inside = clamp(u - 2.0, 0.0, 1.0) * clamp(${f(segW - 2)} - u, 0.0, 1.0)
            * clamp(p.y - ${f(F.y0)} + 0.5, 0.0, 1.0) * clamp(${f(F.y1)} - p.y + 0.5, 0.0, 1.0) * step(0.0, t) * step(t, 1.0);
        float onSeg = step(1.0, u) * step(u, ${f(segW - 1)}) * step(${f(F.y0 - 1)}, p.y) * step(p.y, ${f(F.y1 + 1)}) * step(0.0, t) * step(t, 1.0);
        float rim = max(max(clamp(1.3 - abs(u - 2.0), 0.0, 1.0), clamp(1.3 - abs(u - ${f(segW - 2)}), 0.0, 1.0)),
            max(clamp(1.3 - abs(p.y - ${f(F.y0)}), 0.0, 1.0), clamp(1.3 - abs(p.y - ${f(F.y1)}), 0.0, 1.0)));
        float n = u_fuel.x < 0.0 ? 0.0 : max(u_fuel.x > 0.01 ? 1.0 : 0.0, floor(clamp(u_fuel.x, 0.0, 1.0) * ${f(F.segs)} + 0.5));
        float lit = step(seg + 0.5, n);
        float vv = clamp((p.y - ${f(F.y0)}) / ${f(F.y1 - F.y0)}, 0.0, 1.0);
        vec3 k = n <= 1.0 ? mix(vec3(1.0, 0.5, 0.45), vec3(0.9, 0.1, 0.15), vv) : mix(vec3(0.35, 0.72, 1.0), vec3(0.05, 0.36, 0.95), vv);
        over(c, a, k, inside * lit);
        over(c, a, vec3(0.62, 0.74, 0.88), rim * onSeg * (1.0 - lit) * 0.85);
        gl_FragColor = vec4(c, a);
        return;
    }

    // the car from above, nose to the right: the tyres' glow first, the body, then the tyres over its edge
    vec2 cc = ${v2([C.cx, C.cy])};
    vec2 tyreH = vec2(${f(C.len * 0.11)}, 5.0);
    float fx = ${f(hl * 0.62)}, ty = ${f(hw - 2)};
    float dFL = box(p, cc + vec2(fx, -ty), tyreH, 3.0), dFR = box(p, cc + vec2(fx, ty), tyreH, 3.0);
    float dRL = box(p, cc + vec2(-fx, -ty), tyreH, 3.0), dRR = box(p, cc + vec2(-fx, ty), tyreH, 3.0);
    over(c, a, tyreColour(u_ty.x), glow(dFL, 6.0) * step(0.5, u_ty.x) * 0.55);
    over(c, a, tyreColour(u_ty.y), glow(dFR, 6.0) * step(0.5, u_ty.y) * 0.55);
    over(c, a, tyreColour(u_ty.z), glow(dRL, 6.0) * step(0.5, u_ty.z) * 0.55);
    over(c, a, tyreColour(u_ty.w), glow(dRR, 6.0) * step(0.5, u_ty.w) * 0.55);
    // the body: a long rounded box, tapered at the nose, a lighter roof, dark glass front and back
    vec2 q = p - cc;
    float taper = smoothstep(${f(hl * 0.4)}, ${f(hl)}, q.x) * 5.0;
    float dBody = box(vec2(q.x, q.y * ${f(hw)} / (${f(hw)} - taper)), vec2(0.0), vec2(${f(hl)}, ${f(hw)}), 14.0);
    vec3 paint = mix(vec3(0.20, 0.23, 0.28), vec3(0.08, 0.09, 0.12), smoothstep(0.0, ${f(hw)}, abs(q.y)));
    over(c, a, paint, fill(dBody));
    over(c, a, vec3(0.55, 0.62, 0.72), edge(dBody, 1.4) * 0.8);
    float dRoof = box(q, vec2(-4.0, 0.0), vec2(${f(hl * 0.42)}, ${f(hw * 0.62)}), 8.0);
    over(c, a, vec3(0.05, 0.06, 0.08), fill(dRoof));
    float dWind = box(q, vec2(${f(hl * 0.42)}, 0.0), vec2(5.0, ${f(hw * 0.58)}), 4.0);
    float dRear = box(q, vec2(${f(-hl * 0.52)}, 0.0), vec2(4.0, ${f(hw * 0.55)}), 3.0);
    over(c, a, vec3(0.12, 0.20, 0.30), fill(dWind));
    over(c, a, vec3(0.12, 0.20, 0.30), fill(dRear));
    // the seats, a hint
    float dSeat = min(min(box(q, vec2(6.0, -8.0), vec2(9.0, 6.0), 3.0), box(q, vec2(6.0, 8.0), vec2(9.0, 6.0), 3.0)),
        box(q, vec2(-20.0, 0.0), vec2(8.0, 15.0), 3.0));
    over(c, a, vec3(0.22, 0.25, 0.30), fill(dSeat) * 0.9);
    // the tyres over the body's edge, so their colour reads at a glance
    over(c, a, tyreColour(u_ty.x), fill(dFL));
    over(c, a, tyreColour(u_ty.y), fill(dFR));
    over(c, a, tyreColour(u_ty.z), fill(dRL));
    over(c, a, tyreColour(u_ty.w), fill(dRR));
    gl_FragColor = vec4(c, a);
}
`;
}

module.exports = { plate: plate(), rev: rev(), gauges: gauges(), bottom: bottom(), COMMON, f, v2 };      // the last three: dc_layout_shaders.js
