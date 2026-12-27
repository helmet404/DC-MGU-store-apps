'use strict';
/**
 * DC on the instrument cluster: eight cluster-render layers on one connection (the service draws 8 per connection).
 *
 *   effect  plate    1920x720  the backdrop (dc_shaders.js plate), the map's window cut while the map shows
 *   effect  rev      the rev bar's lit part, moved up to 30 times a second
 *   effect  gauges   the two gauge bars
 *   effect  bottom   the fuel bar and the tyre car
 *   image   top      the rev bar's numbers, "RPM x 1000"
 *   image   right    speed, its unit, the big gear, the gauge labels and values
 *   image   left     now playing (while the map is off) and the drive mode badge's flag and name
 *   image   bottom   range, E / F, coolant and outside temperature, their icons
 *
 * Text is drawn per slot: each readout owns a rectangle of its layer, is drawn again only when its text changes, and only
 * that rectangle is sent (ClusterRender.pixels with a dirty rect). The image layers together take about 6.7 MB of the
 * service's 16 MiB of pixel memory, which every app on the car shares.
 *
 * The BC button on the left stalk cycles the gauge panel: boost and oil temperature, water temperature and oil pressure,
 * then hybrid charge and electric range (always with the setting "Plug-in hybrid" on; else once the car's battery unit has
 * answered). In Electric mode a plug-in hybrid's gauges go to the hybrid view by themselves (the engine is off, so boost and
 * oil say nothing) and come back when the mode ends, unless the BC button was pressed meanwhile. The stock cluster still
 * takes its own BC step under us; an app can't stop that.
 *
 * A plug-in hybrid (setting "Plug-in hybrid", on for a 330e) also shows its battery charge and electric range in the bottom
 * row, and "eDRIVE" under the rev bar while the engine is off. The car's speed limit (Speed Limit Info) shows as a road sign
 * at the map's top left: the US SPEED LIMIT sign in mph, the round one in km/h, nothing while there is no limit.
 *
 * Waze's map (robertnisipeanu's waze-on-cluster, shared/waze.js): with "Show Waze map" on, this connection asks cluster-render
 * to host the map in the left window (op "host"); the map is then drawn just under the plate, whose window turns see-through
 * once Waze reports the map showing. With the setting off the map is hidden (a hidden host: Waze sends no frames while we
 * cover the cluster) and now playing takes the window.
 *
 * Every timer and callback runs inside guard(): on the car an uncaught exception exits the app, and a second unexpected
 * exit uninstalls it.
 */
const { ClusterRender, DEFAULT_PATH } = require('./cluster_render_client');
const Waze = require('./waze');
const DcData = require('./dc_data');
const G = require('./dc_geometry');
const SH = require('./dc_shaders');
const T = require('./dc_text');
const { paintSign } = require('./dc_sign');
/** The Mac bench's fake cluster-render (bench/server.js sets it; the variable keeps the bench's name). Never set on the car. */
const BENCH_SOCKET = process.env.HUD_CLUSTER_SOCKET;

const isNum = (v) => typeof v === 'number' && isFinite(v);
const TACH_MS = 33, TICK_MS = 100, STATUS_MS = 5000;
const FLASH_MS = 120;                 // the shift flash's on / off time

const WHITE = [246, 248, 252, 255];
const SOFT = [200, 225, 250, 255];
const TYRE_SLACK = 0.1;      // bar under the car's target before a tyre turns red
const TYRE_FALLBACK = 2.0;   // bar: the red line until the car has sent its targets
const BLUE = [110, 195, 255, 255];
const LABEL_BLUE = [60, 170, 255, 255];
const RED = [255, 60, 70, 255];
const GREY = [150, 165, 185, 255];
const EV_GREEN = [90, 235, 170, 255];
const AMBER = [255, 176, 40, 255];
/** The speed limit sign's fonts (assets/fonts, baked by tools/bake_fonts.py dc). */
const SIGN_FONTS = { num: 'dc_sign_num', word: 'dc_sign_word', round: 'dc_sign_round', num3: 'dc_sign_num3' };

/** The gauge views the BC button steps through. Each row: label, reading, display (value, unit), range in SI, warning. */
const VIEWS = [
    { name: 'boost / oil', rows: ['boost', 'oil'] },
    { name: 'water / oil pressure', rows: ['coolant', 'oilP'] },
    { name: 'hybrid', rows: ['hvSoc', 'evRange'], hybrid: true },
];

