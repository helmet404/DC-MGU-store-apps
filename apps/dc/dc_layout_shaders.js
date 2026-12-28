'use strict';
/**
 * The GPU layers of the four other cluster layouts (dc_layouts.js: Live Cockpit, Round dials, G80 inspired, M Sport), GLSL ES
 * 1.00 written from each layout's own geometry. Three shaders a layout; the bottom row's is DC's (dc_shaders.js bottom):
 *
 *   plate   the whole 1920x720 backdrop, opaque black: both instruments unlit (outline, marks, red zone), the drive mode badge,
 *           the now playing card's plate, the map window's frame, and the same see-through cuts as DC's own (Waze's map or
 *           BMW's own map in the window, BMW's gear block in the bottom strip). Changes only with the redline, the units, the
 *           map or the card.
 *   spd     the speed instrument's live part: the lit scale up to the speed, its tip or needle
 *   rev     the same for the revs, mirrored, red in the red zone and at the shift flash
 *
 * The right instrument is the left one mirrored, so the plate works both out in one go (q: the point in the left one's
 * coordinates). No loops, no textures. shaders(G) -> { plate, spd, rev, bottom }, written once per layout.
 */
const SH = require('./dc_shaders');
const { REV_SCALE } = require('./dc_layouts');

const { f, v2 } = SH;
// panel px down to a fraction of one, and squares of them: more than a 16-bit float holds
const COMMON = SH.COMMON.replace('precision mediump float;', 'precision highp float;');

const ACC = { cockpit: 'vec3(0.09, 0.68, 1.0)', dials: 'vec3(0.10, 0.64, 1.0)', g80: 'vec3(0.10, 0.62, 1.0)', msport: 'vec3(0.10, 0.62, 1.0)' };
const RED = 'vec3(1.0, 0.18, 0.22)';

/** px to the nearest of the marks `st` apart. */
const MARK = 'float mark(float s, float st) { return abs(fract(s / st + 0.5) - 0.5) * st; }\n';

/** `vec2 line(vec2 p)`: (px outside the outline, px along it), dc_layouts.js outline().field in GLSL. */
function lineFn(L) {
    const part = (s) => 'vec2(dot(p - ' + v2(s.a) + ', ' + v2N(s.n) + '), ' + f(s.s) + ' + dot(p - ' + v2(s.a) + ', ' + v2N(s.t) + '))';
    return 'vec2 line(vec2 p) {\n    vec2 q = ' + part(L.parts[0]) + ', r;\n    float h;\n' + L.parts.slice(1).map((s) =>
        '    r = ' + part(s) + ';\n    h = clamp(0.5 + 0.5 * (r.x - q.x) / ' + f(L.k) + ', 0.0, 1.0);\n' +
        '    q = mix(q, r, h);\n    q.x += ' + f(L.k) + ' * h * (1.0 - h);\n').join('') + '    return q;\n}\n';
}
/** A direction, with the digits a 900 px long line needs. */
const v2N = (p) => 'vec2(' + p.map((v) => v.toFixed(6)).join(', ') + ')';

/* ---------------------------------------------------------------- the instruments, unlit: q, R (the right one), c, a */

