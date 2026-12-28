'use strict';
/**
 * DC's readings: everything the theme shows, in one place, in SI units (km/h, °C, bar, km, litres), with null for
 * "no reading". dc_cluster.js converts for display and decides what is drawn.
 *
 * Sources (the app's app.json "signals" lists each interface):
 *   - the kit's Car (kit/car.js): revs, speed, coolant and oil temperature, the gear and selector, a manual's gear from the
 *     cluster; its demo drive while no car answers (setting "Demo data");
 *   - KombiIF statusRangeTankStatus: fuel litres (255 none) and range km (4095 none);
 *   - TPMS statusTyrePressure, polled every 10 s (the car never notifies it): 0.1 x the car's own pressure unit, read with
 *     Vehicle statusNewCurrentUnitsStatusExt (a car set to psi sends 32 psi as 320);
 *   - TPMS statusTargetTyrePressure, polled with it: the target pressures iDrive's tyre pressure menu shows, in the same unit
 *     (as BMW's own x_call app reads them);
 *   - EnvironmentalInformation ExteriorTemperature: raw x 0.5 - 40 °C, 255 none;
 *   - FES statusSwitchDriveDynamicSport2.displayBoostPressure (0.01 bar, 255 none) and statusFESVehicleDynamicSwitchHMI
 *     (the drive mode); MDrive for M cars, whose FES stays on Comfort (their mode comes from M Setup's engine mode);
 *   - HmiMediaState (front screen, instance HMI_CID) and the phone's own MediaPlayer (CarPlayMedia): now playing, put together
 *     by dc_media.js; its album cover comes from the head unit's files (dc_cover.js);
 *   - de.bmw.body.Light: the BC button on the left stalk (shared/bc_button.js);
 *   - VehicleCondition: the switch-off guard (shared/vehicle_state.js);
 *   - de.bmw.dass.TrafficSignRecognition: the speed limit the car's own Speed Limit Info shows (dc_sign.js);
 *   - FES statusActualValueTorque2: the engine's torque at the crankshaft (kit/car.js 'torque'); the electric motor's comes on top
 *     (driveOf below);
 *   - DisplayDataServer functionalLibraryData (the record BMW's HUD and cluster draw from, sent with the HUD off too): the
 *     cruise control or speed limiter (cruiseOf below), beside the cluster's gear kit/car.js reads from it;
 *   - over the head unit's read-only diagnostic link (kit/readonly-diag.js, reads only): boost from the engine unit when the
 *     sport display sends none, oil pressure (app.json config.dme.oilP candidates), the fuel level as a percentage (OBD 2F),
 *     a plug-in hybrid's battery charge (SME 0x07, DDBC), and while the torque and power gauges
 *     are up the electric motor's own torque and speed (EME 0x1A, DEA7) or, without them, the battery's voltage and current
 *     (DD68, DD69).
 *     Each is asked only while the theme shows it.
 * The electric range: the charge times the km per % learnt from this car's own driving with the engine off, Electric or Hybrid mode (evrange3.json).
 * A reading whose provider has gone is no reading (kit/car.js: "$gone" below). Ages are measured with a clock that only goes
 * forward (kit/clock.js): the head unit's own can be set back.
 *
 * Plain Node 8 (the car's 8.16.2): no object spread, no optional chaining.
 */
const fs = require('fs');
const path = require('path');
const Car = require('./kit/car');
const { mono } = require('./kit/clock');
const { BcButton, LIGHT_IF } = require('./bc_button');
const VehicleState = require('./vehicle_state');
const { LimitSign, IFACE: LIMIT_IF, EVENT: LIMIT_EVENT } = require('./dc_sign');
const { Media } = require('./dc_media');
const { Covers } = require('./dc_cover');

const isNum = (v) => typeof v === 'number' && isFinite(v);
const CORNERS = ['FL', 'FR', 'RL', 'RR'];
const PRESS_UNITS = { 1: 'BAR', 2: 'KPA', 3: 'PSI' }, TEMP_UNITS = { 1: 'C', 2: 'F' };
// the names from BMW's own apps; the numbers follow the other units' order (not seen on a car yet)
const SPEED_UNITS = { 1: 'KILOMETER', 2: 'MEILEN' };
const PRESS_TO_BAR = { BAR: 1, KPA: 0.01, PSI: 1 / 14.5038 };
const unitName = (map, v) => map[v] || (Object.keys(map).map((k) => map[k]).indexOf(v) >= 0 ? v : null);
const MEDIA_IF = 'de.bmw.infotainment.hmi.hmimediastate.HmiMediaState';
const PLAYER_IF = 'de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer';
const TPMS_IF = 'de.bmw.infotainment.vehicle.TPMS';
const DDS_IF = 'de.bmw.infotainment.displaydataserver.DisplayDataServer';

const FRESH_MS = 3000;                                    // a boost reading older than this is not used
const FES_QUIET_MS = 2000;                                // the sport display's boost quiet this long: the engine unit is asked
const CRUISE_REREAD_MS = 2000, CRUISE_STALE_MS = 5000;    // the display record while driving: quiet this long, read again; then no reading
const HV_SOC = { ecu: 0x07, did: 'DDBC', bytes: 2, at: 0, factor: 0.1, offset: 0, min: 0, max: 100, timeoutMs: 1000 };
/* The battery's voltage and current: BMW's HV_SPANNUNG_BERECHNET and HV_STROM (OVMS's BMW i3 module, and the eDrive app on an
 * X5 45e): 1/100 V, and 1/100 A signed, negative while the battery gives power. */
const HV_VOLT = { ecu: 0x07, did: 'DD68', bytes: 2, at: 0, factor: 0.01, offset: 0, min: 100, max: 500, timeoutMs: 500 };
const HV_AMP = { ecu: 0x07, did: 'DD69', bytes: 4, at: 0, factor: 0.01, offset: 0, signed: true, min: -600, max: 600, timeoutMs: 500 };
/* The electric motor's own unit: BMW's AE_ELEKTRISCHE_MASCHINE, as OVMS decodes it on the i3: speed (x 0.5 - 5000 rpm), torque
 * now (signed, x 0.5 Nm), torque asked for, mode. Not seen on a 330e yet: checked against the battery's power (_motorCheck). */
const MOTOR = { ecu: 0x1A, did: 0xDEA7, timeoutMs: 500 };
const HVP_EVERY_MS = 250, HVP_RETRY_MS = 30000, HVP_STALE_MS = 2500, VOLT_EVERY_MS = 5000, MOTOR_RETRY_MS = 60000, CHECK_EVERY_MS = 5000,
    HVP_AGAIN_MS = 5000, CHECK_MIN_KW = 20;