class DcCluster {
    constructor(ctx) {
        this.ctx = ctx;
        this.log = ctx.log;
        this.settings = ctx.settings;
        this.cfg = (ctx.spec && ctx.spec.config) || {};
        this.view = 0;
        this.layers = null;            // { plate, rev, gauges, bottom, top, right, left, bot } refs while built
        this.surfaces = {};            // name -> { s: Surface, box, ref }
        this.slots = {};               // slot key -> last drawn text (a string), so only changes are drawn
        this.uni = {};                 // uniform key -> last sent value string
        this.layerStates = {};
        this.started = false;
        this.data = new DcData(ctx, {
            onBc: () => this.guard('bc', () => this.nextView('BC button')),
            onState: () => this.guard('vehicle state', () => this._vehicleState()),
        });
        this.waze = new Waze(this.cfg.waze, this.log, () => this.guard('waze', () => this._mapState()));
        this.cr = new ClusterRender(ctx.spec.id, BENCH_SOCKET || this.cfg.socketPath || DEFAULT_PATH);
        this.cr.on('ready', () => this.guard('ready', () => { this.log.info('cluster-render ready (backend ' + this.cr.backend + ')'); this._build(); }));
        this.cr.on('disconnected', () => this.guard('disconnected', () => { this.log.warn('cluster-render went away; the client reconnects'); }));
        this.cr.on('layer', (ref, state, reason) => this.guard('layer', () => {
            const old = this.layerStates[ref];
            this.layerStates[ref] = state;
            if (old !== state && (state === 'error' || state === 'waiting' || state === 'suspended'))
                this.log.warn('layer ' + this._nameOf(ref) + ' ' + state + (reason ? ': ' + reason : ''));
        }));
        this.cr.on('refused', (op, ref, reason) => this.guard('refused', () => this.log.warn('cluster-render refused ' + op + ' ' + this._nameOf(ref) + ': ' + reason)));
        this.cr.on('hosting', (target, into, state, reason) => this.guard('hosting', () => {
            this.hosting = state === 'live' ? null : state + (reason ? ' (' + reason + ')' : '');
            this.waze.note(this.hosting ? 'Map: ' + this.hosting : null);
        }));
        this.settings.onChange((key) => this.guard('setting ' + key, () => this._setting(key)));
    }

    /** Runs fn; an exception is logged and swallowed (the app must never exit by surprise on the car). */
    guard(what, fn) {
        try { return fn(); } catch (e) { this.log.error(what + ': ' + (e && e.stack || e)); return undefined; }
    }

    start() {
        if (this.started) return;
        this.started = true;
        this.log.info('DC: connecting to cluster-render');
        this.data.start();
        this.waze.start();
        this.cr.connect();
        this.tachTimer = setInterval(() => this.guard('tach', () => this._tach()), TACH_MS);
        this.tickTimer = setInterval(() => this.guard('tick', () => this._tick()), TICK_MS);
        this.statusTimer = setInterval(() => this.guard('status', () => this._wants()), STATUS_MS);
        this._mapState();
    }

    stop() {
        clearInterval(this.tachTimer); clearInterval(this.tickTimer); clearInterval(this.statusTimer);
        this.waze.stop();
        this.data.stop();
        this.cr.close();
        this.started = false;
    }

    /* ---------------------------------------------------------------- the BC view */

    /** The views this car can show: the hybrid one only once its battery unit answered (or in the demo). */
    _views() {
        const s = this.data.snapshot();
        return VIEWS.filter((v) => !v.hybrid || s.hybrid);
    }

    nextView(why) {
        if (this.electric) this.bcInElectric = true;
        const views = this._views();
        const cur = views.indexOf(VIEWS[this.view]);
        const next = views[(cur + 1) % views.length];
        this.view = VIEWS.indexOf(next);
        this.log.info('gauges: ' + next.name + ' (' + why + ')');
        this._wants();
        this._tick();
    }

    viewName() { return VIEWS[this.view].name; }

    /** Tell dc_data what to ask the engine and battery units for: only what is on screen. */
    _wants() {
        const rows = VIEWS[this.view].rows;
        this.data.wants.boost = rows.indexOf('boost') >= 0;
        this.data.wants.oilP = rows.indexOf('oilP') >= 0;
        this.data.wants.hv = rows.indexOf('hvSoc') >= 0 || rows.indexOf('evRange') >= 0;
    }

    /* ---------------------------------------------------------------- units */