const STILL = {
    cockpit(G) {
        const L = G.LINE, R = G.RULE;
        return { fns: lineFn(L), body: `
    if (q.x < 530.0 && p.y > 120.0 && p.y < 640.0) {
        vec2 e = line(q);
        float s = e.y / ${f(L.len)}, in1 = -e.x;
        float on = clamp(e.y + 0.5, 0.0, 1.0) * clamp(${f(L.len + 0.5)} - e.y, 0.0, 1.0);
        float onM = clamp(e.y + 3.0, 0.0, 1.0) * clamp(${f(L.len + 3)} - e.y, 0.0, 1.0);
        vec3 k = R && s > u_cfg.x - 0.002 ? ${RED} : ${ACC.cockpit};
        // the outline: a thin neon line with its glow
        over(c, a, k, exp(-e.x * e.x / 110.0) * 0.34 * on);
        over(c, a, k * 0.72, clamp(2.8 - abs(e.x), 0.0, 1.0) * on);
        // the marks, inside it
        float big = ${f(L.len)} * (R ? ${f(REV_SCALE[1] / REV_SCALE[0])} : u_cfg.z);
        over(c, a, k, clamp(1.6 - mark(e.y, big / u_cfg.w), 0.0, 1.0) * step(2.0, in1) * clamp(13.0 - in1, 0.0, 1.0) * onM * 0.6);
        over(c, a, k, clamp(2.4 - mark(e.y, big), 0.0, 1.0) * step(2.0, in1) * clamp(22.0 - in1, 0.0, 1.0) * onM);
        // the rule under the speed and the gear
        float ry = p.y - ${f(R.y)}, rx = smoothstep(${f(R.x0)}, ${f(R.x0 + 40)}, q.x) * smoothstep(${f(R.x1)}, ${f(R.x1 - 40)}, q.x);
        over(c, a, ${ACC.cockpit}, (clamp(1.9 - abs(ry), 0.0, 1.0) + exp(-ry * ry / 40.0) * 0.35) * rx);
    }
` };
    },
    dials(G) {
        const D = G.DIAL, P = G.POD, sw = D.sweep * Math.PI / 180;
        return { fns: `
// a small gauge's face and rim
void pod(vec2 q, vec2 m, inout vec3 c, inout float a) {
    vec2 r = q - m;
    float l = length(r);
    if (l > ${f(P.r + 2)}) return;
    over(c, a, mix(vec3(0.012, 0.040, 0.066), vec3(0.006, 0.010, 0.016), l / ${f(P.r)}), fill(l - ${f(P.r - 1)}));
    over(c, a, mix(vec3(0.34, 0.37, 0.41), vec3(0.80, 0.84, 0.88), 0.5 - 0.5 * r.y / max(l, 1.0)), clamp(2.0 - abs(l - ${f(P.r - 2)}), 0.0, 1.0));
}
`, body: `
    {
        vec2 r = q - ${v2([D.x, D.y])};
        float l = length(r);
        if (l < ${f(D.r + 2)}) {
            // the face, and the rim lit from above
            over(c, a, mix(vec3(0.016, 0.085, 0.135), vec3(0.006, 0.010, 0.017), smoothstep(20.0, ${f(D.scale)}, l)), fill(l - ${f(D.r - 2)}));
            float up = 0.5 - 0.5 * r.y / max(l, 1.0);
            over(c, a, mix(vec3(0.26, 0.29, 0.33), vec3(0.84, 0.88, 0.92), up * up), fill(abs(l - ${f(D.r - 6)}) - 5.5));
            over(c, a, vec3(0.02, 0.025, 0.03), clamp(1.5 - abs(l - ${f(D.r - 13)}), 0.0, 1.0));
            // the scale: a thin track, its marks, the red zone
            float s = atan(R ? -r.x : r.x, -r.y) / ${f(sw)} + 0.5;
            float out1 = max(-s, s - 1.0) * ${f(sw)} * l, on = clamp(0.5 - out1, 0.0, 1.0), onM = clamp(3.0 - out1, 0.0, 1.0);
            bool red = R && s > u_cfg.x - 0.002;
            float in1 = ${f(D.scale)} - l;
            over(c, a, vec3(0.28, 0.33, 0.39), clamp(1.9 - abs(in1), 0.0, 1.0) * on);
            if (red) over(c, a, ${RED}, fill(abs(in1 + 4.0) - 3.0) * on);
            vec3 k = red ? ${RED} : vec3(0.93, 0.95, 0.97);
            float big = R ? ${f(REV_SCALE[1] / REV_SCALE[0])} : u_cfg.z;
            over(c, a, k, clamp(1.4 - mark(s, big / u_cfg.w) * ${f(sw)} * l, 0.0, 1.0) * step(0.0, in1) * clamp(12.0 - in1, 0.0, 1.0) * onM * 0.6);
            over(c, a, k, clamp(2.4 - mark(s, big) * ${f(sw)} * l, 0.0, 1.0) * step(0.0, in1) * clamp(21.0 - in1, 0.0, 1.0) * onM);
        }
        if (q.x < ${f(P.x + P.r + 4)}) {
            pod(q, ${v2([P.x, P.top])}, c, a);
            if (R && u_cfg.y > 0.5) pod(q, ${v2([P.x, P.low])}, c, a);
        }
    }
` };
    },
    g80(G) {
        const L = G.LINE, B = G.BAND;
        return { fns: lineFn(L), body: `
    if (q.x < 530.0 && p.y > 120.0 && p.y < 640.0) {
        vec2 e = line(q);
        float s = e.y / ${f(L.len)}, in1 = -e.x - ${f(B)};
        float on = clamp(e.y + 0.5, 0.0, 1.0) * clamp(${f(L.len + 0.5)} - e.y, 0.0, 1.0);
        bool red = R && s > u_cfg.x - 0.002;
        // the dark plate behind, open towards the map
        over(c, a, mix(vec3(0.022, 0.034, 0.050), vec3(0.048, 0.066, 0.090), smoothstep(600.0, 170.0, p.y)), fill(e.x) * smoothstep(522.0, 400.0, q.x));
        // the band: grey, a white line along its outer edge, the red zone red
        over(c, a, red ? vec3(0.34, 0.05, 0.07) : mix(vec3(0.10, 0.125, 0.155), vec3(0.19, 0.225, 0.27), smoothstep(${f(-B)}, ${f(B)}, e.x)), fill(abs(e.x) - ${f(B)}) * on);
        over(c, a, red ? ${RED} : vec3(0.78, 0.83, 0.89), clamp(1.7 - abs(e.x - ${f(B)}), 0.0, 1.0) * on);
        if (red) over(c, a, ${RED}, clamp(2.0 - abs(in1 + 1.0), 0.0, 1.0) * on);
        // the marks inside it
        float big = ${f(L.len)} * (R ? ${f(REV_SCALE[1] / REV_SCALE[0])} : u_cfg.z), onM = clamp(e.y + 3.0, 0.0, 1.0) * clamp(${f(L.len + 3)} - e.y, 0.0, 1.0);
        vec3 k = red ? ${RED} : vec3(0.84, 0.88, 0.93);
        over(c, a, k, clamp(1.5 - mark(e.y, big / u_cfg.w), 0.0, 1.0) * step(2.0, in1) * clamp(8.0 - in1, 0.0, 1.0) * onM * 0.6);
        over(c, a, k, clamp(2.3 - mark(e.y, big), 0.0, 1.0) * step(2.0, in1) * clamp(14.0 - in1, 0.0, 1.0) * onM);
    }
` };
    },
    msport(G) {
        const P = G.PLATE, B = P.bar, w = (B.x1 - B.x0) / B.segs;
        return { fns: '', body: `
    if (q.x < ${f(P.x + P.w + 4)} && q.x > ${f(P.x - 4)}) {
        float d = rbox(q, ${v2([P.x + P.w / 2, P.y + P.h / 2])}, ${v2([P.w / 2, P.h / 2])}, ${f(P.r)});
        over(c, a, mix(vec3(0.020, 0.030, 0.044), vec3(0.046, 0.062, 0.086), smoothstep(${f(P.y + P.h)}, ${f(P.y)}, p.y)), fill(d));
        over(c, a, vec3(0.17, 0.22, 0.28), clamp(1.2 - abs(d + 1.0), 0.0, 1.0));
        // the bar's blocks, every other one lighter, the red zone red
        float t = (q.x - ${f(B.x0)}) / ${f(w)}, i = floor(t), u = (t - i) * ${f(w)};
        float in1 = clamp(u - 1.5, 0.0, 1.0) * clamp(${f(w - 1.5)} - u, 0.0, 1.0) * step(0.0, t) * step(t, ${f(B.segs)})
            * clamp(p.y - ${f(B.y0 - 0.5)}, 0.0, 1.0) * clamp(${f(B.y1 + 0.5)} - p.y, 0.0, 1.0);
        bool red = R && (i + 0.5) / ${f(B.segs)} > u_cfg.x;
        over(c, a, red ? vec3(0.42, 0.06, 0.09) : mix(vec3(0.15, 0.185, 0.225), vec3(0.22, 0.26, 0.31), step(0.5, fract(i * 0.5))), in1);
        // the line over the caption, in M's colours from the outside in
        float m = (q.x - ${f(B.x0)}) / ${f(B.x1 - B.x0)};
        over(c, a, m < 0.333 ? vec3(0.32, 0.72, 0.95) : m < 0.667 ? vec3(0.09, 0.26, 0.66) : vec3(0.90, 0.13, 0.18),
            clamp(2.4 - abs(p.y - ${f(P.line)}), 0.0, 1.0) * step(0.0, m) * step(m, 1.0));
    }
` };
    },
};