const FUEL_OBD = { obd: '2F', bytes: 1, at: 0, factor: 100 / 255, offset: 0, min: 0, max: 100, timeoutMs: 1000 };
const HV_EVERY_MS = 5000, HV_PROBE_MS = 60000, HV_STALE_MS = 20000;
const FUEL_EVERY_MS = 10000, FUEL_RETRY_MS = 300000, FUEL_STALE_MS = 60000;
const OILP_EVERY_MS = 500, OILP_RETRY_MS = 30000, OILP_STALE_MS = 10000;
// the electric range starts at about 35 km (22 mi) on a full charge, what a 330e's 12 kWh battery gives in real driving (its
// owner, Dec 28 2026), and moves to the km per % learnt from this car's own electric driving (_evLearn) as that adds up: the
// start counts as EV_START_PCT % already driven. Kept within 20..49.9 km (12..31 mi) on a full charge: 31 mi is the most this
// car ever does (its owner)
const EV_KM_PER_PCT = 0.354, EV_START_PCT = 20, EV_KEEP_KM = 150, EV_MIN_KM_PER_PCT = 0.2, EV_MAX_KM_PER_PCT = 0.499;
// a 330e's motion as battery charge: % per (km/h)^2, 0.5 x 1950 kg, about 65 % of it from and to the battery, 0.104 kWh per %
const EV_MOTION = 0.000131;
const EV_PAIR_MS = 15000, EV_STOP_MS = 180000;            // the longest gap between two readings; the longest stop that is still driving
const EV_JUMP_PCT = 3;                                    // more than this between two readings is the battery's estimate jumping, not driving (80 kW for 5 s is 1 %)
const EV_LOW_PCT = 2, EV_HIGH_PCT = 99.5;                 // outside these the shown charge can stand still while the real one doesn't

/**
 * FES's drive mode (names or wire numbers) as what the badge says, or null for none or a value not known. The 330e's
 * eDrive modes come as 15..22 and 28; the badge's first word is the mode, the rest its qualifier in smaller type:
 *   17 HYBRID (standard)  18 HYBRID ECO PRO  20 ELECTRIC (standard)  21 ELECTRIC INDIVIDUAL
 *   15 SPORT (standard)   16 SPORT INDIVIDUAL  28 XTRABOOST  22 BATTERY CONTROL
 * 23 (Sport+ on other plug-ins) reads as XTRABOOST too: the 330e has no Sport+, and XtraBoost is its step past Sport.
 * Other cars' codes (1..10: Sport, Comfort, Eco Pro, Adaptive) keep their own names.
 */
const MODE_NAMES = {
    1: 'SPORT_DYNAMIC', 2: 'SPORT_EXPERT', 3: 'SPORT_INDIVIDUAL', 4: 'COMFORT', 5: 'COMFORT_PLUS', 6: 'COMFORT_INDIVIDUAL',
    7: 'ECO_PRO_EFFICIENT', 8: 'ECO_PRO_PLUS', 9: 'ECO_PRO_INDIVIDUAL', 10: 'ADAPTIVE',
    15: 'PHEV_SPORT_STANDARD', 16: 'PHEV_SPORT_INDIVIDUAL', 17: 'PHEV_HYBRID_STANDARD', 18: 'PHEV_HYBRID_ECO',
    19: 'PHEV_HYBRID_COMFORT', 20: 'PHEV_ELECTRIC_STANDARD', 21: 'PHEV_ELECTRIC_INDIVIDUAL', 22: 'PHEV_BATTERYCONTROL',
    23: 'PHEV_SPORT_PLUS', 28: 'BOOST',
};
function modeLabel(raw) {
    const v = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
    let u = typeof v === 'number' ? MODE_NAMES[v] : typeof v === 'string' ? v.trim().toUpperCase() : null;
    if (!u) return null;
    const phev = /^PHEV_/.test(u);
    u = u.replace(/^PHEV_/, '');
    const plus = /PLUS|EXPERT/.test(u), ind = /INDIVIDUAL/.test(u);
    if (u === 'BOOST' || /XTRA/.test(u) || (phev && u === 'SPORT_PLUS')) return 'XTRABOOST';
    if (u.indexOf('SPORT') === 0) return plus ? 'SPORT+' : ind ? 'SPORT INDIVIDUAL' : 'SPORT';
    if (u.indexOf('HYBRID') === 0) return /ECO/.test(u) ? 'HYBRID ECO PRO' : 'HYBRID';
    if (u.indexOf('ELECTRIC') === 0) return ind ? 'ELECTRIC INDIVIDUAL' : 'ELECTRIC';
    if (u.indexOf('BATTERY') === 0) return 'BATTERY CONTROL';
    if (u.indexOf('ECO') === 0 || u.indexOf('EFFICIEN') === 0) return plus ? 'ECO PRO+' : 'ECO PRO';
    if (u.indexOf('COMFORT') === 0) return plus ? 'COMFORT+' : 'COMFORT';
    if (u.indexOf('ADAPTIVE') === 0) return 'ADAPTIVE';
    return null;
}
/** Electric and Electric individual: the modes with the engine kept off. */
const isElectric = (m) => typeof m === 'string' && m.indexOf('ELECTRIC') === 0;
/** M cars: MDrive controlDisplayMSystems.controlDisplayEngineMode (1 Efficient, 2 Sport, 3 Sport+; name or number). */
function mModeLabel(v) {
    let n = v && typeof v === 'object' ? v.controlDisplayEngineMode : v;
    if (typeof n === 'string') n = /^\d+$/.test(n.trim()) ? Number(n.trim()) : { KOMFORT: 1, SPORT: 2, SPORT_PLUS: 3 }[n.trim().toUpperCase()];
    return n === 1 ? 'EFFICIENT' : n === 2 ? 'SPORT' : n === 3 ? 'SPORT+' : null;
}
const PROGRAMS = { S_MINUS_PROGRAMM: 'S', M_MINUS_PROGRAMM: 'M', 1: 'S', 2: 'M' };

