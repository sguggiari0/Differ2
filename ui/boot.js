// Collects script errors so they can be inspected (window.__errors) while developing.
'use strict';
window.__errors = [];
window.addEventListener('error', (e) => { window.__errors.push((e.message || 'error') + ' @ ' + (e.filename || '').replace(/^.*\//, '') + ':' + e.lineno); });
window.addEventListener('unhandledrejection', (e) => { window.__errors.push('unhandled: ' + (e.reason && (e.reason.stack || e.reason.message) || e.reason)); });