/* ---------------------------------------------------------------- the map window's frame, the badge, the card */

/** dm: px outside the window; on: 1 while a map shows in it. */
const FRAME = {
    cockpit: `over(c, a, ${ACC.cockpit}, (exp(-dm * dm / 130.0) * 0.55 + clamp(2.6 - abs(dm), 0.0, 1.0)) * on);`,
    dials: '',
    g80: `over(c, a, ${ACC.g80}, exp(-dm * dm / 60.0) * 0.30 * on);\n    over(c, a, vec3(0.70, 0.76, 0.83), clamp(1.9 - abs(dm), 0.0, 1.0) * on);`,
    msport: `over(c, a, vec3(0.30, 0.37, 0.45), clamp(2.1 - abs(dm), 0.0, 1.0) * on);`,
};
/** The badge's and the card's rim: colour, the badge's corner radius, the glow's strength. */
const CHIP = {
    cockpit: { rim: ACC.cockpit, r: 28, glow: 0.45 }, dials: { rim: 'vec3(0.62, 0.67, 0.73)', r: 28, glow: 0 },
    g80: { rim: 'vec3(0.62, 0.69, 0.77)', r: 6, glow: 0 }, msport: { rim: 'vec3(0.24, 0.31, 0.39)', r: 12, glow: 0 },
};