/*
 * Cruise control and the speed limiter, from DisplayDataServer functionalLibraryData (other owners' cars, Nov-Dec 2026:
 * an X3, an F30, G20s; names or wire numbers):
 *   cruiseCtrlSpeedHUD  the set speed in the car's display unit (km/h or mph, as the car's own cluster), 65535 none
 *   ldmSym              which system: LDM_SYM_DCC 1 / _DCC_ASSIST 2 (cruise control), _ACC 3 / _ACC_ASSIST 4 / _ACC_AUTO 5
 *                       (active cruise control), _SLD 7 .. _SLD_AUTO_FLASH_OFF 12 (the speed limiter; FLASH_OFF: set
 *                       speed passed), _ASSIST 35..37 and LDM_ASSIST_PLUS 67..69 (Driving Assistant: ACC), NONE 0
 *   ldmSymColor         LDM_ACTIVE (green on BMW's cluster), LDM_STANDBY (grey: on, not engaged), LDM_UEBERTRETEN
 *                       (overridden with the pedal), LDM_CRITICAL, LDM_BRAKE_ONLY, LDM_OFF
 *   activeCruiseControl.accBarsHUD  the following distance, 1..4 bars
 */
const LDM_SYM_NUM = { LDM_SYM_NONE: 0, LDM_SYM_DCC: 1, LDM_SYM_DCC_ASSIST: 2, LDM_SYM_ACC: 3, LDM_SYM_ACC_ASSIST: 4, LDM_SYM_ACC_AUTO: 5,
    LDM_SYM_HDC: 6, LDM_SYM_SLD: 7, LDM_SYM_SLD_ASSIST: 8, LDM_SYM_SLD_AUTO: 9, LDM_SYM_SLD_FLASH_OFF: 10, LDM_SYM_SLD_ASSIST_FLASH_OFF: 11,
    LDM_SYM_SLD_AUTO_FLASH_OFF: 12, LDM_SYM_EDP: 13, LDM_SYM_STA: 16, LDM_SYM_ASSIST: 35, LDM_SYM_ASSIST_ASSIST: 36, LDM_SYM_ASSIST_AUTO: 37,
    LDM_ASSIST_PLUS: 67, LDM_ASSIST_PLUS_ASSIST: 68, LDM_ASSIST_PLUS_AUTO: 69 };
const LDM_COLOURS = ['LDM_OFF', 'LDM_ACTIVE', 'LDM_UEBERTRETEN', 'LDM_STANDBY', 'LDM_CRITICAL', 'LDM_BRAKE_ONLY'];     // by number
const LDM_LOOK = { LDM_ACTIVE: 'active', LDM_STANDBY: 'standby', LDM_BRAKE_ONLY: 'standby', LDM_UEBERTRETEN: 'override', LDM_PASSOVER: 'override',
    LDM_CRITICAL: 'critical' };
const CRUISE_NONE = 65535;
/** functionalLibraryData -> { kind: 'cruise' | 'acc' | 'limiter', look: 'active' | 'standby' | 'override' | 'critical', set, bars } or
 *  null (nothing on). Pure. */
function cruiseOf(r) {
    if (!r || typeof r !== 'object') return null;
    const symRaw = r.ldmSym, sym = typeof symRaw === 'number' ? symRaw : LDM_SYM_NUM[String(symRaw)];
    const kind = sym === 1 || sym === 2 ? 'cruise' : (sym >= 3 && sym <= 5) || (sym >= 35 && sym <= 37) || (sym >= 67 && sym <= 69) ? 'acc'
        : sym >= 7 && sym <= 12 ? 'limiter' : null;
    const col = typeof r.ldmSymColor === 'number' ? LDM_COLOURS[r.ldmSymColor] : String(r.ldmSymColor);
    const look = LDM_LOOK[col] || null;
    if (!kind || !look) return null;
    const sp = Number(r.cruiseCtrlSpeedHUD);
    const set = isFinite(sp) && sp !== CRUISE_NONE && sp > 0 && sp < 400 ? Math.round(sp) : null;
    const acc = r.activeCruiseControl || {}, bars = Number(acc.accBarsHUD);
    return { kind, look: sym >= 10 && sym <= 12 && look === 'active' ? 'override' : look, set, bars: kind === 'acc' && bars > 0 && bars <= 4 ? Math.round(bars) : 0 };
}

/**
 * The electric motor's unit's reply to DEA7 -> { nm, rpm, kw } or null (refused, too short, out of a motor's range). nm and
 * kw: + while the motor drives the car, whichever way round it counts its turns; - while it recuperates or charges. Pure.
 */
function motorOf(u) {
    if (!u || u[0] !== 0x62 || ((u[1] << 8) | u[2]) !== MOTOR.did || u.length < 7) return null;
    const rpm = ((u[3] << 8) | u[4]) * 0.5 - 5000, raw = (u[5] << 8) | u[6], nm = (raw >= 0x8000 ? raw - 0x10000 : raw) * 0.5;
    if (rpm <= -4999 || rpm > 10000 || Math.abs(nm) > 500) return null;         // all zeros, FFFF: no reading
    return { nm: rpm < -10 ? -nm : nm, rpm: Math.abs(rpm), kw: nm * rpm / 9549 };
}

/**
 * The car's torque (Nm, at the gearbox's input, where the 330e's engine and motor both turn) and power (kW) now: the engine's
 * plus what the electric motor adds. { nm, kw }, each null when unknown. Pure.
 * r: { torque (the engine's, Nm), rpm, speed (km/h), hybrid,
 *      motor   { nm, kw } from the motor's own unit (motorOf), null when it doesn't answer; then an estimate from
 *      battKw  the battery's power (+ giving, null unknown): less the car's own consumers (auxKw), times the motor's and its
 *              electronics' efficiency (eff); standing still the battery only feeds the consumers;
 *      kRpm    revs per km/h in the gear engaged (null unknown), for the motor's speed while the engine is off }
 * While the motor recuperates or charges it adds nothing: 0 then, never a minus. A hybrid driving with its engine off and
 * nothing known of its motor gives null: 0 would be wrong.
 */