    _us(kind) {
        const own = kind === 'temp' ? this.settings.get('tempUnits') : kind === 'pressure' ? this.settings.get('pressureUnits') : null;
        if (own === 'c' || own === 'bar') return false;
        if (own === 'f' || own === 'psi') return true;
        return this.settings.get('units') !== 'metric';
    }
    _speed(kmh) { return this._us('speed') ? kmh * 0.621371 : kmh; }
    _dist(km) { return this._us('speed') ? km * 0.621371 : km; }
    _temp(c) { return this._us('temp') ? c * 9 / 5 + 32 : c; }
    _press(bar) { return this._us('pressure') ? bar * 14.5038 : bar; }
    _tempUnit() { return this._us('temp') ? '°F' : '°C'; }

    /** One gauge row's label, value text, unit, fill 0..1 (-1 none) and warning flag. */
    _row(id, s) {
        const P = this._us('pressure');
        const frac = (v, lo, hi) => (isNum(v) ? Math.max(0, Math.min(1, (v - lo) / (hi - lo))) : -1);
        const warnAt = (k) => { const v = Number(this.settings.get(k)); return v > 0 ? v : null; };
        switch (id) {
            case 'boost': {
                const v = s.boost, w = warnAt('warnBoost');
                return { label: 'BOOST', value: isNum(v) ? this._press(Math.max(0, v)).toFixed(P ? 1 : 2) : '--', unit: P ? 'psi' : 'bar',
                    frac: frac(v, 0, 1.6), warn: isNum(v) && w !== null && v >= w };
            }
            case 'oil': {
                const v = s.oil, w = warnAt('warnOil');
                return { label: 'OIL TEMP', value: isNum(v) ? String(Math.round(this._temp(v))) : '--', unit: this._tempUnit(),
                    frac: frac(v, 50, 150), warn: isNum(v) && w !== null && v >= w };
            }
            case 'coolant': {
                const v = s.coolant, w = warnAt('warnCoolant');
                return { label: 'WATER TEMP', value: isNum(v) ? String(Math.round(this._temp(v))) : '--', unit: this._tempUnit(),
                    frac: frac(v, 50, 130), warn: isNum(v) && w !== null && v >= w };
            }
            case 'oilP': {
                const v = s.oilP;
                // low oil pressure with the engine running is the warning that matters
                return { label: 'OIL PRESS', value: isNum(v) ? this._press(v).toFixed(P ? 0 : 1) : '--', unit: P ? 'psi' : 'bar',
                    frac: frac(v, 0, 6), warn: isNum(v) && isNum(s.rpm) && s.rpm > 500 && v < 0.8 };
            }
            case 'hvSoc': {
                const v = s.hvSoc;
                return { label: 'HV CHARGE', value: isNum(v) ? String(Math.round(v)) : '--', unit: '%', frac: frac(v, 0, 100), warn: isNum(v) && v < 10 };
            }
            case 'evRange': {
                const v = s.evRangeKm;
                return { label: 'E-RANGE', value: isNum(v) ? String(Math.round(this._dist(v))) : '--', unit: this._us('speed') ? 'mi' : 'km',
                    frac: frac(v, 0, 80), warn: false };
            }
            default: return { label: '', value: '', unit: '', frac: -1, warn: false };
        }
    }

    /* ---------------------------------------------------------------- layers */

    _build() {
        if (this.data.vstate.hold()) { this.log.info('vehicle state ' + this.data.vstate.text() + ': waiting to draw'); return; }
        if (this.layers) return;
        const cr = this.cr, L = {};
        const effect = (name, box, fs, z) => {
            L[name] = cr.effect({ target: 'panel', klass: 'content', z, x: box.x, y: box.y, w: box.w, h: box.h, fs });
            if (!L[name]) { this.log.warn(name + ': layer refused'); return; }
            cr.uniform(L[name], 'u_size', [box.w, box.h]);
            cr.uniform(L[name], 'u_org', [box.x, box.y, 0, 0]);
        };
        // effects first, then text, so the text sits on top
        effect('plate', { x: 0, y: 0, w: G.W, h: G.H }, SH.plate, 0);
        effect('rev', G.REV.layer, SH.rev, 1);
        effect('gauges', G.GAUGES.layer, SH.gauges, 1);
        effect('bottom', G.BOTTOM.layer, SH.bottom, 1);
        this.uni = {};
        Object.keys(G.TEXT).forEach((name) => {
            const box = G.TEXT[name];
            const ref = cr.image({ target: 'panel', klass: 'content', z: 2, x: box.x, y: box.y, w: box.w, h: box.h, iw: box.w, ih: box.h });
            if (!ref) { this.log.warn('text ' + name + ': layer refused'); return; }
            L['t_' + name] = ref;
            this.surfaces[name] = { s: new T.Surface(box.w, box.h), box, ref };
        });
        this.layers = L;
        this.slots = {};
        this._drawStatic();
        this._mapState();
        this._tick();
        this._tach();
        this.log.info('DC drawn: ' + Object.keys(L).length + ' layers');
    }

