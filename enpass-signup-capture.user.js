// ==UserScript==
// @name         [Enpass] Signup Capture v1.3
// @namespace    solomon.enpass.capture
// @version      1.3
// @updateURL    https://carrot4522.github.io/enpass-test-pages/enpass-signup-capture.user.js
// @downloadURL  https://carrot4522.github.io/enpass-test-pages/enpass-signup-capture.user.js
// @description  Captures a whole signup form (incl. security Q&A, 2FA key, multi-step) into an Enpass "Logins" pre-formatted CSV. Nothing is sent anywhere.
// @match        https://*/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// ==/UserScript==
(function () {
  'use strict';
  // Rules (Enpass import rulebook v1.2): Logins header, all values quoted, no Note/Tags, sensitive = *prefix,
  // never "Question"/"Answer" in a header (Enpass makes them links) -> "Sec Q1" / "*Sec A1".
  // Passwords + answers live only in this page's memory; only non-sensitive step fields go to GM storage (30 min).
  const STEP_TTL = 30 * 60 * 1000;
  const host = location.hostname.replace(/^www\./, '');
  const site = host.split('.').slice(-2).join('.');           // shared across subdomains (login. / auth.)
  const KEY = 'steps:' + site;

  const roots = () => {
    const r = [document];
    const walk = root => root.querySelectorAll('*').forEach(e => { if (e.shadowRoot) { r.push(e.shadowRoot); walk(e.shadowRoot); } });
    walk(document);
    document.querySelectorAll('iframe').forEach(f => { try { if (f.contentDocument) r.push(f.contentDocument); } catch (e) { /* cross-site */ } });
    return r;
  };
  const labelOf = el => {
    const t = (el.labels && el.labels[0] && el.labels[0].textContent) || el.getAttribute('aria-label') ||
      el.placeholder || el.name || el.id || 'Field';
    return t.replace(/\s+/g, ' ').replace(/[*:]/g, '').trim().slice(0, 40);
  };
  const cleanHeader = h => h.replace(/questions?/ig, 'Q').replace(/answers?/ig, 'A').trim() || 'Field';

  function scan() {
    const out = { username: '', email: '', password: '', totp: '', qs: [], as: [], custom: [] };
    const pw = [];
    for (const root of roots()) {
      root.querySelectorAll('input, select, textarea').forEach(el => {
        const type = (el.type || '').toLowerCase(), ac = (el.autocomplete || '').toLowerCase();
        if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image', 'reset', 'range', 'color', 'search'].includes(type)) return;
        const v = (el.tagName === 'SELECT' ? (el.selectedIndex > 0 ? el.options[el.selectedIndex].text : '') : (el.value || '')).trim(), lab = labelOf(el), hint = (lab + ' ' + el.name + ' ' + el.id).toLowerCase();
        if (!v || ac.includes('one-time-code')) return;
        if (type === 'password') { pw.push(v); return; }
        if (el.tagName === 'SELECT' && /question|pregunta/.test(hint)) { out.qs.push(v); return; }
        if (/question|pregunta/.test(hint)) { out.qs.push(v); return; }
        if (/answer|respuesta/.test(hint)) { out.as.push(v); return; }
        if (!out.email && (type === 'email' || ac === 'email' || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v))) { out.email = v; return; }
        if (!out.username && (ac === 'username' || /user|login|screen ?name/.test(hint))) { out.username = v; return; }
        // v1.1: extra fields only if a person can see them (Walmart's hidden 'Move assistant' slider)
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') return;
        out.custom.push({ h: cleanHeader(lab), v, s: /pin|ssn|secret|passcode|cvv/.test(hint) });
      });
    }
    out.password = pw.length ? pw[pw.length - 1] : '';
    // v1.1: drop extra fields that just repeat the email / username
    const dup = new Set([out.email, out.username].filter(Boolean).map(x => x.toLowerCase()));
    out.custom = out.custom.filter(c => !dup.has(c.v.toLowerCase()));
    const text = document.body.innerText;
    const ota = text.match(/otpauth:\/\/[^\s"']*[?&]secret=([A-Z2-7]+)/i) ||
      (document.documentElement.innerHTML.match(/otpauth:\/\/[^\s"'<]*?[?&](?:amp;)?secret=([A-Z2-7]+)/i));
    let near = '';
    if (/(key|secret|authenticator|2fa|two.factor)/i.test(text)) {
      for (const m of text.matchAll(/\b((?:[A-Z2-7]{4,8} ?){2,}[A-Z2-7]*)\b/g)) {
        const k = m[1].replace(/\s+/g, '');
        if (k.length >= 16 && /[2-7]/.test(k) && /[A-Z]/.test(k)) { near = k; break; }   // real base32 keys mix letters + 2-7
      }
    }
    out.totp = ota ? ota[1].toUpperCase() : near;
    return out;
  }

  // ---- multi-step: keep only non-sensitive fields between pages ----
  const loadSteps = () => { const s = GM_getValue(KEY, null); return s && Date.now() - s.t < STEP_TTL ? s : null; };
  function addStep(cur) {
    const prev = loadSteps() || { t: 0, username: '', email: '', qs: [], custom: [] };
    GM_setValue(KEY, { t: Date.now(), username: cur.username || prev.username, email: cur.email || prev.email,
      qs: prev.qs.concat(cur.qs), custom: prev.custom.concat(cur.custom.filter(c => !c.s)) });
  }
  function merged() {
    const cur = scan(), prev = loadSteps();
    if (prev) {
      cur.username = cur.username || prev.username; cur.email = cur.email || prev.email;
      cur.qs = prev.qs.concat(cur.qs);
      const have = new Set(cur.custom.map(c => c.h));
      cur.custom = prev.custom.filter(c => !have.has(c.h)).concat(cur.custom);
    }
    return cur;
  }

  // ---- CSV ----
  const q = s => '"' + String(s).replace(/"/g, '""') + '"';
  function rowsFor(d) {
    const title = host.split('.').slice(-2, -1)[0] || host;
    const rows = [['Title', title.charAt(0).toUpperCase() + title.slice(1)], ['Username', d.username], ['Email', d.email],
      ['Password', d.password], ['Website', location.origin], ['TOTP Secret Key', d.totp], ['Tags', 'Signup Capture']];
    const n = Math.max(d.qs.length, d.as.length);
    for (let i = 0; i < n; i++) { rows.push(['Sec Q' + (i + 1), d.qs[i] || '']); rows.push(['*Sec A' + (i + 1), d.as[i] || '']); }
    const seen = new Set(rows.map(r => r[0]));
    d.custom.forEach(c => { let h = (c.s ? '*' : '') + c.h, k = 2; while (seen.has(h)) h = (c.s ? '*' : '') + c.h + ' ' + k++; seen.add(h); rows.push([h, c.v]); });
    return rows;
  }
  const toCSV = rows => rows.map(r => q(r[0])).join(',') + '\r\n' + rows.map(r => q(r[1])).join(',') + '\r\n';

  // ---- UI (pastel, isolated in a shadow root) ----
  const hostEl = document.createElement('div');
  hostEl.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483647';
  const ui = hostEl.attachShadow({ mode: 'closed' });
  ui.innerHTML = `<style>
    .fab{display:none;background:#e6f0ff;border:1px solid #b9cff5;border-radius:18px;padding:7px 12px;font:13px Segoe UI,sans-serif;color:#355;cursor:pointer;box-shadow:0 2px 8px #0002}
    .pan{display:none;position:absolute;right:0;bottom:44px;width:440px;max-height:70vh;overflow:auto;background:#fffaf0;border:1px solid #f0d9a8;border-radius:12px;padding:12px;font:13px Segoe UI,sans-serif;color:#444;box-shadow:0 4px 18px #0003}
    table{width:100%;border-collapse:collapse} td{padding:2px} input.h{width:120px} input.v{width:220px}
    button{margin:6px 4px 0 0;padding:5px 10px;border-radius:7px;border:1px solid #a8d5b5;background:#d9f0e0;cursor:pointer}
    .note{color:#777;font-size:11px;margin-top:6px}
    #x{position:absolute;top:6px;right:8px;margin:0;padding:0 7px;border:1px solid #f2b8b8;background:#fde2e2;color:#c0392b;font-weight:bold;border-radius:6px;line-height:20px}</style>
    <div class="pan"><button id="x" title="Close (Esc)">✕</button><b>[Enpass] Signup Capture v1.3</b><div id="st" class="note"></div><table id="t"></table>
    <button id="dl">Download CSV</button><button id="cp">Copy CSV</button><button id="step">Add this step</button><button id="clr">Clear</button>
    <div class="note">Enpass: File → Import → Pre-formatted CSV → <b>Logins</b>. Then delete the CSV + empty Recycle Bin.</div></div>
    <button class="fab" id="fab">🔐 Capture</button>`;
  document.body.appendChild(hostEl);
  const $ = id => ui.getElementById(id), pan = ui.querySelector('.pan');
  let cur = null;

  function render() {
    cur = rowsFor(merged());
    const t = $('t'); t.textContent = '';
    cur.forEach((r, i) => {
      const tr = document.createElement('tr');
      const inc = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !!r[1] || i < 5 });
      const h = Object.assign(document.createElement('input'), { className: 'h', value: r[0] });
      const v = Object.assign(document.createElement('input'), { className: 'v', value: r[1], type: /password|^\*/i.test(r[0]) ? 'password' : 'text' });
      if (i < 6) h.readOnly = true;
      [inc, h, v].forEach(e => { const td = document.createElement('td'); td.appendChild(e); tr.appendChild(td); });
      t.appendChild(tr);
    });
    const s = loadSteps();
    $('st').textContent = s ? 'Includes saved step(s) from this site.' : 'Fill the form, then export BEFORE you press Register.';
  }
  function collect() {
    return [...$('t').querySelectorAll('tr')].map(tr => { const x = tr.querySelectorAll('input'); return x[0].checked ? [x[1].value.trim(), x[2].value] : null; })
      .filter(r => r && r[0]).map(([h, v]) => [/question|answer/i.test(h) ? cleanHeader(h) : h, v]);
  }
  function wipe() { cur = null; $('t').textContent = ''; GM_deleteValue(KEY); pan.style.display = 'none'; }
  $('fab').onclick = () => { const open = pan.style.display === 'block'; pan.style.display = open ? 'none' : 'block'; if (!open) render(); };
  $('dl').onclick = () => {
    const d = new Date(), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([toCSV(collect())], { type: 'text/csv;charset=utf-8' }));
    a.download = `enpass_login_${site.replace(/[^a-z0-9.-]/gi, '_')}_${date}.csv`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); wipe();
  };
  $('cp').onclick = () => navigator.clipboard.writeText(toCSV(collect())).then(() => { $('st').textContent = 'Copied. Clear the clipboard after importing.'; });
  $('step').onclick = () => { addStep(scan()); $('st').textContent = 'Step saved (no password kept). Go to the next page and press Capture again.'; };
  $('clr').onclick = wipe;
  $('x').onclick = () => { pan.style.display = 'none'; };
  GM_registerMenuCommand('🔐 Capture this form (Alt+Shift+E)', () => $('fab').click());
  document.addEventListener('keydown', e => { if (e.altKey && e.shiftKey && e.code === 'KeyE') $('fab').click();
    if (e.key === 'Escape' && pan.style.display === 'block') pan.style.display = 'none'; });
  window.addEventListener('pagehide', () => { cur = null; });
})();