function driveOf(r, cfg) {
    const c = cfg || {}, aux = isNum(c.auxKw) ? c.auxKw : 0.5, eff = isNum(c.eff) ? c.eff : 0.9, maxNm = isNum(c.maxNm) ? c.maxNm : 265;
    const off = isNum(r.rpm) && r.rpm < 300, known = isNum(r.torque) && isNum(r.rpm);
    const eNm = off ? 0 : known ? Math.max(0, r.torque) : null, eKw = off ? 0 : known ? eNm * r.rpm / 9549 : null;
    let mNm = 0, mKw = 0;
    if (r.hybrid && r.motor) { mNm = Math.max(0, r.motor.nm); mKw = Math.max(0, r.motor.kw); }
    else if (r.hybrid && isNum(r.battKw)) {
        mKw = r.speed >= 1 ? Math.max(0, (r.battKw - aux) * eff) : 0;
        const turns = off ? (isNum(r.kRpm) ? r.kRpm * r.speed : 0) : r.rpm;
        mNm = mKw === 0 ? 0 : turns > 0 ? Math.min(maxNm, mKw * 9549 / turns) : null;
    } else if (r.hybrid && off && r.speed >= 1) { mNm = null; mKw = null; }
    const add = (a, b) => (a === null || b === null ? null : a + b);
    return { nm: add(eNm, mNm), kw: add(eKw, mKw) };
}

class DcData {
    /** ctx: the kit's (log, settings, signals, spec, dataDir). onBc(): the BC button was pressed. onState(): the switch-off
     *  guard changed (hold / drop). */
    constructor(ctx, hooks) {
        this.ctx = ctx;
        this.log = ctx.log;
        this.cfg = (ctx.spec && ctx.spec.config) || {};
        this.hooks = hooks || {};
        this.fuelL = null; this.rangeKm = null; this.fuelPct = null; this.fuelPctAt = 0;
        this.tyreRaw = {}; this.tyreTargetRaw = {}; this.carUnits = { press: null, temp: null, speed: null, psiSeen: false };
        this.ambient = null;
        this.boostFes = null; this.boostFesAt = -1e9; this.boostDme = null; this.boostDmeAt = -1e9;
        this.oilP = null; this.oilPAt = 0;
        this.hvSoc = null; this.hvSocAt = 0; this.hvSeen = false;
        this.hvVolt = null; this.battKw = null; this.battKwAt = 0; this.motorLogAt = 0; this.motorLogged = 0;
        this.motor = null; this.motorAt = 0; this.motorBad = false; this.motorOff = 0;
        this.mode = null; this.fesWorks = false; this.mDrive = false; this.modeRaw = null;
        this.program = null;
        this.covers = new Covers(this.log);
        this.media = new Media(this.log, (song) => this.covers.set(song));
        this.playerWas = false;
        this.cruise = null; this.cruiseAt = 0; this.cruiseRawLogged = 0;
        this.wants = { boost: false, oilP: false, power: false };   // what the theme shows now (dc_cluster.js sets it)
        // evrange3.json: what 1.1.x (evrange.json) and 1.2 (evrange2.json) learnt was too far (see _evLearn), so it is not read
        this.evFile = path.join(ctx.dataDir || '.', 'evrange3.json');
        this.ev = { km: EV_KM_PER_PCT * EV_START_PCT, pct: EV_START_PCT };
        try { const e = JSON.parse(fs.readFileSync(this.evFile, 'utf8')); if (e.km > 0 && e.pct > 0 && isNum(e.km) && isNum(e.pct)) this.ev = { km: e.km, pct: e.pct }; } catch (e) { /* none yet */ }
        this.evLast = null; this.evRan = false; this.evMovedAt = -1e9;

        this.limit = new LimitSign(this.log);
        this.bc = new BcButton(() => { if (this.hooks.onBc) this.hooks.onBc(); });
        this.vstate = new VehicleState(this.log, () => { if (this.hooks.onState) this.hooks.onState(); });

        // asked for first: signals are set up one after another, and nothing is drawn before this one (or 3 s) is there
        const VC = 'de.bmw.infrastructure.VehicleCondition';
        Promise.resolve(ctx.signals.watch(VC, '1', { VehicleCondition: (v) => this.vstate.feed(v) }, this.log)).then((r) => {
            this.log.info('signal VehicleCondition' + (r && r.error ? ' error: ' + r.error : ' subscribed'));
            if (r && r.error) this.vstate.absent();
        }).catch((e) => { this.log.warn('signal VehicleCondition: ' + e); this.vstate.absent(); });

        const extra = {
            'de.bmw.infotainment.KombiIF': {
                $gone: () => { this.fuelL = null; this.rangeKm = null; },
                statusRangeTankStatus: (v) => {
                    const fl = v && v.fluidLevelFuelTank, r = v && v.range;
                    this.fuelL = isNum(fl) && fl >= 0 && fl < 255 ? fl : null;
                    this.rangeKm = isNum(r) && r >= 0 && r < 4095 ? r : null;
                },
            },
            [TPMS_IF]: {
                $pollMs: 10000,
                $gone: () => { this.tyreRaw = {}; },
                statusTyrePressure: (v) => { CORNERS.forEach((k) => { this.tyreRaw[k] = v && v['actualValuePressureTyre' + k + 'H']; }); },
                statusTargetTyrePressure: (v) => this._tyreTargets(v),
            },
            'de.bmw.infotainment.vehicle.Vehicle': {
                statusNewCurrentUnitsStatusExt: (v) => {
                    const press = unitName(PRESS_UNITS, v && v.unitOfMeasurementAirPressure), temp = unitName(TEMP_UNITS, v && v.unitOfMeasurementTemperature),
                        speed = unitName(SPEED_UNITS, v && v.unitOfMeasurementSpeedometerDigital);
                    if (press === this.carUnits.press && temp === this.carUnits.temp && speed === this.carUnits.speed) return;
                    this.carUnits.press = press; this.carUnits.temp = temp; this.carUnits.speed = speed;
                    this.log.info('car units: pressure ' + (press || '?') + ', temperature ' + (temp || '?') + ', speed ' + (speed || '? (' + (v && v.unitOfMeasurementSpeedometerDigital) + ')'));
                },
            },
            'de.bmw.infotainment.misc.MDrive': {
                controlDisplayMSystems: (v) => {
                    const m = mModeLabel(v);
                    if (!m || this.fesWorks) return;
                    if (!this.mDrive) this.log.info('drive mode: from M Drive (M Setup\'s engine mode)');
                    this.mDrive = true;
                    this.mode = m;
                },
                dataDisplayGearbox: (v) => { this.program = PROGRAMS[v && v.displayProgramGearbox] || null; },
            },
            'de.bmw.infrastructure.EnvironmentalInformation': {
                $gone: () => { this.ambient = null; },
                ExteriorTemperature: (v) => { const t = v && v.temperatureExterior; this.ambient = isNum(t) && t !== 255 ? t * 0.5 - 40 : null; },
            },
            'de.bmw.infotainment.drivingexcitement.FES': {
                $gone: () => { this.boostFes = null; },
                statusSwitchDriveDynamicSport2: (v) => {
                    const raw = v && v.displayBoostPressure;
                    if (raw === undefined) return;
                    this.boostFes = isNum(raw) && raw !== 255 ? raw * 0.01 : null; this.boostFesAt = mono();
                },
                statusFESVehicleDynamicSwitchHMI: (v) => {
                    const raw = v && v.actualValueModeDrivingExperience, m = modeLabel(raw);
                    if (!m) {
                        const t = String(JSON.stringify(raw)).slice(0, 60);
                        if (t !== this.modeRaw) { this.modeRaw = t; this.log.info('drive mode not recognised: ' + t); }
                        return;
                    }
                    const t = String(JSON.stringify(raw)).slice(0, 60);
                    if (t !== this.modeRaw) { this.modeRaw = t; this.log.info('drive mode: ' + m + ' (code ' + t + ')'); }
                    if (m.indexOf('COMFORT') !== 0) this.fesWorks = true;   // not an M car whose FES is stuck on Comfort
                    if (this.mDrive && !this.fesWorks) return;
                    this.mode = m;
                },
            },
        };
        extra[DDS_IF] = { functionalLibraryData: (v) => this._cruise(v), $gone: () => { this.cruise = null; } };
        extra[LIMIT_IF] = {};
        extra[LIMIT_IF][LIMIT_EVENT] = (v) => this.limit.feed(v);
        extra[LIGHT_IF] = { IndicatorSteeringColumn: (v) => this.bc.value(v), IndicatorSteeringColumnComplete: (v) => this.bc.value(v) };
        // now playing: added last, so the one-at-a-time SOME/IP setup reaches every vehicle signal before it
        extra[MEDIA_IF] = {
            $instance: 'HMI_CID',
            playerMetadata: (v) => this.media.feed('meta', v),
            mainMenuMetadata: (v) => this.media.feed('menu', v),
            trackProgress: (v) => this.media.feed('progress', v),
        };
        // the phone's player over CarPlay: the song's title (the lines above name only artist and album), playing or paused
        extra[PLAYER_IF] = {
            $instance: 'CarPlayMedia',
            currentItemMetadata: (v) => this.media.feed('item', v),
            playerState: (v) => this.media.feed('state', v),
            currentItemTime: (v) => this.media.feed('time', v),
        };
        this.car = new Car(ctx, ['rpm', 'speed', 'temps', 'gear', 'clusterGear', 'torque'], extra);
        this.car.setRedline(ctx.settings.get('redline') || 7000);
        this.car.onSample((d) => { if (d.rpm >= 300) this.evRan = true; }, () => { this.evLast = null; });
    }

