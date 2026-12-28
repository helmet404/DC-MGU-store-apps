'use strict';
/**
 * DC's center screen: what the theme is doing and why not, the readings it shows, and three buttons: BMW cluster / DC
 * (the theme off or on), Next gauges (what the BC button does) and All settings (the kit's own settings list, app.json "settings"). Drawn once a second while
 * the screen is open; the theme itself runs whether or not it is.
 */
const W = 1600, H = 520;

class DcPage {
    constructor(ctx, cluster) {
        this.ctx = ctx;
        this.cluster = cluster;
    }

    start() {
        const { ui } = this.ctx;
        ui.onClick('BTN_VIEW', () => { this.cluster.nextView('center screen'); return this.render(); });
        // DC on the cluster, or BMW's own: the setting "Custom cluster theme" (the cluster follows its change)
        ui.onClick('BTN_THEME', () => { this.ctx.settings.set('themeOn', !this.cluster.themeOn()); return this.render(); });
        this.ctx.loop('MAIN', 1, () => this.render());
    }

    /** The layout's name as the settings list shows it. */
    layoutName(id) {
        const s = (this.ctx.spec.settings || []).find((x) => x.key === 'layout'), o = s && s.options.find((x) => x[0] === id);
        return o ? o[1] : id;
    }

    async render() {
        const t = this.ctx.theme(), cv = this.ctx.canvas(W, H).clear(t.bg);
        const c = this.cluster, st = c.status(), s = c.data.snapshot();
        const txt = (str, x, y, size, col, opts) => cv.text(str, x, y, size, col, Object.assign({ literal: true }, opts || {}));

        // the title, with the theme's stripe: blue running into red
        cv.fillRect(60, 54, 120, 6, '#1ab4f8');
        cv.fillRect(180, 54, 40, 6, '#fd2228');
        txt('DC cluster themes', 60, 120, 54, t.text);
        txt('Cluster layout: ' + this.layoutName(st.layout) + ' (All settings to change it)', 60, 160, 26, t.dim);

        const rows = [
            ['Cluster', st.cluster],
            ['Map', st.map],
            ['Data', st.data],
            ['Drive mode', st.mode],
            ['Tyres', st.tyres],
            ['', st.view],
        ];
        rows.forEach((r, i) => {
            const y = 206 + i * 31;
            if (r[0]) txt(r[0], 60, y, 26, t.dim);
            txt(r[1], 280, y, 26, t.text);
        });

        // a strip of what the cluster shows now
        const isNum = (v) => typeof v === 'number' && isFinite(v);
        const us = c._us('speed');
        const chips = [
            ['SPEED', isNum(s.speed) ? Math.round(c._speed(s.speed)) + (us ? ' mph' : ' km/h') : '--'],
            ['GEAR', s.gear || '--'],
            ['RPM', isNum(s.rpm) ? String(Math.round(s.rpm / 10) * 10) : '--'],
            ['RANGE', isNum(s.rangeKm) ? Math.round(c._dist(s.rangeKm)) + (us ? ' mi' : ' km') : '--'],
            ['OUTSIDE', isNum(s.ambient) ? Math.round(c._temp(s.ambient)) + c._tempUnit() : '--'],
        ];
        chips.forEach((ch, i) => {
            const x = 60 + i * 300, y = 470;
            cv.roundRect(x, y - 52, 280, 72, 10, t.panelTop);
            txt(ch[0], x + 18, y - 22, 18, t.dim);
            txt(ch[1], x + 18, y + 8, 28, t.text);
        });
        await this.ctx.ui.image('MAIN_GFX', cv);
    }
}

module.exports = DcPage;