function plate(G) {
    const S = STILL[G.id](G), M = G.MODE, NP = G.NP_CARD, MP = G.MAP, B = G.BOTTOM, L = G.LINES, K = CHIP[G.id], D = G.DIAL;
    const hw = (b) => [b.w / 2, b.h / 2], mid = (b) => [b.x + b.w / 2, b.y + b.h / 2];
    const badge = { x: M.l, y: M.y0, w: M.r - M.l, h: M.y1 - M.y0 };
    const glow = (d, k) => (K.glow ? `\n        over(c, a, ${K.rim}, glow(${d}, 8.0) * ${f(K.glow * k)});` : '');
    return `// The backdrop of the layout "${G.id}" (dc_layout_shaders.js plate): see the file's header.
${COMMON}
uniform vec4 u_map;      // 1 while Waze's map shows in its window, 1 while the now playing card shows over it,
                         // 1 while BMW's own map shows through it (Waze not connected), px the drive mode badge sits lower
uniform vec4 u_oem;      // BMW's map area on the panel (the KOMBI's map slot): x0, y0, x1, y1
uniform vec4 u_cfg;      // the red zone's start (0..1 of the scale), 1 for the three-row gauges, a number on the speed scale every
                         // (0..1 of it), the marks per number

${MARK}${S.fns}
void main() {
    vec2 p = v_uv * u_size + u_org.xy;
    vec3 c = vec3(0.0);
    float a = 1.0;

    // BMW's gear and drive programme block in the bottom strip: always left uncovered
    if (p.x > ${f(B.strip[0])} && p.x < ${f(B.strip[2])} && p.y > ${f(B.strip[1])}) { gl_FragColor = vec4(0.0); return; }

    bool R = p.x > ${f(G.W / 2)};
    vec2 q = R ? vec2(${f(G.W)} - p.x, p.y) : p;

    // the map's window: see-through while a map shows. BMW's own only where the window and the KOMBI's map slot overlap
    float dm = rbox(p, ${v2(mid(MP))}, ${v2(hw(MP))}, ${f(MP.r)});${D ? `
    dm = max(dm, ${f(D.r + 6)} - length(q - ${v2([D.x, D.y])}));` : ''}
    float on = max(step(0.5, u_map.x), step(0.5, u_map.z));
    if (dm < 0.0 && on > 0.5) {
        float dr = max(max(u_oem.x - p.x, p.x - u_oem.z), max(u_oem.y - p.y, p.y - u_oem.w));
        float d2 = u_map.x > 0.5 ? dm : max(dm, dr);
        a = 1.0 - clamp(-d2 / ${f(MP.fade)}, 0.0, 1.0);
    }
    ${FRAME[G.id]}
${S.body}
    // the drive mode badge (u_map.w px lower while nothing plays: in the now playing card's place)
    float my = p.y - u_map.w;
    if (my > ${f(M.y0 - 20)} && my < ${f(M.y1 + 20)} && p.x > ${f(M.l - 20)} && p.x < ${f(M.r + 20)}) {
        float d = rbox(vec2(p.x, my), ${v2(mid(badge))}, ${v2(hw(badge))}, ${f(K.r)});
        over(c, a, vec3(0.012, 0.024, 0.040), fill(d) * 0.92);${glow('d', 1)}
        over(c, a, ${K.rim}, clamp(1.8 - abs(d), 0.0, 1.0));
    }

    // the now playing card over the map's lower edge
    if (u_map.y > 0.5 && p.x > ${f(NP.x - 20)} && p.x < ${f(NP.x + NP.w + 20)} && p.y > ${f(NP.y - 20)} && p.y < ${f(NP.y + NP.h + 20)}) {
        float d = rbox(p, ${v2(mid(NP))}, ${v2(hw(NP))}, ${f(NP.r)});
        over(c, a, vec3(0.012, 0.024, 0.040), fill(d) * 0.94);${glow('d', 0.6)}
        over(c, a, ${K.rim}, clamp(1.4 - abs(d), 0.0, 1.0) * 0.85);
    }

    // the faint line over the bottom row
    over(c, a, vec3(0.26, 0.34, 0.43), clamp(1.2 - abs(p.y - ${f(L.low)}), 0.0, 1.0) * 0.7 * smoothstep(0.0, 300.0, p.x) * smoothstep(1920.0, 1620.0, p.x));

    gl_FragColor = vec4(c, a);
}
`;
}