    start() { this._startDiag(); this.covers.start(); }

    stop() {
        clearInterval(this.diagTimer);
        this.covers.stop();
        this.vstate.stop();
    }

    demo() { return !!this.car.data().demo; }

    /** When the car last said that it runs (revs over idle's least, or rolling; mono ms), or null: for the switch-off guard. */
    ranAt() {
        const L = this.car.live, at = this.car.at;
        const rpm = L.rpm > 400 && isNum(at.rpm) ? at.rpm : null, speed = L.speed > 3 && isNum(at.speed) ? at.speed : null;
        return rpm === null ? speed : speed === null ? rpm : Math.max(rpm, speed);
    }

    /** Setting "phev" (a 330e and other plug-in hybrids): the battery is there from the start, read all the time. */
    phev() { return this.ctx.settings.get('phev') !== false; }

    /** The live snapshot. Every number SI (km/h, °C, bar, km, litres), null when there is no reading. */
    snapshot() {
        const d = this.car.data(), demo = !!d.demo, now = mono();
        const t = now / 1000;
        const s = {
            demo,
            rpm: isNum(d.rpm) ? d.rpm : null,
            speed: isNum(d.speed) ? d.speed : null,
            coolant: isNum(d.coolant) ? d.coolant : null,
            oil: isNum(d.oil) ? d.oil : null,
            gear: this._gear(d),
            boost: this._boost(),
            oilP: isNum(this.oilP) && now - this.oilPAt < OILP_STALE_MS ? this.oilP : null,
            hvSoc: isNum(this.hvSoc) && now - this.hvSocAt < HV_STALE_MS ? this.hvSoc : null,
            rangeKm: this.rangeKm,
            fuel: this._fuel(),
            tyres: CORNERS.map((k) => this._tyreBar(this.tyreRaw[k])),
            tyreTargets: CORNERS.map((k) => this._tyreBar(this.tyreTargetRaw[k])),
            ambient: this.ambient,
            mode: this.mode,
            media: this._nowPlaying(),                   // null while nothing plays, or it is paused
            torque: isNum(d.torque) ? d.torque : null,
            battKw: isNum(this.battKw) && now - this.battKwAt < HVP_STALE_MS ? this.battKw : null,
            motor: this.motor && !this.motorBad && now - this.motorAt < HVP_STALE_MS ? this.motor : null,
            cruise: this._cruiseNow(d.speed, now),
            carSpeedUnit: this.carUnits.speed === 'MEILEN' ? 'mph' : this.carUnits.speed === 'KILOMETER' ? 'km/h' : null,   // the cruise set speed's
            hybrid: this.hvSeen || this.phev(),
            limit: this.limit.now(),
        };
        if (demo) {
            // the kit's demo drive has revs, speed, temperatures and the gear: steady made-up values for the rest
            if (s.boost === null) s.boost = isNum(d.rpm) ? Math.max(0, Math.min(1.25, (d.rpm - 1800) / 4200 * 1.25)) * (d.torque > 200 ? 1 : 0.2) : 0;
            if (s.oilP === null) s.oilP = isNum(d.rpm) ? 1.6 + Math.min(1, d.rpm / 6000) * 3.2 : 2;
            if (s.hvSoc === null) s.hvSoc = 64;
            if (s.rangeKm === null) s.rangeKm = 420;
            if (s.fuel === null) s.fuel = 0.62;
            s.tyres = s.tyres.map((p, i) => (p === null ? [2.4, 2.4, 2.6, 1.7][i] : p));
            s.tyreTargets = s.tyreTargets.map((p, i) => (p === null ? [2.3, 2.3, 2.5, 2.5][i] : p));   // made up, for the demo
            if (s.ambient === null) s.ambient = 7;
            if (s.mode === null) s.mode = Math.floor(t / 20) % 3 === 0 ? 'HYBRID' : 'SPORT';
            if (!s.media) s.media = { title: 'Midnight Drive', artist: 'The Night Shift', album: 'Neon Roads', elapsed: (t % 214), total: 214 };
            if (s.torque === null) s.torque = isNum(d.rpm) ? Math.max(0, Math.min(300, 60 + (d.rpm - 1000) / 18)) : 0;
            if (s.battKw === null) s.battKw = !isNum(d.rpm) ? 0 : d.rpm < 300 ? 25 : d.torque > 200 ? 40 : 3;
            if (!s.cruise) s.cruise = Math.floor(t / 30) % 2 === 0 ? { kind: 'acc', look: 'active', set: 70, bars: 3 } : { kind: 'limiter', look: 'standby', set: 50, bars: 0 };
            s.hybrid = true;
            if (!s.limit) s.limit = this.ctx.settings.get('units') === 'metric' ? { shown: 80, unit: 'kmh' } : { shown: 45, unit: 'mph' };
        }
        // a plug-in hybrid driving on its battery: the engine stopped (0 revs, not just no reading) while the car is ready or rolling
        const ready = this.vstate.state === 10;
        s.eDrive = this.phev() && isNum(s.rpm) && s.rpm < 300 && (ready || s.speed > 0.5 || (demo && isElectric(s.mode)));
        s.evRangeKm = isNum(s.hvSoc) ? s.hvSoc * this._kmPerPct() : null;
        // the engine's and the electric motor's torque and power together (Nm; kW, 1 kW = 1.341 hp)
        const all = driveOf({ torque: s.torque, rpm: s.rpm, speed: s.speed, motor: s.motor, battKw: s.battKw, kRpm: this._kRpm(d.gear), hybrid: this.phev() }, this.cfg.motor);
        s.driveNm = all.nm; s.powerKw = all.kw;
        return s;
    }