    _drop() {
        if (!this.layers) return;
        Object.keys(this.layers).forEach((k) => this.cr.drop(this.layers[k]));
        this.layers = null;
        this.surfaces = {};
        this.slots = {};
        this.log.info('layers dropped');
    }

    _nameOf(ref) {
        if (!this.layers) return String(ref);
        const k = Object.keys(this.layers).find((n) => this.layers[n] === ref);
        return k ? k + ' (' + ref + ')' : String(ref);
    }

    _vehicleState() {
        if (this.data.vstate.drop()) this._drop();
        else if (!this.data.vstate.hold() && this.cr.ready) this._build();
    }

    /** Sends a uniform only when its value changed. */
    _uniform(layer, name, v) {
        const ref = this.layers && this.layers[layer];
        if (!ref) return;
        const key = layer + '.' + name, txt = v.join(',');
        if (this.uni[key] === txt) return;
        this.uni[key] = txt;
        this.cr.uniform(ref, name, v);
    }

    /* ---------------------------------------------------------------- text slots */

    /**
     * Draws one slot of a text layer when `key`'s content changed: clears the slot's rect (panel px), calls paint(surface,
     * x, y) with the slot's top-left in the layer's own px, and sends that rect.
     */
    _slot(layer, key, rect, content, paint) {
        const t = this.surfaces[layer];
        if (!t) return;
        const id = layer + ':' + key;
        if (this.slots[id] === content) return;
        this.slots[id] = content;
        const x = Math.max(0, Math.round(rect[0] - t.box.x)), y = Math.max(0, Math.round(rect[1] - t.box.y));
        const w = Math.min(t.box.w - x, Math.round(rect[2])), h = Math.min(t.box.h - y, Math.round(rect[3]));
        if (w <= 0 || h <= 0) return;
        t.s.clear(x, y, w, h);
        paint(t.s, x, y, w, h);
        this.cr.pixels(t.ref, [{ x, y, w, h }], t.s.region(x, y, w, h));
    }

    /** What never changes while built: the rev bar's numbers and its unit line. */
    _drawStatic() {
        const R = G.REV, top = this.surfaces.top;
        if (top) {
            const ch = T.cell('dc_scale').h;
            for (let k = 0; k <= R.max; k++) {
                const cx = R.xAt(k, R.top) - 8;
                this._slot('top', 'n' + k, [cx - 30, 56, 60, ch], 'x', (s, x, y, w) => s.text(String(k), x, y, { font: 'dc_scale', color: WHITE, align: 'center', w }));
            }
        }
        const M = G.MODE, B = G.BOTTOM;
        this._slot('bottom', 'fuelIcon', [B.fuelIcon.x - 4, B.fuelIcon.y, B.fuelIcon.w + 8, B.fuelIcon.h], 'x', (s, x, y) => T.fuelPump(s, x + 4, y, B.fuelIcon.w, B.fuelIcon.h, WHITE));
        this._slot('bottom', 'coolIcon', [B.coolIcon.x, B.coolIcon.y - 2, B.coolIcon.w, B.coolIcon.h + 4], 'x', (s, x, y) => T.coolant(s, x, y + 2, B.coolIcon.w, B.coolIcon.h, WHITE));
        this._slot('bottom', 'sep', [B.sep1 - 2, 664, 4, 42], 'x', (s, x, y) => s.rect(x + 1, y, 2, 42, GREY));
        this._slot('bottom', 'sep2', [B.sep2 - 2, 664, 4, 42], 'x', (s, x, y) => s.rect(x + 1, y, 2, 42, GREY));
        this._slot('bottom', 'E', [B.fuelE, 664, 26, 36], 'x', (s, x, y) => s.text('E', x, y, { font: 'dc_small', color: SOFT }));
        this._slot('bottom', 'F', [B.fuelF, 664, 26, 36], 'x', (s, x, y) => s.text('F', x, y, { font: 'dc_small', color: SOFT }));
    }

