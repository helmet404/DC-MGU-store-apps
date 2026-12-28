'use strict';
/**
 * DC: one instrument cluster theme for iDrive 7, drawn over the whole 1920x720 cluster through cluster-render.
 *
 * A straight blue rev bar along the top that lights up to your revs, the Waze map on the left (or what is playing on the
 * radio when the map is off) with the drive mode under it, your speed and a big gear on the right beside boost and oil
 * temperature gauges that the BC button cycles to water temperature and oil pressure, then hybrid charge and electric range,
 * and a bottom row with range, fuel, a car whose tyres turn green or red with their pressure, coolant and outside temperature.
 *
 * dc_cluster.js draws it (dc_geometry.js the shapes, dc_shaders.js the GPU layers, dc_text.js the text), dc_data.js reads
 * the car, dc_page.js is the center screen. The theme starts with the car (app.json "autostart") and keeps running after
 * the center screen is closed; the screen only shows the state and changes settings.
 */
const mgu = require('./kit/mgu');
const DcCluster = require('./dc_cluster');
const DcPage = require('./dc_page');

/** The theme, started once: by background() at power-up, or by start() when the app was opened first. null when it failed
 *  (nothing drawn, but the app stays up: an exit here would count as a crash on the car). */
function startCluster(ctx) {
    try {
        const c = new DcCluster(ctx);
        c.start();
        process.on('exit', () => { try { c.stop(); } catch (e) { /* exiting anyway */ } });
        return c;
    } catch (e) {
        ctx.log.error('DC failed to start: ' + (e && e.stack || e));
        return null;
    }
}

mgu.run({
    // before BMW's SDK starts: at power-up it waits for the center screen, up to minutes, and the cluster needs nothing of it
    backgroundFirst: true,
    background(bg) {
        if (bg.settings.get('autoStart') === false) { bg.log.info('Start with the car is off: waiting to be opened'); return null; }
        return startCluster(bg);
    },
    start(ctx) {
        const open = () => {
            const cluster = ctx.background || startCluster(ctx);
            if (cluster) new DcPage(ctx, cluster).start();
        };
        // the platform makes the screens at power-up too: with "Start with the car" off, the theme waits until one is shown
        const power = String(ctx.app && ctx.app.startReason) === 'AUTOSTART';
        if (ctx.background || !power || ctx.settings.get('autoStart') !== false || ctx.ui.isVisible('MAIN')) { open(); return; }
        let opened = false;
        ctx.ui.onVisible((name, on) => { if (on && !opened) { opened = true; ctx.log.info('opened: starting the theme'); open(); } });
    },
});