    /** The gear as the big box shows it: P, R, N, the gear number in drive (D before the car names one), or null. */
    _gear(d) {
        if (d.stage === 'P' || d.stage === 'R' || d.stage === 'N') return d.stage;
        if (d.gear === -1) return 'R';
        if (d.gear > 0) return String(d.gear);
        if (d.gear === 0) return d.stage === 'D' ? 'D' : d.speed > 3 ? 'N' : 'P';
        return d.stage === 'D' ? 'D' : null;
    }

    /** The sport display's boost, sent when it changes: while it is quiet the engine unit's, when that answers. */
    _boost() {
        const now = mono(), fes = isNum(this.boostFes);
        if (fes && now - this.boostFesAt < FRESH_MS) return this.boostFes;
        if (isNum(this.boostDme) && now - this.boostDmeAt < FRESH_MS) return this.boostDme;
        return fes ? this.boostFes : null;
    }

    /** Fuel 0..1: the engine unit's percentage when it gives one, else litres over the tank size (setting). */
    _fuel() {
        if (isNum(this.fuelPct) && mono() - this.fuelPctAt < FUEL_STALE_MS) return this.fuelPct / 100;
        const tank = Number(this.ctx.settings.get('tankLitres')) || 65;
        return isNum(this.fuelL) ? Math.min(1, this.fuelL / tank) : null;
    }

    /** The target pressures (raw, as the pressures): logged when they change. */
    _tyreTargets(v) {
        if (!v || typeof v !== 'object') return;
        const before = JSON.stringify(this.tyreTargetRaw);
        CORNERS.forEach((k) => {
            const x = v['targetPressureTyre' + k + 'H'];
            if (x !== undefined) this.tyreTargetRaw[k] = isNum(x) && x > 0 && x < 65532 ? x : undefined;
        });
        if (JSON.stringify(this.tyreTargetRaw) === before) return;
        this.log.info('tyre targets: ' + CORNERS.map((k) => {
            const b = this._tyreBar(this.tyreTargetRaw[k]);
            return k + ' ' + (isNum(b) ? b.toFixed(2) + ' bar' : '--');
        }).join(', '));
    }

    /** A TPMS raw (0.1 x the car's unit, 65532 and up = none) in bar: by the car's unit when known, else by the range of
     *  plausible tyre pressures it falls in (bar 0.5..6, psi 7..60, kPa 60..600). */
    _tyreBar(raw) {
        if (!isNum(raw) || raw < 0 || raw >= 65532) return null;
        const v = raw / 10, k = PRESS_TO_BAR[this.carUnits.press];
        if (k) return v * k;
        if (v >= 0.5 && v <= 6) return v;
        if (v >= 7 && v < 60) return v / 14.5038;
        if (v >= 60 && v <= 600) return v / 100;
        return v;
    }

    _kmPerPct() { return Math.min(EV_MAX_KM_PER_PCT, Math.max(EV_MIN_KM_PER_PCT, this.ev.km / this.ev.pct)); }

    /**
     * Learn the km per % of charge from driving on electric power, in Electric and in Hybrid mode alike. Each pair of charge
     * readings (they come every 5 s, in 0.1 % steps) with the engine off at both and in between adds its km and its change of
     * charge; recuperation counts against it. Two things make that the battery's own work:
     *   - the car's motion: speed the engine built up carries the car on without the battery (1.2 counted those km, so Hybrid
     *     driving ran the range up to its limit), and speed the motor builds up is not used up yet. The change of the motion's
     *     energy over the pair is taken out (EV_MOTION);
     *   - stops: what the heater and the rest use at a light or in a queue counts, up to EV_STOP_MS (then the car is parked, or
     *     on the cable).
     * Stretches with the engine running are left out without losing what was gathered. Once the gathered charge reaches a whole
     * 1 %, it counts. (1.1.x counted km against no charge: 14 mi on 7 %.)
     */
    _evLearn(soc, t) {
        const d = this.car.data(), L = this.evLast, ran = this.evRan, v = isNum(d.speed) ? Math.max(0, d.speed) : null;
        this.evRan = false;
        if (v >= 5) this.evMovedAt = t;
        const electric = v !== null && isNum(d.rpm) && d.rpm < 300 && soc > EV_LOW_PCT && soc < EV_HIGH_PCT && (v >= 5 || (this.vstate.state === 10 && t - this.evMovedAt < EV_STOP_MS));
        this.evLast = { t, soc, v, electric };
        if (!L || !L.electric || !electric || ran || t - L.t > EV_PAIR_MS || Math.abs(L.soc - soc) > EV_JUMP_PCT) return;
        const R = this.evRun || (this.evRun = { km: 0, pct: 0 });
        R.km += (L.v + v) / 2 * (t - L.t) / 3600000;
        R.pct += L.soc - soc + EV_MOTION * (L.v * L.v - v * v);
        if (R.pct < -1) { this.evRun = null; return; }                // a long recuperation downhill: start again
        if (R.pct < 1) return;
        this.ev.km += R.km; this.ev.pct += R.pct;
        this.evRun = null;
        if (this.ev.km > EV_KEEP_KM) { const k = EV_KEEP_KM / this.ev.km; this.ev.km *= k; this.ev.pct *= k; }
        if (!this.evSaved || t - this.evSaved > 60000) {
            this.evSaved = t;
            this.log.info('electric range: ' + this.ev.km.toFixed(1) + ' km on ' + this.ev.pct.toFixed(1) + ' % so far, ' + this._kmPerPct().toFixed(2) + ' km per %');
            try {
                fs.writeFileSync(this.evFile + '.tmp', JSON.stringify(this.ev));
                fs.renameSync(this.evFile + '.tmp', this.evFile);
            } catch (e) { this.log.warn('electric range: cannot save (' + e.message + ')'); }
        }
    }