    /** A number in one font and its unit in a smaller one, sharing a baseline; right-aligned to x + w when align 'right'. */
    _numUnit(s, x, y, w, num, unit, fNum, fUnit, colour, align, gapPx) {
        const cn = T.cell(fNum), cu = T.cell(fUnit), gap = gapPx === undefined ? 8 : gapPx;
        const wn = T.measure(num, fNum), wu = unit ? T.measure(unit, fUnit) : 0;
        const total = wn + (unit ? gap + wu : 0);
        const x0 = align === 'right' ? x + w - total : align === 'center' ? x + Math.round((w - total) / 2) : x;
        s.text(num, x0, y, { font: fNum, color: colour });
        if (unit) s.text(unit, x0 + wn + gap, y + cn.base - cu.base, { font: fUnit, color: unit === '%' || unit[0] === '°' ? colour : SOFT });
    }

    /* ---------------------------------------------------------------- the updates */

    /** Every 33 ms: the rev bar. */
    _tach() {
        if (!this.layers) return;
        const s = this.data.snapshot();
        const red = (Number(this.settings.get('redline')) || 7000) / 1000;
        const shift = red - (Number(this.settings.get('shiftBefore')) || 0) / 1000;
        const k = isNum(s.rpm) ? Math.round(s.rpm / 10) / 100 : 0;
        const flash = k >= shift && k > 0.5 && Math.floor(Date.now() / FLASH_MS) % 2 === 0 ? 1 : 0;
        this._uniform('rev', 'u_rev', [k, red, 0, flash]);
        this._uniform('plate', 'u_cfg', [red, 0, 0, 0]);
    }

    /**
     * Each tyre's red line in bar. Setting "car" (the default): the target pressure iDrive's tyre pressure menu shows for
     * that tyre, less TYRE_SLACK (the car rounds, and a reading wobbles by a tenth); until the car has sent a target, a fixed
     * TYRE_FALLBACK. Otherwise the setting's own pressure, for all four.
     */
    _tyreLows(s) {
        const set = this.settings.get('tyreLow');
        if (set !== 'car' && isNum(Number(set)) && Number(set) > 0) return [0, 1, 2, 3].map(() => Number(set));
        return [0, 1, 2, 3].map((i) => (isNum(s.tyreTargets[i]) ? s.tyreTargets[i] - TYRE_SLACK : TYRE_FALLBACK));
    }

