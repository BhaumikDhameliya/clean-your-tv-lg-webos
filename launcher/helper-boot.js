/* Boot start for Home Helper. Launching the native Helper while another app is
 * opening can drop that app, so it must not start from a timer that may fire over
 * YouTube. Instead the launcher launches Helper while the launcher itself is on
 * screen and the remote is quiet, once per page load. webOS refuses the launcher's
 * calls to the Helper service, so Helper decides for itself whether boot start is
 * on and unused this boot, and it never changes the screen. */
(function () {
  'use strict';
  if (typeof document === 'undefined' || typeof PalmServiceBridge === 'undefined') return;
  var QUIET_MS = 3000, done = false, timer = null, bridge = null;
  function cancel() { if (timer !== null) { clearTimeout(timer); timer = null; } }
  function arm() { cancel(); if (!done && !document.hidden) timer = setTimeout(start, QUIET_MS); }
  function start() {
    timer = null;
    if (done || document.hidden) return;
    done = true;
    try {
      bridge = new PalmServiceBridge();
      bridge.onservicecallback = function () { bridge = null; };
      bridge.call('luna://com.webos.applicationManager/launch',
        JSON.stringify({ id: 'com.local.nativehome', params: { nativeHomeBoot: true } }));
    } catch (e) { bridge = null; }
  }
  function shown() { if (document.hidden) cancel(); else arm(); }
  function activity() { if (timer !== null) arm(); }
  document.addEventListener('visibilitychange', shown);
  document.addEventListener('keydown', activity, true);
  document.addEventListener('mousemove', activity, true);
  document.addEventListener('mousedown', activity, true);
  document.addEventListener('wheel', activity, true);
  shown();
}());