    /** The cruise control or speed limiter from the cluster's display record: logged when it changes (its raw values too). */
    _cruise(v) {
        if (!v || typeof v !== 'object') return;
        const raw = [v.ldmSym, v.ldmSymColor, v.cruiseCtrlSpeedHUD, v.activeCruiseControl && v.activeCruiseControl.accBarsHUD].join(' ');
        const c = cruiseOf(v), key = c ? c.kind + ' ' + c.look + ' ' + c.set + ' ' + c.bars : 'off';
        if (raw !== this.cruiseRaw && this.cruiseRawLogged < 200) { this.cruiseRawLogged++; this.log.info('cruise raw: ' + raw + ' -> ' + key); }
        this.cruiseRaw = raw;
        this.cruise = c; this.cruiseAt = mono();
    }

    /** The cruise control or limiter to show: null once its record has been quiet too long for a car on the move. */
    _cruiseNow(speed, now) {
        if (!this.cruise || speed <= 5) return this.cruise;
        const age = now - this.cruiseAt;
        if (age > CRUISE_REREAD_MS) this.car.refresh(DDS_IF);
        return age > CRUISE_STALE_MS ? null : this.cruise;
    }

    /** What plays (dc_media.js), without the phone's part once its player is gone. */
    _nowPlaying() {
        const sub = (this.car.subs || []).find((x) => x.iface === PLAYER_IF), on = !!(sub && sub.available);
        if (this.playerWas && !on) this.media.phoneGone();
        this.playerWas = on;
        return this.media.now();
    }

    /** Revs per km/h of the gearbox's input (the motor's speed) in a gear: as the kit learnt it from this car's own driving
     *  with the engine on, else from the gearbox's ratios, final drive and tyres (config.motor). null without a gear. */
    _kRpm(gear) {
        if (!(gear >= 1)) return null;
        const learnt = this.car.guess && this.car.guess.ratio ? this.car.guess.ratio(gear) : null;
        if (isNum(learnt)) return learnt;
        const c = this.cfg.motor || {}, g = (c.gears || [])[gear - 1];
        return isNum(g) && isNum(c.finalDrive) && c.wheelM > 0 ? g * c.finalDrive * 1000 / 60 / c.wheelM : null;
    }

    /**
     * Is the motor's own reading believable? Its identifier was decoded on another BMW, so it is held against the battery's
     * power every 5 s while driving: with the battery giving or taking over 20 kW (under that the cabin heater's 5 kW would
     * count too much), the motor's must point the same way and be within 0.6 to 1.5 times what the battery's says, so half or
     * double the truth is caught. Five misses in a row: the estimate from the battery for the rest of this start.
     */
    _motorCheck(battKw) {
        const m = this.motor, c = this.cfg.motor || {}, d = this.car.data();
        if (!m || this.motorBad || !(d.speed >= 5) || Math.abs(battKw) < CHECK_MIN_KW) return;
        const eff = isNum(c.eff) ? c.eff : 0.9, want = battKw > 0 ? (battKw - (isNum(c.auxKw) ? c.auxKw : 0.5)) * eff : battKw / eff;
        const k = m.kw / want;
        this.motorOff = k >= 0.6 && k <= 1.5 ? 0 : this.motorOff + 1;
        if (this.motorOff < 5) return;
        this.motorBad = true;
        this.log.info('electric motor: its unit\'s reading (' + m.nm + ' Nm at ' + m.rpm + ' rpm, ' + m.kw.toFixed(1) + ' kW) doesn\'t fit the battery\'s ' + battKw.toFixed(1) + ' kW; estimated from the battery instead');
    }

    /** What the torque and power gauges are made of, logged every 10 s (an hour's worth per start). With the engine off, an
     *  engine torque that follows the motor's would mean the car's own torque already counts the motor. */
    _motorLog() {
        const t = mono(), d = this.car.data(), m = this.motor;
        if (t - this.motorLogAt < 10000 || this.motorLogged >= 360) return;
        this.motorLogAt = t; this.motorLogged++;
        const n = (v, k) => (isNum(v) ? v.toFixed(k || 0) : '--');
        this.log.info('power raw: engine ' + n(d.torque) + ' Nm at ' + n(d.rpm) + ' rpm, motor ' + (m && t - this.motorAt < HVP_STALE_MS ? n(m.nm) + ' Nm at ' + n(m.rpm) + ' rpm (' + n(m.kw, 1) + ' kW)' : '--') +
            ', battery ' + n(this.battKw, 1) + ' kW, ' + n(d.speed) + ' km/h, gear ' + n(d.gear));
    }