    /** Every 100 ms: the readouts, the gauge bars, the fuel bar and tyres. */
    _tick() {
        if (!this.layers) return;
        const s = this.data.snapshot(), B = G.BOTTOM, SP = G.SPEED, GR = G.GEAR, K = G.GAUGES;
        // a view the car can't show any more (the demo ended on a car without a hybrid battery): back to the first
        if (VIEWS[this.view].hybrid && !s.hybrid) { this.view = 0; this._wants(); }
        this._autoHybrid(s);

        // under the rev bar's right end: its unit, or eDRIVE while a plug-in hybrid's engine is off
        const R = G.REV, rl = s.eDrive ? 'eDRIVE' : 'RPM x 1000';
        this._slot('top', 'rpm', [R.xAt(R.max + R.over, R.bot) - 150, 128, 150, 26], rl,
            (sf, x, y, w) => sf.text(rl, x, y, { font: 'dc_lab', color: s.eDrive ? EV_GREEN : SOFT, align: 'right', w }));

        // the speed limit sign
        const LM = G.LIMIT, lim = s.limit;
        this._slot('left', 'limit', [LM.x, LM.y, LM.w, LM.h], lim ? lim.shown + lim.unit : '', (sf, x, y, w, h) => {
            if (lim) sf.blit(paintSign(w, h, lim, SIGN_FONTS), x, y, w, h);
        });

        // speed and its unit
        const sp = isNum(s.speed) ? String(Math.round(this._speed(Math.max(0, s.speed)))) : '--';
        this._slot('right', 'speed', [SP.cx - 160, SP.y, 320, SP.h], sp, (sf, x, y, w) => sf.text(sp, x, y, { font: 'dc_speed', color: WHITE, align: 'center', w }));
        const unit = this._us('speed') ? 'mph' : 'km/h';
        this._slot('right', 'unit', [SP.cx - 80, SP.unitY, 160, SP.unitH], unit, (sf, x, y, w) => sf.text(unit, x, y, { font: 'dc_unit', color: SOFT, align: 'center', w }));

        // the big gear, centred in its leaning box
        const gear = s.gear || '-';
        const gy = GR.y0 + Math.round((GR.y1 - GR.y0 - T.cell('dc_gear').h) / 2);
        const gcx = G.lean((GR.l + GR.r) / 2, GR.y0, (GR.y0 + GR.y1) / 2);
        this._slot('right', 'gear', [gcx - 75, gy, 150, T.cell('dc_gear').h], gear, (sf, x, y, w) => sf.text(gear, x, y, { font: 'dc_gear', color: WHITE, align: 'center', w }));

        // the two gauge rows
        const rows = VIEWS[this.view].rows.map((id) => this._row(id, s));
        rows.forEach((r, i) => {
            // one slot per row (label left, value right), so the two never clear each other's pixels
            const g = K.rows[i], lx = G.lean(g.l, g.barY1, g.textY + 30);
            const content = r.label + '|' + r.value + '|' + r.unit + '|' + r.warn;
            this._slot('right', 'row' + i, [lx, g.textY, g.r - lx, g.textH], content, (sf, x, y, w) => {
                sf.text(r.label, x, y + 7, { font: 'dc_lab', color: LABEL_BLUE });
                this._numUnit(sf, x, y, w, r.value, r.unit, 'dc_val', 'dc_val', r.warn ? RED : WHITE, 'right');
            });
        });
        this._uniform('gauges', 'u_v', [q(rows[0].frac), q(rows[1].frac), 0, 0]);
        this._uniform('gauges', 'u_w', [rows[0].warn ? 1 : 0, rows[1].warn ? 1 : 0, 0, 0]);

        // the drive mode in the badge: its first word big, the qualifier (INDIVIDUAL, ECO PRO, CONTROL) smaller beside it;
        // the chequered flag gives up its room when the pair needs it
        {
            const mode = s.mode || 'HYBRID';
            const M = G.MODE, cut = mode.indexOf(' ');
            const name = cut < 0 ? mode : mode.slice(0, cut), sub = cut < 0 ? "" : mode.slice(cut + 1);
            const GAP = 12, wide = T.measure(name, 'dc_mode') + (sub ? GAP + T.measure(sub, 'dc_lab') : 0) > M.text.w;
            const fx = M.flag.x - 4, bx = wide ? fx : M.text.x, bw = M.text.x + M.text.w - bx;
            this._slot('left', 'mode', [fx, M.flag.y - 4, M.text.x + M.text.w - fx, M.text.y + M.text.h - (M.flag.y - 4)], mode, (sf, x, y) => {
                if (!wide) T.flag(sf, x + 4, y + 4, M.flag.w, M.flag.h, WHITE);
                const tx = x + (bx - fx), ty = y + (M.text.y - (M.flag.y - 4));
                const w1 = sf.text(name, tx, ty, { font: 'dc_mode', color: WHITE });
                if (sub) sf.text(T.fit(sub, 'dc_lab', bw - w1 - GAP), tx + w1 + GAP, ty + T.cell('dc_mode').base - T.cell('dc_lab').base, { font: 'dc_lab', color: SOFT });
            });
        }

        // now playing, where the map would be, while the map isn't showing
        const showMedia = !this._mapUp() && !!s.media;
        const md = G.MEDIA;
        const title = showMedia ? T.fit(T.ascii(s.media.title), 'dc_np_title', md.w) : '';
        const artist = showMedia ? T.fit(T.ascii(s.media.artist), 'dc_np_small', md.w) : '';
        this._slot('left', 'np', [md.x, md.y, md.w, md.barY - 4], title + '\n' + artist, (sf, x, y, w) => {
            if (!title) return;
            sf.text(title, x, y + md.titleY, { font: 'dc_np_title', color: WHITE, align: 'center', w });
            sf.text(artist, x, y + md.artistY, { font: 'dc_np_small', color: BLUE, align: 'center', w });
        });
        const p = showMedia && isNum(s.media.elapsed) && s.media.total > 0 ? Math.min(1, s.media.elapsed / s.media.total) : -1;
        const bw = 520, bx = md.x + (md.w - bw) / 2;
        this._slot('left', 'npbar', [md.x, md.y + md.barY - 16, md.w, 44], p < 0 ? '' : String(Math.round(p * bw)) + '|' + clock(s.media.elapsed) + '|' + clock(s.media.total), (sf, x, y) => {
            if (p < 0) return;
            const ox = x + (bx - md.x);
            const by = y + 16;
            sf.rect(ox, by, bw, md.barH, [40, 70, 110, 255]);
            sf.rect(ox, by, Math.max(2, p * bw), md.barH, [60, 180, 255, 255]);
            sf.circle(ox + p * bw, by + md.barH / 2, 6, WHITE);
            sf.text(clock(s.media.elapsed), ox - 86, by - 14, { font: 'dc_np_small', color: SOFT, align: 'right', w: 74 });
            sf.text(clock(s.media.total), ox + bw + 12, by - 14, { font: 'dc_np_small', color: SOFT });
        });

        // the bottom row: range, coolant, outside temperature
        const rng = isNum(s.rangeKm) ? String(Math.round(this._dist(s.rangeKm))) : '--';
        const ru = this._us('speed') ? 'mi' : 'km';
        this._slot('bottom', 'range', [B.range.x, 662, B.range.w + 50, 44], rng + ru, (sf, x, y) => {
            this._numUnit(sf, x, y + 4, B.range.w, rng, '', 'dc_big', 'dc_small', WHITE, 'right');
            sf.text(ru, x + B.range.w + 8, y + 4 + T.cell('dc_big').base - T.cell('dc_small').base, { font: 'dc_small', color: SOFT });
        });
        const tu = this._tempUnit();
        const cool = isNum(s.coolant) ? String(Math.round(this._temp(s.coolant))) : '--';
        const coolWarn = isNum(s.coolant) && Number(this.settings.get('warnCoolant')) > 0 && s.coolant >= Number(this.settings.get('warnCoolant'));
        this._slot('bottom', 'cool', [B.cool.x, 662, B.cool.w + 52, 44], cool + tu + coolWarn, (sf, x, y) => this._numUnit(sf, x, y + 4, B.cool.w + 52, cool, tu, 'dc_big', 'dc_small', coolWarn ? RED : WHITE, 'left'));
        const amb = isNum(s.ambient) ? (s.ambient >= 0 ? '+' : '-') + Math.abs(Math.round(this._temp(s.ambient))) : '--';
        this._slot('bottom', 'amb', [B.amb.x, 662, B.amb.w + 40, 44], amb + tu, (sf, x, y) => this._numUnit(sf, x, y + 4, B.amb.w + 40, amb, tu, 'dc_big', 'dc_small', WHITE, 'left'));

        // a plug-in hybrid's battery: charge and electric range (amber under 15 %)
        const BT = B.batt, phev = this.data.phev() || s.demo;
        const soc = isNum(s.hvSoc) ? Math.round(s.hvSoc) : null;
        const er = isNum(s.evRangeKm) ? String(Math.round(this._dist(s.evRangeKm))) : '--';
        const eu = this._us('speed') ? 'mi' : 'km';
        this._slot('bottom', 'batt', [BT.x, 662, BT.text - BT.x + BT.w, 44], phev ? soc + '|' + er + eu : '', (sf, x, y) => {
            if (!phev) return;
            const low = soc !== null && soc < 15, col = low ? AMBER : EV_GREEN;
            T.battery(sf, x, y + (BT.iconY - 662), BT.iconW, BT.iconH, soc === null ? -1 : soc / 100, WHITE, col);
            const tx = x + (BT.text - BT.x), st = soc === null ? '--' : String(soc);
            const wn = T.measure(st, 'dc_big') + 3 + T.measure('%', 'dc_small');
            this._numUnit(sf, tx, y + 4, wn, st, '%', 'dc_big', 'dc_small', low ? AMBER : WHITE, 'left', 3);
            // the electric range after it, only when it fits before BMW's strip (a full 100 % leaves no room)
            const we = T.measure(er, 'dc_big') + 3 + T.measure(eu, 'dc_small');
            if (wn + 8 + we <= BT.w) this._numUnit(sf, tx + wn + 8, y + 4, we, er, eu, 'dc_big', 'dc_small', WHITE, 'left', 3);
        });

        // the fuel bar and the tyres: 0 no reading, 1 fine, 2 under the warning pressure
        const lows = this._tyreLows(s);
        const ty = s.tyres.map((v, i) => (!isNum(v) ? 0 : v < lows[i] ? 2 : 1));
        this._uniform('bottom', 'u_fuel', [isNum(s.fuel) ? q(s.fuel) : -1, 0, 0, 0]);
        this._uniform('bottom', 'u_ty', ty);
    }

