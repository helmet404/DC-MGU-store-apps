'use strict';
/**
 * clock.js - a clock that only goes forward, in ms since some fixed moment. Date.now() follows the head unit's clock, which
 * can be set back while the app runs (from the phone, from GPS): an age or a pause measured with it then stands still for as
 * long as the step. Use mono() for those, Date.now() only for real times (a file's date).
 */
module.exports = { mono: () => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; } };