    /** The read-only diagnostic link: boost, oil pressure, fuel % and the hybrid battery, each only while it is wanted. */
    _startDiag() {
        const dme = this.cfg.dme || {};
        const list = (k) => (Array.isArray(dme[k]) ? dme[k] : []);
        let rd, link;
        try {
            const { ReadOnlyDiag } = require('./kit/readonly-diag');
            const { DidReader } = require('./kit/dids');
            link = new ReadOnlyDiag(this.ctx.signals, this.log, { silentAfter: Infinity });
            Promise.resolve().then(() => link.init()).catch((e) => this.log.info('engine unit link not available: ' + (e && e.message || e)));
            rd = new DidReader(link, { ecu: dme.ecu || 18 });
        } catch (e) { this.log.info('diagnostic readings off: ' + (e && e.message || e)); return; }
        let busy = false, baro = 101.3, baroAt = -1e9, state;
        const ask = { fuel: 0, hv: 0, oilP: 0, power: 0, volt: 0, motor: 0, batt: 0 }, miss = { fuel: 0, hv: 0, oilP: 0, power: 0, motor: 0 };
        const afresh = () => { Object.keys(ask).forEach((k) => { ask[k] = -1e9; }); Object.keys(miss).forEach((k) => { miss[k] = 0; }); };
        afresh();
        this.diagTimer = setInterval(() => {
            // the units wake with the car: those that slept through the first questions are asked again at once
            if (this.vstate.state !== state) { state = this.vstate.state; if (state === 7 || state === 8 || state === 10) afresh(); }
            if (busy || this.demo() || this.vstate.drop()) return;       // nothing is asked while the car is off
            const now = mono();
            // the long pauses are for units never heard from; one that has answered before is only quiet for a moment
            const want = {
                fuel: now - ask.fuel >= (miss.fuel >= 3 && !isNum(this.fuelPct) ? FUEL_RETRY_MS : FUEL_EVERY_MS),
                // the hybrid battery: every 5 s on a plug-in hybrid (the bottom row has it); else a look once a minute
                hv: now - ask.hv >= (this.phev() && (miss.hv < 3 || this.hvSeen) ? HV_EVERY_MS : HV_PROBE_MS),
                oilP: this.wants.oilP && list('oilP').length > 0 && now - ask.oilP >= (miss.oilP >= 3 && !isNum(this.oilP) ? OILP_RETRY_MS : OILP_EVERY_MS),
                // the electric motor, for the torque and power gauges: only while they are on screen
                power: this.wants.power && this.phev() && now - ask.power >= (miss.power >= 5 && (miss.motor >= 3 || this.motorBad) ? (isNum(this.battKw) ? HVP_AGAIN_MS : HVP_RETRY_MS) : HVP_EVERY_MS),
                boost: this.wants.boost && list('boost').length > 0 && (!isNum(this.boostFes) || now - this.boostFesAt >= FES_QUIET_MS),
            };
            if (!want.fuel && !want.hv && !want.oilP && !want.boost && !want.power) return;
            busy = true;
            (async () => {
                if (want.fuel) {
                    ask.fuel = now;
                    const v = await rd.read(FUEL_OBD);
                    if (isNum(v)) { if (miss.fuel >= 3 || !isNum(this.fuelPct)) this.log.info('fuel level: ' + v.toFixed(0) + ' % from the engine unit'); this.fuelPct = v; this.fuelPctAt = mono(); miss.fuel = 0; }
                    else if (++miss.fuel === 3) this.log.info('fuel level: no OBD 2F from the engine unit; litres over the tank size instead');
                }
                if (want.hv) {
                    ask.hv = now;
                    const v = await rd.read(HV_SOC);
                    if (isNum(v)) {
                        if (!this.hvSeen) this.log.info('hybrid battery: ' + v.toFixed(1) + ' % (SME 0x07, DDBC)');
                        this.hvSeen = true; this.hvSoc = v; this.hvSocAt = mono(); miss.hv = 0;
                        this._evLearn(v, this.hvSocAt);
                    } else miss.hv++;
                }
                if (want.power) {
                    ask.power = now;
                    // the motor's own unit; one that never answered is asked again once a minute
                    if (!this.motorBad && (miss.motor < 3 || now - ask.motor >= (this.motor ? HVP_AGAIN_MS : MOTOR_RETRY_MS))) {
                        ask.motor = now;
                        const u = await link.read(MOTOR.ecu, MOTOR.did, MOTOR.timeoutMs).catch(() => null), m = motorOf(u);
                        if (m) {
                            if (!this.motorAt) this.log.info('electric motor: its own unit gives torque and speed (EME 0x1A, DEA7)');
                            this.motor = m; this.motorAt = mono(); miss.motor = 0;
                        } else if (++miss.motor === 3) this.log.info('electric motor: no torque from its own unit (EME 0x1A, DEA7: ' + (u ? u.map((x) => x.toString(16)).join(' ') : 'no reply') + '), estimated from the battery');
                    }
                    // the battery's power: the estimate's source when the motor's unit is no help, else a check on it every 5 s
                    const direct = !this.motorBad && this.motorAt > 0 && miss.motor === 0;
                    if (!direct || now - ask.batt >= CHECK_EVERY_MS) {
                        ask.batt = now;
                        // the voltage moves slowly: every 5 s; the current each time
                        if (!isNum(this.hvVolt) || now - ask.volt >= VOLT_EVERY_MS) {
                            const v = await rd.read(HV_VOLT);
                            if (isNum(v)) { this.hvVolt = v; ask.volt = now; }
                        }
                        const a = isNum(this.hvVolt) ? await rd.read(HV_AMP) : null;
                        if (isNum(a)) { this.battKw = -a * this.hvVolt / 1000; this.battKwAt = mono(); miss.power = 0; if (direct) this._motorCheck(this.battKw); }
                        else if (++miss.power === 5) this.log.info('electric motor: the battery unit gives no voltage or current (SME 0x07, DD68 / DD69)' + (direct ? '' : ', the gauges show the engine alone'));
                    }
                    this._motorLog();
                }
                if ((want.oilP || want.boost) && now - baroAt > 60000 && list('baro').length) {
                    baroAt = now;
                    const b = await rd.value('baro', list('baro'));
                    if (isNum(b)) baro = b;
                }
                if (want.oilP) {
                    ask.oilP = now;
                    const o = await rd.value('oilP', list('oilP'));          // absolute kPa
                    if (isNum(o)) { this.oilP = Math.max(0, (o - baro) / 100); this.oilPAt = mono(); miss.oilP = 0; }
                    else if (++miss.oilP === 3) this.log.info('oil pressure: the engine unit answers none of the config.dme.oilP candidates; asked every 30 s');
                }
                if (want.boost) {
                    const m = await rd.value('boost', list('boost'));
                    if (isNum(m)) { this.boostDme = (m - baro) / 100; this.boostDmeAt = mono(); }
                }
            })().catch((e) => this.log.info('diagnostic read: ' + (e && e.message || e))).then(() => { busy = false; });
        }, 200);
    }
}

DcData.modeLabel = modeLabel;
DcData.isElectric = isElectric;
DcData.cruiseOf = cruiseOf;
DcData.motorOf = motorOf;
DcData.driveOf = driveOf;
module.exports = DcData;