    /**
     * A plug-in hybrid in Electric mode: the gauges show the hybrid view (charge, electric range) and go back to the view
     * they had when the mode ends, unless the driver picked another with the BC button in the meantime.
     */
    _autoHybrid(s) {
        const electric = this.data.phev() && DcData.isElectric(s.mode);
        if (electric === !!this.electric) return;
        this.electric = electric;
        const hv = VIEWS.findIndex((v) => v.hybrid);
        if (electric) {
            this.viewBefore = this.view; this.bcInElectric = false;
            if (this.view !== hv) { this.view = hv; this.log.info('gauges: hybrid (Electric mode)'); }
        } else if (!this.bcInElectric && this.view === hv && isNum(this.viewBefore)) {
            this.view = this.viewBefore;
            this.log.info('gauges: ' + VIEWS[this.view].name + ' (Electric mode ended)');
        }
        this._wants();
    }

    /* ---------------------------------------------------------------- the map */

    _mapWanted() { return this.settings.get('mapInTheme') === true; }
    _mapUp() { return !!(this.waze.up && this._mapWanted()); }

    /**
     * Host Waze's map in the left window while the setting is on (the window's box as the rect, and the part of the
     * 1088x480 map of the window's shape that puts the map's centre, the car's arrow, at MAP.aim); a hidden host while it
     * is off, so Waze sends no frames while we cover the cluster. Sent again by the client after every reconnect.
     */
    _mapState() {
        if (!this.started) return;
        const want = this._mapWanted();
        this.waze.want(want);
        const M = G.MAP, MW = 1088, MH = 480;
        let m;
        if (want) {
            const ax = M.aim[0], ay = M.aim[1], asp = M.w / M.h;
            const sw = Math.min(MW / 2 / Math.max(ax, 1 - ax), MH / 2 / Math.max(ay, 1 - ay) * asp), sh = sw / asp;
            m = { x: M.x, y: M.y, w: M.w, h: M.h, src_x: MW / 2 - ax * sw, src_y: MH / 2 - ay * sh, src_w: sw, src_h: sh };
        } else {
            m = { x: 0, y: 0, w: 64, h: 64, shown: 0, hide: true };
        }
        const key = JSON.stringify(m);
        if (key !== this.mapKey) {
            if (this.mapKey) this.cr.unhost('panel', 'map');
            this.mapKey = key;
            this.cr.host('panel', 'map', m);
            this.log.info(want ? 'map: hosting Waze\'s map at ' + [M.x, M.y, M.w, M.h].join(',') : 'map: Waze\'s map hidden while the theme covers the cluster');
        }
        this._uniform('plate', 'u_map', [this._mapUp() ? 1 : 0, 0, 0, 0]);
        this.slots['left:np'] = null;          // now playing comes or goes with the map
        this.slots['left:npbar'] = null;
    }

