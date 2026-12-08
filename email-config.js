(function (global) {
  'use strict';

  var LOCKED_EMAIL_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbwFbCWnVXQWn_eD_8CmD07WLG7ooo1pB5SuLNPWd3EBjDzrIPTX-MS1P3FTyaAlkfqm/exec';

  function extractDeploymentId(url) {
    var m = /\/macros\/s\/([A-Za-z0-9_-]+)\/exec/i.exec(String(url || LOCKED_EMAIL_SCRIPT_URL));
    return m ? m[1] : '';
  }

  function getLockedUrl() {
    return LOCKED_EMAIL_SCRIPT_URL;
  }

  async function resolveEmailScriptUrl() {
    return LOCKED_EMAIL_SCRIPT_URL;
  }

  async function checkEmailScriptHealth() {
    var scriptUrl = LOCKED_EMAIL_SCRIPT_URL;
    var checkedAt = new Date().toISOString();
    var deploymentId = extractDeploymentId(scriptUrl);
    var t0 = (global.performance && global.performance.now) ? global.performance.now() : Date.now();
    var ctl = global.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 12000);

    try {
      var pingUrl = scriptUrl + '?_ping=' + Date.now();
      var res = await fetch(pingUrl, {
        method: 'GET',
        redirect: 'follow',
        cache: 'no-store',
        signal: ctl && ctl.signal,
      });
      var elapsed = Math.round(((global.performance && global.performance.now) ? global.performance.now() : Date.now()) - t0);
      var text = await res.text();
      clearTimeout(timer);

      try {
        var json = JSON.parse(text);
        if (json && json.ok) {
          return {
            ok: true,
            service: json.service || 'BusTracker Email Service',
            actions: Array.isArray(json.actions) ? json.actions : ['submitted', 'accepted', 'declined'],
            latencyMs: elapsed,
            deploymentId: deploymentId,
            url: scriptUrl,
            checkedAt: checkedAt,
          };
        }
        return {
          ok: false,
          reason: 'script_error',
          error: (json && json.error) || 'Script returned ok:false.',
          latencyMs: elapsed,
          deploymentId: deploymentId,
          url: scriptUrl,
          checkedAt: checkedAt,
        };
      } catch (parseErr) {
        var looksLikeLogin = /accounts\.google\.com|<html|ServiceLogin/i.test(text);
        return {
          ok: false,
          reason: looksLikeLogin ? 'auth_required' : 'invalid_json',
          error: looksLikeLogin
            ? 'Deployment access is restricted — set "Who has access" to Anyone.'
            : ('Unexpected response (HTTP ' + res.status + ').'),
          latencyMs: elapsed,
          deploymentId: deploymentId,
          url: scriptUrl,
          checkedAt: checkedAt,
        };
      }
    } catch (err) {
      clearTimeout(timer);
      var elapsedErr = Math.round(((global.performance && global.performance.now) ? global.performance.now() : Date.now()) - t0);
      return {
        ok: false,
        reason: (err && err.name === 'AbortError') ? 'timeout' : 'network_error',
        error: (err && err.name === 'AbortError') ? 'Connection timed out (>12s).' : String(err && err.message ? err.message : err),
        latencyMs: elapsedErr,
        deploymentId: deploymentId,
        url: scriptUrl,
        checkedAt: checkedAt,
      };
    }
  }

  async function sendTrackerEmail(action, record) {
    var scriptUrl = LOCKED_EMAIL_SCRIPT_URL;
    var rec = record || {};
    var payload = {
      action: String(action || '').toLowerCase().trim(),
      id: rec.id || '',
      company: rec.company || '',
      email: rec.contact || rec.email || '',
      phone: rec.phone || '',
      routeFrom: rec.routeFrom || '',
      routeTo: rec.routeTo || '',
      route: rec.route || '',
      fleetCount: Number(rec.fleetCount || 1),
      workStart: rec.workStart || '05:00',
      workEnd: rec.workEnd || '21:00',
    };

    var t0 = (global.performance && global.performance.now) ? global.performance.now() : Date.now();
    try {
      var res = await fetch(scriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        redirect: 'follow',
      });
      var elapsed = Math.round(((global.performance && global.performance.now) ? global.performance.now() : Date.now()) - t0);
      var text = await res.text();
      try {
        var json = JSON.parse(text);
        if (json && json.ok) return { ok: true, latencyMs: elapsed, data: json };
        return { ok: false, latencyMs: elapsed, reason: 'script_error', message: (json && json.error) || 'Email script returned an error.' };
      } catch (parseErr) {
        return res.ok
          ? { ok: true, latencyMs: elapsed, data: { raw: text.slice(0, 120) } }
          : { ok: false, latencyMs: elapsed, reason: 'http_error', message: 'Email script HTTP ' + res.status };
      }
    } catch (err) {
      try {
        await fetch(scriptUrl, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(payload),
        });
        return { ok: true, opaque: true };
      } catch (err2) {
        return { ok: false, reason: 'network_error', message: String(err2 && err2.message ? err2.message : err2) };
      }
    }
  }

  async function sendTestEmail(toEmail) {
    var cleanEmail = String(toEmail || '').trim();
    if (!cleanEmail || cleanEmail.indexOf('@') < 1) {
      return { ok: false, reason: 'invalid_email', message: 'Enter a valid email address for the test.' };
    }
    return sendTrackerEmail('accepted', {
      id: 'test_' + Date.now(),
      company: 'BusTracker Diagnostic Test',
      contact: cleanEmail,
      phone: 'Dashboard Health Test',
      routeFrom: 'Origin Terminal',
      routeTo: 'Destination Terminal',
      route: 'Origin Terminal \u21c4 Destination Terminal',
      fleetCount: 4,
      workStart: '05:00',
      workEnd: '21:00',
    });
  }

  Object.defineProperty(global, 'BT_EMAIL_SCRIPT_URL', {
    value: LOCKED_EMAIL_SCRIPT_URL,
    writable: false,
    configurable: false,
  });

  global.btEmailBridge = Object.freeze({
    locked: true,
    defaultUrl: LOCKED_EMAIL_SCRIPT_URL,
    extractDeploymentId: extractDeploymentId,
    getCachedUrl: getLockedUrl,
    resolveUrl: resolveEmailScriptUrl,
    checkHealth: checkEmailScriptHealth,
    send: sendTrackerEmail,
    sendTest: sendTestEmail,
  });
})(window);