/* ---------------------------------------------------------------- the instruments' live part */

/** Each: what is lit up to v (0..1 of the scale), into c and a. p: panel px; q: the left instrument's. */
const LIVE = {
    cockpit(G) {
        const L = G.LINE;
        return { fns: lineFn(L), body: `
    vec2 e = line(q);
    if (abs(e.x) > 26.0) { gl_FragColor = vec4(0.0); return; }
    float tip = v * ${f(L.len)} - e.y, s = e.y / ${f(L.len)};
    float lit = clamp(tip + 0.5, 0.0, 1.0) * clamp(e.y + 0.5, 0.0, 1.0);
    bool red = u_v.w > 0.5 || s > u_v.y - 0.002;
    over(c, a, red ? ${RED} : ${ACC.cockpit}, exp(-e.x * e.x / 90.0) * 0.6 * lit);
    over(c, a, red ? vec3(1.0, 0.50, 0.50) : vec3(0.70, 0.93, 1.0), clamp(4.6 - abs(e.x), 0.0, 1.0) * lit);
    // the end of the lit part: a white dash across the line
    if (v > 0.002) over(c, a, vec3(1.0), clamp(2.6 - abs(tip), 0.0, 1.0) * clamp(12.0 - abs(e.x), 0.0, 1.0));
` };
    },
    dials(G) {
        const D = G.DIAL, sw = D.sweep * Math.PI / 180;
        return { fns: '', body: `
    vec2 r = q - ${v2([D.x, D.y])};
    float l = length(r);
    if (l > ${f(D.scale + 10)}) { gl_FragColor = vec4(0.0); return; }
    if (RIGHT) r.x = -r.x;
    float s = atan(r.x, -r.y) / ${f(sw)} + 0.5;
    float lit = clamp((v - s) * ${f(sw)} * l + 0.5, 0.0, 1.0) * step(0.0, s);
    bool red = u_v.w > 0.5 || s > u_v.y - 0.002;
    float dr = l - ${f(D.scale)};
    over(c, a, red ? ${RED} : ${ACC.dials}, (fill(abs(dr) - 3.5) + exp(-dr * dr / 50.0) * 0.35) * lit);
    // the needle, thinner towards its end, over a soft shadow; then the hub
    float an = (v - 0.5) * ${f(sw)};
    vec2 n = vec2(sin(an), -cos(an));
    float al = dot(r, n), ac = abs(dot(r, vec2(-n.y, n.x))), hw = mix(4.4, 1.6, clamp(al / ${f(D.scale)}, 0.0, 1.0));
    float len = step(0.0, al) * clamp(${f(D.scale - 3)} - al, 0.0, 1.0);
    over(c, a, vec3(0.0), clamp((hw + 5.0 - ac) / 5.0, 0.0, 1.0) * len * 0.55);
    over(c, a, mix(vec3(1.0, 0.50, 0.26), vec3(0.96, 0.24, 0.08), clamp(ac / hw, 0.0, 1.0)), clamp(hw + 0.5 - ac, 0.0, 1.0) * len);
    over(c, a, mix(vec3(0.20, 0.22, 0.25), vec3(0.07, 0.08, 0.09), clamp(l / ${f(D.hub)}, 0.0, 1.0)), fill(l - ${f(D.hub)}));
    over(c, a, mix(vec3(0.38, 0.41, 0.45), vec3(0.72, 0.76, 0.80), 0.5 - 0.5 * r.y / max(l, 1.0)), clamp(2.2 - abs(l - ${f(D.hub - 1)}), 0.0, 1.0));
` };
    },
    g80(G) {
        const L = G.LINE, B = G.BAND;
        return { fns: lineFn(L), body: `
    vec2 e = line(q);
    if (abs(e.x) > ${f(B + 16)}) { gl_FragColor = vec4(0.0); return; }
    float tip = v * ${f(L.len)} - e.y, s = e.y / ${f(L.len)}, w = (e.x + ${f(B)}) / ${f(2 * B)};
    float lit = clamp(tip + 0.5, 0.0, 1.0) * clamp(e.y + 0.5, 0.0, 1.0);
    bool red = u_v.w > 0.5 || s > u_v.y - 0.002;
    over(c, a, red ? ${RED} : ${ACC.g80}, glow(abs(e.x) - ${f(B)}, 7.0) * 0.35 * lit);
    over(c, a, red ? mix(vec3(0.80, 0.05, 0.10), vec3(1.0, 0.34, 0.34), w) : mix(vec3(0.02, 0.40, 0.92), vec3(0.24, 0.76, 1.0), w), fill(abs(e.x) - ${f(B)}) * lit);
    // the end of the lit part fades to white
    if (v > 0.002) over(c, a, vec3(1.0), clamp(1.0 - tip / 16.0, 0.0, 1.0) * lit * fill(abs(e.x) - ${f(B)}));
` };
    },
    msport(G) {
        const B = G.PLATE.bar, w = B.x1 - B.x0;
        return { fns: '', body: `
    float tip = v * ${f(w)} - (q.x - ${f(B.x0)}), s = (q.x - ${f(B.x0)}) / ${f(w)};
    float d = rbox(q, vec2(${f(B.x0)} + v * ${f(w / 2)}, ${f((B.y0 + B.y1) / 2)}), vec2(max(v * ${f(w / 2)}, 0.01), ${f((B.y1 - B.y0) / 2)}), min(6.0, v * ${f(w / 2)}));
    bool red = u_v.w > 0.5 || s > u_v.y;
    float y = (p.y - ${f(B.y0)}) / ${f(B.y1 - B.y0)}, some = step(0.002, v);
    over(c, a, red ? ${RED} : ${ACC.msport}, glow(d, 7.0) * 0.35 * some);
    over(c, a, red ? mix(vec3(1.0, 0.36, 0.36), vec3(0.78, 0.05, 0.10), y) : mix(vec3(0.26, 0.76, 1.0), vec3(0.03, 0.44, 0.94), y), fill(d) * some);
    over(c, a, vec3(1.0), clamp(1.0 - abs(tip - 2.0) / 3.0, 0.0, 1.0) * fill(d) * some);
` };
    },
};

function live(G, right) {
    const S = LIVE[G.id](G);
    return `// The live ${right ? 'revs' : 'speed'} of the layout "${G.id}" (dc_layout_shaders.js live): see the file's header.
${COMMON}
uniform vec4 u_v;        // the reading and the red zone's start (0..1 of the scale), 0, the shift flash (0 / 1)

${S.fns}
void main() {
    vec2 p = v_uv * u_size + u_org.xy;
    vec2 q = ${right ? `vec2(${f(G.W)} - p.x, p.y)` : 'p'};
    vec3 c = vec3(0.0);
    float a = 0.0, v = clamp(u_v.x, 0.0, 1.0);
${S.body.replace(/^ *if \(RIGHT\) .*\n/m, right ? '    r.x = -r.x;\n' : '')}
    gl_FragColor = vec4(c, a);
}
`;
}

const done = {};
/** A layout's shaders, by its effect layers' names. */
function shaders(G) {
    if (G.id === 'dc') return SH;
    if (!done[G.id]) done[G.id] = { plate: plate(G), spd: live(G, false), rev: live(G, true), bottom: SH.bottom };
    return done[G.id];
}

module.exports = { shaders };