    _setting(key) {
        if (key === 'mapInTheme') this._mapState();
        if (key === 'redline') this.data.car.setRedline(this.settings.get('redline'));
        if (key === 'autoStart') return;
        // units and warnings change text: draw every slot again on the next tick
        Object.keys(this.slots).forEach((k) => { if (!/^top:|flag|Icon|sep|:E$|:F$/.test(k)) this.slots[k] = null; });
        this._tick();
    }

    /** For the center screen: what is up and why not. */
    status() {
        const shown = this.layers ? Object.keys(this.layers).filter((k) => this.layerStates[this.layers[k]] === 'shown').length : 0;
        const total = this.layers ? Object.keys(this.layers).length : 0;
        const s = this.data.snapshot();
        return {
            cluster: !this.cr.ready ? 'Waiting for cluster-render' : !this.layers ? 'Waiting (vehicle state ' + this.data.vstate.text() + ')'
                : shown === total ? 'Drawing on the cluster (' + total + ' layers)' : 'Drawing: ' + shown + ' of ' + total + ' layers shown',
            map: this.waze.info().text,
            data: s.demo ? 'Demo data (no car signals yet)' : 'Live car data',
            view: 'Gauges: ' + this.viewName() + ' (BC button or Next gauges to change)',
            mode: s.mode || '--',
            tyres: this._tyreText(s),
        };
    }

    /** The red line in use, for the center screen: the car's targets, the fallback, or the setting. */
    _tyreText(s) {
        const P = this._us('pressure'), u = P ? ' psi' : ' bar', f = (v) => this._press(v).toFixed(P ? 0 : 1);
        if (this.settings.get('tyreLow') !== 'car') return 'Red under ' + f(this._tyreLows(s)[0]) + u + ' (setting)';
        const t = s.tyreTargets;
        if (!t.some(isNum)) return 'Car has sent no target yet: red under ' + f(TYRE_FALLBACK) + u;
        const front = isNum(t[0]) ? f(t[0]) : '--', rear = isNum(t[2]) ? f(t[2]) : '--';
        return 'Car targets ' + front + u + ' front, ' + rear + u + ' rear' + (s.demo ? ' (demo)' : '');
    }
}

/** A 0..1 reading rounded to 1/200, so a tiny wobble sends no uniform; negatives (no reading) stay -1. */
function q(v) { return v < 0 ? -1 : Math.round(v * 200) / 200; }
function clock(sec) { const t = Math.max(0, Math.floor(sec || 0)); return Math.floor(t / 60) + ':' + ('0' + (t % 60)).slice(-2); }

module.exports = DcCluster;
