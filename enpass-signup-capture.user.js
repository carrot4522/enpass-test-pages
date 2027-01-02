// ==UserScript==
// @name         [Enpass] Signup Capture
// @namespace    solomon.enpass.capture
// @version      1.33.0
// @updateURL    https://carrot4522.github.io/enpass-test-pages/enpass-signup-capture.user.js
// @downloadURL  https://carrot4522.github.io/enpass-test-pages/enpass-signup-capture.user.js
// @description  Captures a whole signup form (incl. security Q&A, 2FA key, recovery codes, multi-step, password changes) into an Enpass "Logins" pre-formatted CSV. Nothing is sent anywhere.
// @match        https://*/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @require      https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js#sha256=bc40c8a15196236b2314db0856f72ca0b49980cd5413b8c852a7349f5fee0859
// @connect      127.0.0.1
// @run-at       document-idle
// @noframes
// ==/UserScript==
(function () {
  'use strict';
  // Rules (Enpass import rulebook v1.2): Logins header, all values quoted, sensitive = *prefix,
  // never "Question"/"Answer" in a header (Enpass makes them links) -> "Sec Q1" / "*Sec A1".
  // A "Tags" column works (tested 2026-12-19); Enpass still adds its own dated import tag.
  // Passwords + answers live only in this page's memory; only non-sensitive step fields go to GM storage (30 min).
  const STEP_TTL = 30 * 60 * 1000;
  const host = location.hostname.replace(/^www\./, '');
  const labels = host.split('.');
  // v1.4: "amazon.co.uk" -> amazon.co.uk (was "co.uk", which mixed steps across every UK site)
  const SHARED = /^(github\.io|netlify\.app|vercel\.app|herokuapp\.com|web\.app|firebaseapp\.com|pages\.dev|blogspot\.com|duckdns\.org|ddns\.net|myshopify\.com|wordpress\.com|wixsite\.com|square\.site|webflow\.io|gitlab\.io|onrender\.com|workers\.dev|fly\.dev|azurewebsites\.net|replit\.app|ngrok-free\.app)$/;
  const AUTH = /\.(auth0\.com|okta\.com|oktapreview\.com|onelogin\.com|b2clogin\.com|ciamlogin\.com|amazoncognito\.com|fusionauth\.io|kinde\.com|authkit\.app|accounts\.dev)$/;   // 1.19 #8: sign-in services, every company there is its own website (same list as enpass_update.py)
  const baseOf = h => { const l = h.split('.'), two = l.length > 2 && l[l.length - 1].length === 2 && /^(co|com|org|net|ac|gov|gob|edu|ne|or)$/.test(l[l.length - 2]); return l.slice(two ? -3 : -2).join('.'); };
  const siteOf = h => { const l = h.split('.'); return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || AUTH.test(h) ? h : SHARED.test(baseOf(h)) && l.length > 2 ? l.slice(-3).join('.') : baseOf(h); };
  const base = baseOf(host);
  const isIP = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');   // 1.10.7 #8
  const site = siteOf(host);  // v1.5.5: steps no longer shared across all github.io sites
  const KEY = 'steps:' + site;
  const titleWord = isIP ? host : SHARED.test(base) || AUTH.test(host) ? labels[0] : site.split('.')[0];
  const TITLE = titleWord.charAt(0).toUpperCase() + titleWord.slice(1);
  // 1.32 #3: "The Guardian", not "Theguardian": only when the letters are the same as the web address
  const plainName = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').toLowerCase().replace(/[^a-z0-9]/g, '');
  const niceTitle = () => { const meta = [...document.querySelectorAll('meta[property="og:site_name"],meta[name="application-name"],meta[name="apple-mobile-web-app-title"]')].map(m => m.content || '');
    return meta.concat(document.title.split(/\s*[|\u2013\u2014:\u00b7\u2022]\s*|\s+-\s+/)).map(t => t.replace(/[\u00ae\u2122\u00a9]/g, '').replace(/\s+/g, ' ').trim()).find(t => t.length < 41 && t !== t.toLowerCase() && [t, t.replace(/^the\s+/i, ''), t.replace(/&/g, '')].some(x => plainName(x) === plainName(titleWord))) || TITLE; };   // 1.33 #1

  const roots = () => {
    const r = [document];
    const EXT = /^(grammarly|lt-|loom-|honey-|dashlane|lastpass|bitwarden|com-1password|onepassword|enpass|plasmo-|wxt-)/i;
    const walk = root => root.querySelectorAll('*').forEach(e => { if (e.shadowRoot && e !== hostEl && !EXT.test(e.tagName) && ![...e.attributes].some(a => /^data-(grammarly|lastpass|dashlane|bitwarden|1p-)/i.test(a.name))) { r.push(e.shadowRoot); walk(e.shadowRoot); } });
    walk(document);
    document.querySelectorAll('iframe').forEach(f => { try { if (f.contentDocument) r.push(f.contentDocument); } catch (e) { /* cross-site */ } });
    return r;
  };
  const labelFull = el => {
    const lt = el.labels && el.labels[0]; let own = '';   // 1.12: a label around a dropdown is not its choices; 1.29 #9: nor the help or the error in it
    if (lt) { const get = all => { const w = lt.ownerDocument.createTreeWalker(lt, 4); let n, t = ''; while ((n = w.nextNode())) { let p = n.parentElement, out = false; for (; p && p !== lt && !out; p = p.parentElement) out = /^(SELECT|TEXTAREA|SCRIPT|STYLE)$/.test(p.tagName) || !all && (/error|invalid|help|hint|descri|tooltip/i.test(p.getAttribute('class') || '') || /alert|status/.test(p.getAttribute('role') || '') || n.data.trim().length > 2 && red(p) && !red(lt)); if (!out) t += (/[a-z]$/.test(t) && /^[a-z]/.test(n.data) ? '' : ' ') + n.data; } return t; };
      own = lt.firstElementChild ? get(false) : lt.textContent; if (!own.replace(/[\s*:]/g, '')) own = get(true); }
    const by = own.trim() ? '' : (el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => { const x = id && el.getRootNode().getElementById && el.getRootNode().getElementById(id); return x && x !== el ? x.textContent : ''; }).join(' ');   // 1.13 #9
    const t = own.trim() || by.trim() || el.getAttribute('aria-label') ||
      el.placeholder || el.name || el.id || 'Field';
    return t.replace(/\s+/g, ' ').replace(/[*:]/g, '').replace(/\(required\)|\(optional\)/ig, '').trim() || 'Field';
  };
  const cut = (t, n) => { const a = Array.from(t); return a.length > n ? a.slice(0, n).join('').trim() : t; };   // 1.10.7 #7 whole characters
  const labelOf = el => cut(labelFull(el), 40);
  // v1.4.2: dates in US style (Solomon): date boxes hand over 1990-01-15 -> 01/15/1990
  const usDate = v => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); return m ? `${m[2]}/${m[3]}/${m[1]}` : v; };
  const cleanHeader = h => h.replace(/questions?/ig, 'Q').replace(/answers?/ig, 'A').trim() || 'Field';

  // v1.7.0 #3 strong password generator + fill the page's new-password boxes
  const genPw = (n = 20, R = {}) => {
    const four = R.dig ? ['0123456789'] : ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', R.noSym ? '' : (R.sym || SYMS)].filter(Boolean), all = four.join(''), sets = n >= 12 ? four.concat(four) : four;   // 1.31: two of each
    const r = new Uint32Array(n), sh = new Uint32Array(n); crypto.getRandomValues(r); crypto.getRandomValues(sh);
    const out = sets.map((x, i) => x[r[i] % x.length]);
    for (let i = sets.length; i < n; i++) out.push(all[r[i] % all.length]);
    for (let i = out.length - 1; i > 0; i--) { const j = sh[i] % (i + 1); [out[i], out[j]] = [out[j], out[i]]; }
    const L = out.findIndex(c => /[a-z]/i.test(c)); if (L > 0) [out[0], out[L]] = [out[L], out[0]];   // 1.31: some sites want a letter first
    return out.join('');
  };
  // v1.7.0 #5 a "current / old password" box marks a change-password page
  const isOld = el => (el.autocomplete || '').toLowerCase() === 'current-password' || /current|existing|(^|[^a-z])old|old ?(pass|pw)/.test((labelOf(el) + ' ' + el.name + ' ' + el.id).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase());   // 1.11 #9: not 'placeholder'
  let filling = false;   // 1.14 #1: boxes we fill ourselves do not decide which form you are using
  const setVal = (el, v) => { filling = true; try { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } finally { filling = false; } };

  // 1.12 #3: a PIN / SSN / card box drawn as a password box is not THE password
  const words = el => [labelOf(el), el.name || '', el.id || ''].join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  const isPin = el => /wi.?fi|router|(^|[^a-z])(pin|ssn)([^a-z]|$)|cvv|cvc|security code|social security|card.?(num|no([^a-z]|$))/.test(words(el));
  // 1.15 #1: the site's own "Show password" button turns the box into a text box: it is still the password
  const isPw = el => { const ty = (el.type || '').toLowerCase(); if (ty === 'password') return true; if (el.tagName !== 'INPUT' || ty !== 'text' || el.readOnly || el.disabled) return false;
    if (/(^|\s)(new|current)-password(\s|$)/i.test(el.autocomplete || '')) return true; const w = words(el); return /passw|contrase|(^|[^a-z])pwd([^a-z]|$)/.test(w) && !/wi.?fi|router|hint|question|answer|respuesta|one.?time|temporary|(^|[^a-z])otp|user ?name|e-?mail/.test(w); };
  const pwIn = root => [...root.querySelectorAll('input')].filter(isPw);
  const PRIVATE = /maiden|de soltera|(wi.?fi|router).{0,3}(pass|key|contrase)|passport|pasaporte|licen[sc]e.{0,3}(num|no([^a-z]|$)|key|id)|account.{0,3}(num|no([^a-z]|$))|n[u\u00fa]mero de cuenta|routing|(^|[^a-z])(iban|ein|itin|tin|dni|nie|nit|curp)([^a-z]|$)|tax.?(payer)?.?id|(api|access).?key|c[e\u00e9]dula|medicare|medicaid|(insurance|policy|national).{0,4}(id([^a-z]|$)|num)/;   // 1.29 #8: shown as dots, saved hidden
  // 1.31: a recovery, parent's or friend's email is not the one you log in with
  const isSecond = el => /(recover\w*|back.?up|secondary|alternat\w*|parent\S*|guardian\S*|emergency|spouse\S*|partner\S*|friend\S*|recipient\S*)[^.]{0,20}(e-?mail|correo)|(e-?mail|correo)[^.]{0,8}(recupera|respaldo|alternativ|secundari|padre|madre|tutor|amig)/i.test(words(el).replace(/\([^)]*\)?/g, ' '));
  const isAns = el => /answer|respuesta/.test(words(el));
  const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  // 1.12 #6: a log-in form and a sign-up form on one page: use only the one being filled in
  let pressed = null, typedIn;
  function otherForms() {
    const all = roots().flatMap(rt => pwIn(rt)).filter(vis), fs = [...new Set(all.map(b => b.form))];
    if (fs.length < 2) return new Set();
    const has = f => all.filter(b => b.form === f), isNew = f => has(f).length > 1 || has(f).some(b => /new-password/i.test(b.autocomplete || ''));
    const full = fs.filter(f => has(f).some(b => b.value));
    const use = pressed && fs.includes(pressed) ? pressed : typedIn !== undefined && fs.includes(typedIn) ? typedIn : [full.find(isNew), full[0], fs.find(isNew), fs[0]].find(f => f !== undefined);
    return new Set(fs.filter(f => f !== use));
  }
  // 1.12 #7: "user_first_name" / "user[city]" is a box ABOUT the user, not the username
  const NOTU = /(first|last|middle|full|given|family|sur)[ _\-\[\]]*name|phone|mobile|zip|postal|address|country|company|birth/;
  const about = s => s.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().replace(/^(user|login|account|member)[\[_.\-]+(?!(name|id|login|user|username|nick|nickname|handle|account)(\b|$))/, '');
  const isUser = (el, re) => { if ((el.autocomplete || '').toLowerCase() === 'username') return true; const h = [labelOf(el), el.name || '', el.id || ''].map(about).join(' ').replace(/\(?\bsin [^),.;]*\)?/g, ' ').replace(/n[uú]mero de usuari([oa])(?!s)/g, 'usuari$1'); return (re.test(h) || /usuari[oa]/.test(h) && !/tipo|clase|perfil|rol\b|completo|apellido|nombres|tel[eé]fono|m[oó]vil|celular|direcci|empresa|pa[ií]s|edad|foto|c[oó]digo|n[uú]mero/.test(h)) && !NOTU.test(h); };   // 1.20 #6, 1.21 #1
  // 1.12 #8: the first choice counts too, unless it is a "Select..." line
  function picked(el) {
    if (el.multiple) { const a = [...el.selectedOptions].filter(o => !o.disabled && o.text.trim()); return { v: cut(a.map(o => o.text.trim()).join(', '), 200), def: a.every(o => o.defaultSelected) }; }   // 1.32 #2
    const o = el.options[el.selectedIndex]; if (!o) return { v: '' };
    if (el.selectedIndex > 0) return { v: o.text };
    const near = roots().some(rt => pwIn(rt).some(b => vis(b) && b.form === el.form));
    if (!near || !o.value || o.disabled || !/[a-z0-9]/i.test(o.text) || /^\W*(select|choose|pick|please|none|any\b|all\b|seleccion|elige|elija|escoge)/i.test(o.text) || /lang|locale|currency|idioma/.test(words(el))) return { v: '' };
    return { v: o.text, def: true };
  }
  // 1.12 #9: recovery codes stand together in a list; whole codes only ("ab12c-de34f-gh56i", "1234 5678"), no words from the text around them
  function codesIn(text) {
    const RX = /\b(?:[a-z0-9]{4,6}(?:-[a-z0-9]{4,6})+|\d{4}[ \u00a0]\d{4}|\d{8,10}|(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{8,16})\b/gi; let best = null, run = null;
    const plain = c => /^[a-z0-9]+$/i.test(c) && /[a-z]/i.test(c);
    for (const m of text.matchAll(RX)) {
      const c = m[0].replace(/\u00a0/g, ' '); let mid = [], ok = false;
      if (run) {
        const gap = text.slice(run.end, m.index), last = run.c[run.c.length - 1];
        mid = plain(last) && plain(c) && last.length === c.length ? (gap.match(/[a-z]+/gi) || []).filter(x => x.length === c.length) : [];   // 1.14 #6: a code can be letters only
        ok = /^(?:[\s\d.,;:)(|*#\u2022\u00b7-]|copy)*$/i.test(mid.reduce((g, x) => g.replace(x, ' '), gap)) && (!plain(c) || plain(last) && last.length === c.length);
      }
      if (!ok) { run = { c: [], at: m.index }; mid = []; }
      run.c.push(...mid, c); run.end = m.index + m[0].length; if (!best || run.c.length > best.c.length) best = { c: run.c.slice(), at: run.at, end: run.end };
    }
    if (!best) return '';
    if (best.c.every(plain)) {   // the first or last code can be letters only too: same length, same small / capital letters, alone on its line
      const L = best.c[0].length, all = best.c.join(''), low = all === all.toLowerCase(), up = all === all.toUpperCase(), fits = x => x && (low ? x === x.toLowerCase() : up && x === x.toUpperCase());
      const a = new RegExp(`(?:^|\\n)[\\s\\d.)]*([a-z]{${L}})\\s+(?:\\d{1,2}[.)]\\s*)?$`, 'i').exec(text.slice(0, best.at)), z = new RegExp(`^\\s+(?:\\d{1,2}[.)]\\s*)?([a-z]{${L}})\\s*(?:\\n|$)`, 'i').exec(text.slice(best.end));
      if (a && fits(a[1])) best.c.unshift(a[1]); if (z && fits(z[1])) best.c.push(z[1]);
    }
    const c = [...new Set(best.c)]; return c.length >= 5 && c.some(x => /\d/.test(x)) ? c.slice(0, 20).join(c.some(x => x.includes(' ')) ? ', ' : ' ') : '';
  }

  // v1.8.0 #7 read the site's password rules (box attributes, passwordrules, page text)
  const SYMS = '!@#$%^&*-_=+?';
  function symRule(text) {   // 1.20 #5: "Allowed special characters: ! @ # $" -> {yes} ; "symbols < > & are not allowed" -> {no}
    const S = '[!-\\/:-@\\[-`{-~]', run = new RegExp(`${S}(?:(?:[ \\u00a0]|, ?|,? (?:and|or|y|o) )*${S})+`, 'g');
    for (const line of text.replace(/\b(?:e\.g|i\.e)\.?,?/gi, '').split('\n')) {
      const at = line.search(/special char|symbols?\b|caracteres especiales|s[ií]mbolo/i); if (at < 0) continue;
      for (const m of line.slice(at).matchAll(run)) {
        const i = at + m.index, rest = line.slice(i + m[0].length).split(/[.\n]/)[0], before = line.slice(0, i).split(/\.\s/).pop();
        let c = m[0].replace(/ (?:and|or|y|o) /g, ' ').replace(/^[:(\s]+(?=.)/, '').replace(/[.\s]+$/, ''); if (/\($|\(\s*(e\.?g\.?|such as|like)?[,.\s]*$/i.test(before) || /^\(/.test(m[0])) c = c.replace(/\).*$/, '');
        if (/[^,\s],\s/.test(c)) c = c.replace(/,/g, '');
        c = [...new Set(c.replace(/[\s"'`\\<>]/g, ''))]; const all = [...new Set(m[0].replace(/\s/g, ''))];
// 1.21 #4: "cannot be your email and must include (!@#)" and "(!@#), no spaces" are signs the site WANTS
        const NEG = /(?:\bnot\b|cannot|can.?t\b|don.?t\b|never|avoid|without|except|\bno (?!other)|\bsin\b|\bno se\b)(?:\s+(?:be|use|contain|include|have|allow\w*|permit\w*|accept\w*|puede\w*|debe\w*|usar|contener|incluir))*/gi;
        const neg = [...before.matchAll(NEG)].pop(), then = neg ? before.slice(neg.index + neg[0].length) : '';
        if (neg && !/\b(must|should|needs?|at least|include|includes|requires?|required|one|allowed|debe|al menos|incluy\w*|incluir|permitid\w*)\b/i.test(then) || /^[\s)"'.]*(?:(?:special )?(?:characters?|symbols?|signs?) )?(?:(?:are|is|will be|may|can) )?(?:not\b|cannot|can.?t\b|aren.?t\b|no se |no est)/i.test(rest)) return { no: all };
        if (c.length >= 2) return { yes: c.join('') };
      }
    }
    return {};
  }
  function pwRules() {
    const skip = otherForms();
    const box = roots().flatMap(rt => pwIn(rt)).find((el, i, a) => !isOld(el) && vis(el) && !skip.has(el.form) && (!isPin(el) || a.every(isPin)));
    const R = { min: 0, max: 0, noSym: false, sym: '' };
    let m;
    if (box) {
      if (box.minLength > 0) R.min = box.minLength;
      if (box.maxLength > 0) R.max = box.maxLength;
      const pr = box.getAttribute('passwordrules') || '';
      if ((m = /minlength:\s*(\d+)/i.exec(pr))) R.min = +m[1];
      if ((m = /maxlength:\s*(\d+)/i.exec(pr))) R.max = +m[1];
      if ((m = /allowed:[^;]*\[([^\]]+)\]/i.exec(pr))) R.sym = m[1]; else if (/allowed:/i.test(pr) && !/special/i.test(pr)) R.noSym = true;
    }
    // 1.14 #2: "Username: 3 to 6 characters" is not a rule for the password
    let other = false; const keep = [];
    for (const s of (((box && box.closest('form')) || document.body).innerText || '').split(/\n+|[.;!?]\s+/)) {
      const pi = s.search(/pass|contrase/i), num = s.search(/\d/), oi = s.search(/user ?name|user ?id|usuario|login|nick|(?:display|screen|first|last|full|company) name|zip|postal|phone|\bpin\b/i);
      if (pi >= 0) { other = false; keep.push(oi >= 0 && oi < pi ? s.slice(pi) : s); continue; }
      if (oi >= 0 && (num < 0 || oi < num)) { other = true; continue; }
      if (/e-?mail/i.test(s)) other = false;
      if (!other) keep.push(s);
    }
    if (box && box.closest('form')) { const inF = box.closest('form').innerText || ''; (document.body.innerText || '').split(/\n+/).forEach(l => { if (l.length < 200 && /pass|contrase/i.test(l) && /\d/.test(l) && !inF.includes(l)) keep.push(l); }); }   // 1.31: the rules stand beside the form
    const t = keep.join(' . ').replace(/\s+/g, ' ');
    {   // 1.31: more ways to say how long
      const U = '\\s*-?\\s*(?:alpha-?numeric )?(?:characters?|chars?\\b|caracteres|letters|digits|numbers|symbols|letras|d[ií]gitos)', get = re => { const x = new RegExp(re, 'i').exec(t); return x ? x.slice(1).map(Number) : null; };
      const own = keep.filter(x => /pass|contrase|\bpin\b/i.test(x)).join(' . ');
      R.dig = !!box && (/(?:^|[^a-z])only (?:use |contain |have |be )?(?:numbers|digits)\b(?! (?:and|or))|(?<!letters (?:and|or|&) )\b(?:numbers|digits) only|\d{1,2}[- ]digit (?:number|pin|code|password)|s[oó]lo n[uú]meros/i.test(own) || /^\^?(?:\\d|\[0-9\])(?:[{+*][^a-z]*)?\$?$/.test(box.pattern || '') || /(^|[^a-z])pin([^a-z]|$)/.test(words(box)));
      if (R.dig) { const d = /(\d{1,2})[- ]?digits?\b/i.exec(own); if (d && +d[1] >= 4) { R.min = R.min || +d[1]; R.max = R.max || +d[1]; } }
      const two = get('(\\d{1,2})\\s*(?:-|–|to|and)\\s*(\\d{1,3})' + U); if (two && two[1] >= 8 && two[0] < two[1]) { R.min = R.min || two[0]; R.max = R.max || two[1]; }
      const top = get('(?:max(?:imum)?(?: length)?(?: of| is)?:?|(?:not|cannot|can.t) (?:be )?(?:more|longer|greater) than|not exceed)\\s*(\\d{1,3})' + U) || get('max(?:imum)? length(?: of| is)?:?\\s*(\\d{1,3})') || get('(\\d{1,3})' + U + ',?\\s*(?:max|limit)'); if (top && top[0] >= 8) R.max = R.max || top[0];
      const lt = new RegExp('(.{0,14})\\b(?:(?:less|fewer|shorter) than|under|menos de)\\s*(\\d{1,3})' + U + '(.{0,30})', 'i').exec(t); if (lt && +lt[2] > 8 && !/\b(?:not?|never|cannot|sin)\b|n.t\b/i.test(lt[1]) && !/^[^.]*\b(?:not|reject|refus|weak|too|won.t|can.t)\b/i.test(lt[3])) R.max = R.max || +lt[2] - 1;
      const ex = get('(?:exactly|must be|should be|must have|must contain)\\s*(?:exactly )?(\\d{1,2}) characters?\\b(?!,? (?:or |min|and (?:up|above)))'); if (ex && ex[0] >= 8 && !R.min && !R.max) R.min = R.max = ex[0];
      if (/\d\s*(?:-|–|to|and)\s*\d+ letters and numbers|(?<!non[- ]?)\balpha-?numeric/i.test(t) && !/symbol|special/i.test(t)) R.noSym = true;
    }
    if ((m = /(\d{1,2})\s*(?:-|–|to)\s*(\d{1,3})\s*characters/i.exec(t)) && +m[2] >= 8) { R.min = R.min || +m[1]; R.max = R.max || +m[2]; }
    if ((m = /(?:at least|minimum(?: of)?)\s*(\d{1,2})\s*characters/i.exec(t))) R.min = R.min || +m[1];
    if ((m = /(?:no more than|at most|maximum(?: of)?|up to)\s*(\d{1,3})\s*characters/i.exec(t)) && +m[1] >= 8) R.max = R.max || +m[1];
    const ch = '\\s*(?:characters|chars?\\b|caracteres)', num = re => { const x = new RegExp(re, 'i').exec(t); return x ? x.slice(1).map(Number) : null; };   // 1.13 #12
    const bt = num('between\\s*(\\d{1,2})\\s*(?:and|-|to)\\s*(\\d{1,3})' + ch), mx = num('(?:max(?:imum)?(?: length)?(?: of| is)?:?|not exceed|no longer than)\\s*(\\d{1,3})' + ch) || num('(\\d{1,3})' + ch + '\\s*(?:max|or (?:less|fewer))'), mn = num('min(?:imum)?(?: length)?(?: of| is)?:?\\s*(\\d{1,2})' + ch) || num('(\\d{1,2})\\s*(?:\\+|or more)' + ch) || num('(\\d{1,2})' + ch + '\\s*(?:min|or (?:more|longer))');
    const es = num('(?:entre|de)\\s*(\\d{1,2})\\s*(?:y|a|e|-)\\s*(\\d{1,3})' + ch), esx = num('(?:m[aá]ximo(?: de)?:?|hasta|no m[aá]s de)\\s*(\\d{1,3})' + ch), esn = num('(?:m[ií]nimo(?: de)?:?|al menos|por lo menos)\\s*(\\d{1,2})' + ch);   // 1.21 #8
    if (es && es[1] >= 8) { R.min = R.min || es[0]; R.max = R.max || es[1]; }
    if (esx && esx[0] >= 8) R.max = R.max || esx[0];
    if (esn) R.min = R.min || esn[0];
    if (bt && bt[1] >= 8) { R.min = R.min || bt[0]; R.max = R.max || bt[1]; }
    if (mx && mx[0] >= 8) R.max = R.max || mx[0];
    if (mn) R.min = R.min || mn[0];
    if (R.max && R.min > R.max) R.min = 0;
    if (!R.sym && !R.noSym) { const y = symRule(((box && box.closest('form')) || document.body).innerText || ''); if (y.yes) R.sym = y.yes; else if (y.no) { R.sym = [...SYMS].filter(x => !y.no.includes(x)).join(''); if (!R.sym) R.noSym = true; } }
    if (/(?:no|without|cannot (?:contain|use|include)|can't (?:contain|use|include)) (?:any )?(?:special characters|symbols)|letters and numbers only|only letters and numbers|(?:no se (?:permiten?|aceptan?|admiten?)|sin) (?:los )?(?:caracteres especiales|s[ií]mbolos)|s[oó]lo letras y n[uú]meros/i.test(t)) R.noSym = true;
    return R;
  }
  function makePw() {
    const R = pwRules(); let n = R.dig ? 12 : 20;
    if (R.max && n > R.max) n = R.max;
    if (R.min && n < R.min) n = R.min;
    const pw = genPw(n, R);
    const ask = R.min && R.max ? (R.min === R.max ? `${R.min}` : `${R.min}–${R.max}`) : R.min ? `at least ${R.min}` : R.max ? `at most ${R.max}` : '';
    return { pw, desc: `${n}-character password${R.dig ? ', numbers only' : R.noSym ? ', letters and numbers only' : ''}${ask ? ` (the site asks for ${ask} characters)` : ''}` };
  }
  // v1.8.0 #8 my sign-up email + alias (kept only in Tampermonkey storage on this PC; never in this script)
  const ALIAS_OK = /@(gmail|googlemail|outlook|hotmail|live|icloud|me|proton|protonmail|pm|fastmail)\./i;
  function fillEmail(v) {
    let n = 0; const skip = otherForms(), boxes = [];
    for (const root of roots()) root.querySelectorAll('input').forEach(el => {
      const type = (el.type || '').toLowerCase(), r = el.getBoundingClientRect();
      if (!r.width || !r.height || !['email', 'text', ''].includes(type)) return;
      if (type === 'email' || /email/.test((el.autocomplete || '').toLowerCase()) || /e-?mail/i.test(labelOf(el) + ' ' + el.name + ' ' + el.id)) boxes.push(el);
    });
    // 1.13 #14: the form with the password box, else every form but the newsletter one
    const pf = new Set(roots().flatMap(rt => pwIn(rt)).filter(b => vis(b) && !skip.has(b.form)).map(b => b.form)), inPf = (a => a.some(el => !isSecond(el)) ? a.filter(el => !isSecond(el)) : a)(boxes.filter(el => pf.has(el.form)));
    const news = el => /newsletter|subscri|mailing.?list/i.test(words(el) + ' ' + (el.form ? el.form.id + ' ' + el.form.className + ' ' + (el.form.innerText || '').slice(0, 300) : '')), rest = boxes.filter(el => !news(el));
    (inPf.length ? inPf : rest.length ? rest : boxes).forEach(el => { setVal(el, v); n++; });
    return n;
  }
  // 1.33 #2: the 6 digits an authenticator app would show right now
  async function codeNow(key, t = Date.now()) {
    const k = String(key || '').replace(/[\s=-]/g, '').toUpperCase(); if (otpOdd || !/^[A-Z2-7]{16,}$/.test(k) || !(window.crypto && crypto.subtle)) return '';
    if (/otpauth:\/\/[^\s"'<]*[?&](?:amp;)?(digits=(?!6\b)|period=(?!30\b)|algorithm=(?!SHA-?1\b))/i.test(document.documentElement.innerHTML)) return '';
    let bits = ''; for (const c of k) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
    const raw = new Uint8Array(Math.floor(bits.length / 8)).map((_, i) => parseInt(bits.slice(i * 8, i * 8 + 8), 2)), msg = new DataView(new ArrayBuffer(8)); msg.setUint32(4, Math.floor(t / 30000));
    const h = new Uint8Array(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']), msg.buffer)), o = h[19] & 15;
    return String((((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) >>> 0) % 1000000).padStart(6, '0');
  }
  async function tickCode() {
    clearTimeout(tickCode.t); const el = isOpen() && ui.querySelector('#otp'), r = rows.find(x => x.id === 'TOTP Secret Key'); if (!el || !r) return;
    const c = await codeNow(r.v).catch(() => ''); if (!el.isConnected) return; el.hidden = !c;
    if (c && el.dataset.c !== c) { el.dataset.c = c; el.querySelector('b').textContent = c.slice(0, 3) + ' ' + c.slice(3); }
    tickCode.t = setTimeout(tickCode, 1000);
  }
  // 1.33 #3 #4: "gmial.com", "gmail.con": the address you most likely meant
  function mailFix(v) {
    const m = /^([^@\s]+)@([^@\s]+)$/.exec(String(v || '').trim()); if (!m) return ''; const d = m[2].toLowerCase(), BIG = ['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com', 'comcast.net', 'verizon.net', 'optonline.net'];
    if (BIG.includes(d) || /^(ymail|mail|email|rocketmail|aol|live|msn|me|gmx|proton|protonmail)\.(com|me|net)$/.test(d)) return '';
    const near = (a, b) => { if (Math.abs(a.length - b.length) > 1) return false; let i = 0; while (i < a.length && a[i] === b[i]) i++; const A = a.slice(i), B = b.slice(i); return A.slice(1) === B || A === B.slice(1) || A.slice(1) === B.slice(1) || A[0] === B[1] && A[1] === B[0] && A.slice(2) === B.slice(2); };
    const hit = BIG.find(b => near(d, b)) || (/\.(con|cmo|ocm|comm|vom|xom)$/.test(d) ? d.replace(/\.[a-z]+$/, '.com') : ''); return hit ? m[1] + '@' + hit : '';
  }
  function chipsHTML() {
    const me = GM_getValue('myEmail', '');
    if (!me) return `<div class="chips"><button class="chip" data-mail="set" title="Save your usual sign-up email once (kept only in Tampermonkey on this PC). Then one click fills it in, plus a +site alias for Gmail / Outlook.">Add my usual email…</button></div>`;
    const at = me.lastIndexOf('@'), tag = titleWord.toLowerCase().replace(/[^a-z0-9]/g, ''), alias = me.slice(0, at) + '+' + tag + me.slice(at);
    return `<div class="chips"><button class="chip" data-mail="${esc(me)}" title="Use ${esc(me)}">${esc(me)}</button>` +
      (ALIAS_OK.test(me) && tag ? `<button class="chip" data-mail="${esc(alias)}" title="Same inbox; the +${esc(tag)} shows which site used it">+${esc(tag)}</button>` : '') +
      `<button class="chip ghost" data-mail="set" title="Change my sign-up email">Change</button></div>`;
  }
  // v1.8.0 #2 is the Downloads watcher running? (http://127.0.0.1:8791/status: on/off + vault only)
  function autoStatus(cb) {
    if (typeof GM_xmlhttpRequest !== 'function') return cb(null);
    GM_xmlhttpRequest({ method: 'GET', url: 'http://127.0.0.1:8791/status', timeout: 1200,
      onload: r => { try { cb(JSON.parse(r.responseText)); } catch (e) { cb(null); } }, onerror: () => cb(null), ontimeout: () => cb(null) });
  }

  // v1.9.0 #3 security answers: random words, not real facts (Enpass keeps them)
  const WORDS = 'amber anchor apple arrow aspen badge banjo beacon birch bison cactus canyon cedar cobalt comet copper coral crane delta ember falcon fennel fjord flint galaxy garnet ginger glacier harbor hazel heron indigo iris ivory jasper juniper kayak kettle lagoon lemon lilac linen lotus maple marble meadow mesa mint nectar nickel oasis olive onyx orbit otter pepper pine plum prism quartz quill raven reef ribbon saffron sage satin sierra slate spruce summit tango thistle topaz tulip velvet walnut willow zephyr'.split(' ');
  function answerPhrase() { const r = crypto.getRandomValues(new Uint32Array(3)); return `${WORDS[r[0] % WORDS.length]}-${WORDS[r[1] % WORDS.length]}-${10 + r[2] % 90}`; }
  const QW = /question|pregunta/i, SECW = /secur|secret|challenge|recover|seguridad/i;   // 1.10.7 #1
  const isQ = (el, hint) => QW.test(hint) && (el.tagName === 'SELECT' || SECW.test(hint));
  const hasQ = () => roots().some(rt => [...rt.querySelectorAll('select,input,textarea')].some(el => isQ(el, labelOf(el) + ' ' + el.name + ' ' + el.id)));
  const ansHint = el => /answer|respuesta/i.test(labelOf(el) + ' ' + el.name + ' ' + el.id);
  const isConf = el => /confirm|repeat|re-?enter|re-?type|\bagain\b/i.test(labelOf(el) + ' ' + el.name + ' ' + el.id);   // 1.14 #4
  const ansEls = (skip = otherForms(), conf = false) => roots().flatMap(rt => [...rt.querySelectorAll('input,textarea')]).filter(el => { const r = el.getBoundingClientRect(); return r.width && r.height && !skip.has(el.form) && ['text', 'password', '', 'textarea'].includes((el.type || '').toLowerCase()) && ansHint(el) && (conf || !isConf(el)); });
  // v1.9.0 #2 2FA QR code -> TOTP key (jsQR, pinned by hash in @require)
  let qrKey = '', qrBusy = false;
  const QR = () => (typeof jsQR === 'function' ? jsQR : (self.jsQR || window.jsQR || null));
  let otpOdd = false;   // a key with its own digits / time: no code shown
  function keyFrom(txt) { otpOdd = /[?&](digits=(?!6\b)|period=(?!30\b)|algorithm=(?!SHA-?1\b))/i.test(txt || ''); const m = /^otpauth:\/\/[^?]*\?(?:.*&)?secret=([A-Z2-7=]+)/i.exec(txt || ''); return m ? m[1].replace(/=+$/, '').toUpperCase() : ''; }
  function decodeImg(src) {
    const dec = QR(); if (!dec) return '';
    const W = Math.min(800, src.naturalWidth || src.width), H = Math.min(800, src.naturalHeight || src.height);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.drawImage(src, 0, 0, W, H);
    const r = dec(x.getImageData(0, 0, W, H).data, W, H); return r ? keyFrom(r.data) : '';
  }
  const loadImg = url => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; });
  function viaGM(url) {
    return new Promise(ok => typeof GM_xmlhttpRequest !== 'function' ? ok(null) : GM_xmlhttpRequest({ method: 'GET', url, responseType: 'blob', timeout: 5000,
      onload: r => ok(r.response ? URL.createObjectURL(r.response) : null), onerror: () => ok(null), ontimeout: () => ok(null) }));
  }
  async function findQR() {
    if (qrKey || qrBusy || !QR() || !/(authenticator|2fa|two.factor|qr|scan)/i.test(document.body.innerText)) return qrKey;
    qrBusy = true;
    try {
      const sq = el => { const r = el.getBoundingClientRect(); return r.width >= 60 && r.height >= 60 && Math.abs(r.width - r.height) < r.width * 0.25; };
      for (const el of roots().flatMap(rt => [...rt.querySelectorAll('img,canvas,svg')]).filter(sq).slice(0, 12)) {
        let k = '';
        try {
          if (el.tagName === 'CANVAS') k = decodeImg(el);
          else if (el.tagName.toLowerCase() === 'svg') { const u = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(el)], { type: 'image/svg+xml' })); k = decodeImg(await loadImg(u)); URL.revokeObjectURL(u); }
          else { try { k = decodeImg(el); } catch (e) { const u = await viaGM(el.currentSrc || el.src); if (u) { k = decodeImg(await loadImg(u)); URL.revokeObjectURL(u); } } }
        } catch (e) { /* unreadable picture: skip */ }
        if (k) { qrKey = k; break; }
      }
    } finally { qrBusy = false; }
    return qrKey;
  }

  // v1.10.0 #5 password strength (length + character types + very common passwords)
  const COMMON = /^(pass|password|contrasena|qwerty|qwertyuiop|asdfgh|abc|letmein|welcome|bienvenido|iloveyou|teamo|admin|administrator|monkey|dragon|football|futbol|baseball|sunshine|princess|princesa|master|shadow|superman|batman|login|hello|hola|secret|test|changeme|summer|winter|spring|autumn|january|february|march|april|june|july|august|september|october|november|december)$/;
  // 1.32 #5 #6 #7: why it is weak, in words
  function weakWhy(pw, R = rows) {
    const low = pw.toLowerCase(), sw = low.replace(/[^a-z]+$/, '').replace(/@/g, 'a').replace(/\$/g, 's').replace(/0/g, 'o').replace(/3/g, 'e').replace(/(?<=[a-z])1(?=[a-z])/g, 'i'), core = t => t.replace(/^[^a-z]+|[^a-z]+$/g, '');
    const w = [core(low), core(sw)].find(t => COMMON.test(t)); if (w) return `it is built on \u201c${w}\u201d, one of the first things people try`;
    const mine = R.filter(r => r.h === 'Username' || r.h === 'Email').map(r => (r.v || '').split('@')[0].toLowerCase()).find(u => u.length > 3 && low.includes(u)); if (mine) return 'your login name is in it';
    const dig = low.replace(/\D/g, ''), own = R.filter(r => r.g === 'extra' && r.v).some(r => { const h = (r.full || '') + ' ' + r.h, n = r.v.replace(/\D/g, '');   // 1.33 #5
      if (/(first|last|middle|full|given|family|sur)[ _-]?name|^\W*name\b|nombre|apellido/i.test(h)) return r.v.toLowerCase().split(/[^a-z\u00c0-\u024f]+/).some(w => w.length > 3 && low.includes(w));
      if (/birth|nacimiento|\bdob\b/i.test(h)) return n.length > 5 && (dig.includes(n) || n.length === 8 && dig.includes(n.slice(0, 4) + n.slice(6)));
      return /phone|mobile|\bcell|\btel|celular|m[o\u00f3]vil/i.test(h) && n.length > 6 && dig.includes(n.slice(-7)); });
    if (own) return 'your name, birthday or phone number is in it';
    if (plainName(titleWord).length > 3 && core(sw) === plainName(titleWord)) return 'it is the name of this site';
    let run = 0, lost = 0; for (let i = 1, dir = null; i < low.length; i++) { const d = low.charCodeAt(i) - low.charCodeAt(i - 1), k = /[a-z0-9]{2}/.test(low.slice(i - 1, i + 1)) ? Math.abs(d) < 2 : d === 0; if (k && (dir === null || d === dir)) { dir = d; run++; } else { if (run > 1) lost += run; run = k ? 1 : 0; dir = k ? d : null; } } if (run > 1) lost += run;
    if (low.length > 7 && low.length - lost < 9 && lost > 3) return 'it mostly repeats or counts up';
    return '';
  }
  function strength(pw, R) {
    const L = pw.length, C = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(r => r.test(pw)).length, bad = L ? weakWhy(pw, R) : '', gap = /^\s|\s$/.test(pw) ? ` <b>Check:</b> it ${/^\s/.test(pw) ? 'starts' : 'ends'} with a space.` : '';   // 1.33 #6
    const lvl = !L ? '' : (L < 10 || C <= 1 || bad) ? 'weak' : (L >= 14 && C >= 3) ? 'strong' : 'ok';
    const why = bad || `${L} character${L === 1 ? '' : 's'}, ${C} kind${C === 1 ? '' : 's'} of character`;
    return { lvl, why, html: !lvl ? '' : lvl === 'weak'
      ? `<b>Weak</b>: ${esc(why)}. ${open.made ? 'Change it on the site when you can.' : '<button class="link" id="mk">Make a strong one</button>'}${gap}`
      : `<b>${lvl === 'strong' ? 'Strong' : 'OK'}</b>: ${why}.${gap}` };
  }
  const strNote = pw => { const S = strength(pw); return S.lvl ? `<div class="hint ${S.lvl}" id="pws">${svg(S.lvl === 'weak' ? 'warn' : 'check', 13)}<span>${S.html}</span></div>` : ''; };   // 1.10.4 #12 under the Password row
  // v1.10.0 #10 username suggestion (same word list as the random answers)
  function userPhrase() { const r = crypto.getRandomValues(new Uint32Array(3)); return `${WORDS[r[0] % WORDS.length]}_${WORDS[r[1] % WORDS.length]}${10 + r[2] % 90}`; }
  const userEls = (skip = otherForms()) => roots().flatMap(rt => [...rt.querySelectorAll('input')]).filter(el => {
    const t = (el.type || '').toLowerCase(), r = el.getBoundingClientRect(), hint = (labelOf(el) + ' ' + el.name + ' ' + el.id).toLowerCase();
    return r.width && r.height && !skip.has(el.form) && ['text', ''].includes(t) && !/e-?mail/.test(hint) && isUser(el, /user|login|screen ?name|nick/);
  });
  function fillPage(pw) {
    let n = 0;
    const skip = otherForms(), all = roots().flatMap(rt => pwIn(rt)).filter(el => vis(el) && !isOld(el) && !isAns(el) && !skip.has(el.form)), main = all.filter(el => !isPin(el));
    (main.length ? main : all).forEach(el => { setVal(el, pw); n++; });
    if (open.pre && n) open.pre = Object.assign({}, open.pre, { password: pw, mismatch: false });
    return n;
  }

  const LOGIN = /log.?in|sign.?in|iniciar sesi|\b(entrar|acceder|ingresar)\b/i;   // 1.11 #10
  function scan() {
    const out = { username: '', email: '', password: '', totp: '', qs: [], as: [], custom: [] };
    const pw = [], olds = [], pins = [], bits = [], qd = [], skip = otherForms();
    // 1.13 #4: a hidden log-in form (closed pop-up) next to a visible sign-up form is not what you typed
    const pwShown = roots().flatMap(rt => pwIn(rt)).filter(vis), shownForms = new Set(pwShown.map(b => b.form));
    const ghost = el => pwShown.length > 0 && !vis(el) && (isPw(el) || !shownForms.has(el.form));
    const ansAll = ansEls().length;
    for (const root of roots()) {
      root.querySelectorAll('input, select, textarea').forEach(el => {
        const type = isPw(el) ? 'password' : (el.type || '').toLowerCase(), ac = (el.autocomplete || '').toLowerCase();
        if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image', 'reset', 'range', 'color', 'search'].includes(type)) return;
        if (skip.has(el.form) || ghost(el)) return;
        if (pwShown.length && !shownForms.has(el.form) && (/(^|[^a-z])search|buscar|newsletter|subscri|language|locale|currency|idioma|moneda/.test(words(el)) || (el.form && (el.form.getAttribute('role') === 'search' || /newsletter|subscri/i.test(el.form.id + ' ' + el.form.className))))) return;   // 1.15 #4: belongs to the page, not to the sign-up form
        const sel = el.tagName === 'SELECT' ? picked(el) : null, v = type === 'password' ? el.value || '' : usDate((sel ? sel.v : (el.value || '')).trim()), lab = labelOf(el), hint = (lab + ' ' + el.name + ' ' + el.id).toLowerCase();
        if (/answer|respuesta/.test(hint) && isConf(el) && out.as.length) return;   // 1.14 #4: the same answer typed twice
        const isA = /answer|respuesta/.test(hint) && (type === 'password' || out.qs.length > out.as.length || SECW.test(hint));
        if (!v) {   // 1.13 #5: an empty question or answer keeps its place, so the next answer is not filed under it
          if (el.tagName === 'SELECT' ? isQ(el, hint) : ansAll && isQ(el, hint)) { if (vis(el)) { out.qs.push(''); qd.push(false); } } else if (isA && vis(el)) out.as.push('');
          return;
        }
        if (ac.includes('one-time-code')) return;
        if (el.maxLength === 1 && type === 'password' && vis(el)) { bits.push(v); return; }   // 1.31: a PIN, one digit per box
        if (el.maxLength === 1 && [...root.querySelectorAll('input')].filter(x => x.maxLength === 1).length > 3) return;   // 1.30 #6
        if (el.tagName === 'INPUT' && /^[a-z0-9 -]{4,10}$/i.test(v) && /(verification|confirmation|sms|e-?mail|one.?time|2fa|authentication) code|[4-8].?digit code|code (we|you)|(^|[^a-z])otp([^a-z]|$)|one.?time.?pass/.test((words(el) + ' ' + labelFull(el)).toLowerCase())) return;   // 1.15 #3: works once, not worth keeping
        if (/captcha|(?:type|enter) the (?:characters|letters|text|code) (?:you see|in the (?:picture|image)|shown|below)/.test(hint + ' ' + labelFull(el).toLowerCase()) || (el.tagName === 'TEXTAREA' && (el.readOnly || el.disabled || /terms|conditions|agreement/.test(hint)))) return;   // 1.13 #15
        if (isQ(el, hint) && el.tagName !== 'SELECT' && !ansAll) {   // 1.13 #6: "Security question: mother's maiden name" with ONE box: the label is the question, the box is the answer
          const full = labelFull(el), ask = full.replace(/^\W*(?:security|secret|challenge|recovery)?\s*(?:question|pregunta)(?: de seguridad)?\s*#?\d*\s*[-\u2013.]?\s*/i, '').trim();
          while (out.qs.length < out.as.length) { out.qs.push(''); qd.push(false); } while (out.as.length < out.qs.length) out.as.push('');
          out.qs.push(cut(ask || full, 200)); qd.push(false); out.as.push(v); return;
        }
        if (isA) {   // 1.13 #7: "What was your first pet?" above the answer box is the question
          const full = labelFull(el), i = out.as.length;
          if (!out.qs[i] && !/answer|respuesta/i.test(full) && ![el.name, el.id, 'Field'].includes(full)) { while (out.qs.length <= i) { out.qs.push(''); qd.push(false); } out.qs[i] = cut(full, 200); }
          out.as.push(v); return;
        }
        if (type === 'password' && isPin(el)) { if (vis(el)) pins.push({ h: cleanHeader(lab), v, s: true, full: labelFull(el) }); return; }
        if (type === 'password') { (isOld(el) ? olds : pw).push(v); return; }
        if (isQ(el, hint)) { out.qs.push(v); qd.push(!!(sel && sel.def)); return; }
        if (!out.username && type !== 'email' && ac !== 'email' && !/e-?mail/.test(hint) && isUser(el, /user|login|screen ?name/)) { out.username = v; return; }
        if (!out.email && !isSecond(el) && (type === 'email' || ac === 'email' || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v))) { out.email = v; return; }
        if (!out.username && !sel && isUser(el, /user|login|screen ?name/)) { out.username = v; return; }
        // v1.1: extra fields only if a person can see them (Walmart's hidden 'Move assistant' slider)
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') return;
        const bare = [el.name, el.id, 'Field'].includes(labelFull(el)), bit = !sel && el.maxLength > 1 && el.maxLength < 5 && /^\d+$/.test(v), pre = out.custom[out.custom.length - 1];   // 1.31: one number in two or three boxes
        if (bit && bare && pre && pre.bit && pre.box.form === el.form && pre.n < 3 && pre.box.compareDocumentPosition(el) & 4) { pre.n++; pre.v += (pre.box.maxLength === 2 ? '/' : '-') + v; return; }
        const over = bit && bare && el.parentElement ? [...el.parentElement.childNodes].filter(n => n.nodeType === 3).map(n => n.data.trim()).find(x => /[a-z]{3}/i.test(x)) : '';
        out.custom.push({ bit, n: 1, box: el, h: cleanHeader(over ? cut(over.replace(/[:*\s]+$/, ''), 40) : lab), v, def: !!(sel && sel.def), s: /answer|respuesta/.test(hint) || /(^|[^a-z])(pin|ssn)([^a-z]|$)|secret|passcode|cvv|cvc|security code|social security|card.?(num|no([^a-z]|$))/.test(hint) || /^cc-(number|csc)/.test(ac) || PRIVATE.test(hint), p: PRIVATE.test(hint) && !/secret|passcode|cvv|cvc|security code|social security|(^|[^a-z])(pin|ssn)([^a-z]|$)|card/.test(hint), full: labelFull(el), ph: type === 'tel' || /phone|mobile|(^|[^a-z])cell|celular|tel[e\u00e9]fono/.test(hint), either: /e-?mail/.test(hint) && !isSecond(el), second: isSecond(el) });
      });
    }
    for (const root of roots()) root.querySelectorAll('input[type=radio]:checked').forEach(el => {   // 1.32 #1: Personal / Business
      if (skip.has(el.form) || ghost(el) && !(el.labels && el.labels[0] && vis(el.labels[0])) || !vis(el) && !(el.labels && el.labels[0] && vis(el.labels[0]))) return;
      if (pwShown.length && !shownForms.has(el.form)) return;
      const set = el.closest('fieldset,[role=radiogroup]'), lg = set && set.querySelector('legend'), by = set && (set.getAttribute('aria-labelledby') || '').split(/\s+/).map(i => i && root.getElementById && root.getElementById(i)).filter(Boolean).map(x => x.textContent).join(' ');
      const nm = (el.name || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').trim(), ask = (lg && lg.textContent || by || set && set.getAttribute('aria-label') || (/^[a-z][a-z ]{3,30}$/i.test(nm) ? nm.charAt(0).toUpperCase() + nm.slice(1).toLowerCase() : '')).replace(/\s+/g, ' ').replace(/[*:]/g, '').trim();
      const v = labelFull(el); if (!ask || !v || v === el.name || v === el.id || v === 'Field' || /shipping|delivery|payment|pay with|newsletter|e-?mails? (from|about)|contact me|language|currency|theme|cookie|rating|agree|terms|env[i\u00ed]o|entrega|pago|idioma|moneda/i.test(ask + ' ' + nm)) return;
      out.custom.push({ n: 1, box: el, h: cleanHeader(cut(ask, 40)), v: cut(v, 120), def: el.defaultChecked, s: false, full: ask });
    });
    while (out.as.length && !out.as[out.as.length - 1]) out.as.pop();
    while (out.qs.length && !out.qs[out.qs.length - 1]) { out.qs.pop(); qd.pop(); }
    if (bits.length > 3) { const h = bits.length / 2, a = bits.slice(0, h).join(''), b = bits.slice(h).join(''); (bits.length < 8 ? [bits.join('')] : a === b ? [a] : h % 1 ? [bits.join('')] : [a, b]).forEach(x => pins.push({ h: 'PIN', v: x, s: true, full: 'PIN' })); }
    if (!pw.length && !olds.length) pw.push(...pins.map(p => p.v));   // the site's only password is a PIN
    else pins.forEach(p => { if (!(/confirm|repeat|again|verify|re-?enter/i.test(p.full) && pins.some(o => o !== p && o.v === p.v))) out.custom.push(p); });
    if (!out.username && !out.email && !pw.length && !olds.length && !out.as.length && !out.custom.some(c => !c.def)) { out.custom = []; out.qs = out.qs.filter((x, i) => !qd[i]); }   // only untouched dropdowns = nothing typed yet
    out.change = !!(olds.length && pw.length);           // v1.7.0: current + new password = change page
    const head = location.pathname + ' ' + document.title + ' ' + [...document.querySelectorAll('h1,h2,legend')].map(h => h.innerText).join(' ');
    if (!out.change && pw.length >= 2 && /reset|forgot|recover|new password|change (?:your )?password/i.test(head) && !/sign ?up|register|create (?:an |your )?account/i.test(head)) out.change = out.reset = true;   // v1.9.0 #4
    // 1.19 #9: one "new password" box on a reset page
    const above = b => { const hs = [...b.getRootNode().querySelectorAll('h1,h2,h3,h4,legend')].filter(h => vis(h) && h.compareDocumentPosition(b) & 4); return hs.length ? hs[hs.length - 1].innerText : ''; };
    const btns = b => b.form ? [...b.form.querySelectorAll('button,input[type=submit]')].map(x => x.innerText || x.value || '').join(' ') : '';
    const newHead = b => /new password|(reset|choose|create|set) (a |your )?password|nueva contrase|restablecer/i.test(above(b)) && !/delete|remove|e-?mail|cancel account|eliminar|correo/i.test(btns(b));   // 1.21 #3
    const isNewBox = () => /reset|restablecer/i.test(location.pathname + ' ' + document.title) || pwShown.some(b => !skip.has(b.form) && b.value && (/new-password/i.test(b.autocomplete || '') || /(^|[^a-z])new([^a-z]|$)|nuev[ao]|choose|elige/.test(words(b)) || newHead(b) ||
      (b.form && [...b.form.querySelectorAll('button,input[type=submit]')].some(x => /(reset|change|update|set|save|restablecer|cambiar|guardar).{0,14}(pass|contrase)/i.test(x.innerText || x.value || '')))));   // 1.20 #2
    if (!out.change && !olds.length && pw.length === 1 && isNewBox() && /reset|new password|change (?:your )?password|restablecer|nueva contrase|cambiar (?:la |tu )?contrase/i.test(head) && !LOGIN.test(location.pathname + ' ' + document.title) && !/sign ?up|register|registr|join|create (?:an |your )?account|crear (?:una |tu )?cuenta/i.test(head)) out.change = out.reset = true;
    out.ansN = out.qs.length || hasQ() ? ansEls().length : 0;                            // v1.9.0 #3 empty answer boxes still get a row
    if (!pw.length) pw.push(...olds);                     // a plain log-in box is still the password
    out.password = pw.length ? pw[pw.length - 1] : '';
    if (!out.username) {   // 1.31: "Choose a handle", "Account name", "Member number"
      let i = out.custom.findIndex(c => !c.s && /\bhandle\b|gamer.?tag|player name/i.test(c.h)); if (i < 0 && !out.email) i = out.custom.findIndex(c => !c.s && /^(account|profile) name$|^(my |your )?id$|(member|membership|customer|employee|student)('s)? (number|no\b|id\b)|nick ?name|\balias\b|apodo|nombre de (cuenta|perfil)/i.test(c.h));
      if (i >= 0) { out.username = out.custom[i].v; out.custom.splice(i, 1); }
    }
    if (!out.username && !out.email) {   // 1.15 #2: "Mobile number or email" filled with a number: that number is the log-in name
      const i = out.custom.findIndex(c => c.ph && (c.either || pw.length)); if (i >= 0) { out.phoneRow = out.custom[i]; out.username = out.phoneRow.v; out.custom.splice(i, 1); }
      else { const k = out.custom.findIndex(c => c.second); if (k >= 0) { out.email = out.custom[k].v; out.custom.splice(k, 1); } }
    }
    out.mismatch = pw.length >= 2 && pw[pw.length - 1] !== pw[pw.length - 2];
    const dup = new Set([out.email, out.username].filter(Boolean).map(x => x.toLowerCase()));
    out.custom = out.custom.filter(c => !dup.has(c.v.toLowerCase()) || /first|last|full|middle|given|family|^name$|nombre|apellido/i.test(c.h) && !/user|usuario|e-?mail/i.test(c.h));
    out.custom.forEach(c => { delete c.box; delete c.bit; delete c.n; });
    // 1.14 #5 #7: a key or codes inside a read-only box are shown to you, like text
    const text = document.body.innerText + roots().flatMap(rt => [...rt.querySelectorAll('input,textarea')]).filter(el => (el.readOnly || el.disabled) && !['password', 'hidden', 'checkbox', 'radio', 'submit', 'button'].includes((el.type || '').toLowerCase()) && el.value && vis(el)).map(el => '\n\n' + labelFull(el) + ':\n' + el.value).join('') + '\n';
    const ota = text.match(/otpauth:\/\/[^\s"']*[?&]secret=([A-Z2-7]+)/i) ||
      (document.documentElement.innerHTML.match(/otpauth:\/\/[^\s"'<]*?[?&](?:amp;)?secret=([A-Z2-7]+)/i));
    let near = '';
    // 1.11 #8: one block of 16+ or equal groups ("JBSW Y3DP ..."), with a 2FA word close by; "USE CODE WINTER25 SAVE" is not a key
    const KEYW = /\bkey\b|secret|authenticator|2fa|two.?factor|otp/i;
    for (const m of text.matchAll(/\b(?:[A-Z2-7]{16,}|[A-Z2-7]{4}(?: [A-Z2-7]{4}){3,}(?: [A-Z2-7]{1,3})?|[A-Z2-7]{5}(?: [A-Z2-7]{5}){2,}(?: [A-Z2-7]{1,4})?|[A-Z2-7]{8}(?: [A-Z2-7]{8})+)\b/g)) {
      const k = m[0].replace(/\s+/g, '');
      if (k.length >= 16 && /[2-7]/.test(k) && /[A-Z]/.test(k) && KEYW.test(text.slice(Math.max(0, m.index - 250), m.index + m[0].length + 100))) { near = k; break; }
    }
    if (!near) for (const m of text.matchAll(/(?:^|[\n:"'(])[ \t\u00a0]*([a-z2-7]{4}(?:[ \u00a0][a-z2-7]{4}){3,}(?:[ \u00a0][a-z2-7]{1,3})?|[a-z2-7]{16,})(?=[ \t\u00a0]*(?:$|[\n.,;)"']))/g)) {   // 1.13 #8: Google shows it in small letters
      if (/[2-7]/.test(m[1]) && /[a-z]/.test(m[1]) && KEYW.test(text.slice(Math.max(0, m.index - 250), m.index + m[0].length + 100))) { near = m[1].replace(/\s+/g, '').toUpperCase(); break; }
    }
    if (!near) for (const m of text.matchAll(/(?:^|[\s:"'(])([a-z2-7]{4}(?:-[a-z2-7]{4}){3,}(?:-[a-z2-7]{1,3})?)(?![\w-])/gi)) {   // 1.14 #7: with dashes; recovery codes look alike, so "key" or "secret" must stand right before it
      const bf = text.slice(Math.max(0, m.index - 80), m.index + 1);
      if (/[2-7]/.test(m[1]) && /\bkey\b|secret/i.test(bf) && !/recover|backup/i.test(bf)) { near = m[1].replace(/-/g, '').toUpperCase(); break; }
    }
    out.totp = ota ? ota[1].toUpperCase() : (near || qrKey);
    if (out.totp) out.custom = out.custom.filter(c => c.v.replace(/[\s-]/g, '').toUpperCase() !== out.totp);
    // v1.7.0 #6 recovery / backup codes shown on the page
    out.codes = /recovery|backup/i.test(text) ? codesIn(text) : '';
    return out;
  }

  // ---- multi-step: keep only non-sensitive fields between pages ----
  // 1.15 #2: an earlier step already has the username or email: the phone number stays an ordinary field
  const phoneBack = (cur, prev) => { if (cur.phoneRow && prev && (prev.username || prev.email)) { cur.username = ''; cur.custom = [cur.phoneRow].concat(cur.custom); cur.phoneRow = null; } };
  const memAns = {};   // 1.14 #3: answers of earlier steps stay in this page's memory only, never in storage
  const loadSteps = () => { const s = GM_getValue(KEY, null); return s && Date.now() - s.t < STEP_TTL ? s : null; };
  function addStep(cur) {
    let last = loadSteps();
    const again = last && last.from === location.href && ((cur.email && last.email) || (cur.username && last.username) || cur.custom.some(c => last.custom.some(o => o.h === c.h)));   // 1.13 #10: the same address can hold the next step
    if (again) last = last.base;   // 1.10.7 #4 same page again = replace, not add
    const prev = last || { t: 0, n: 0, username: '', email: '', qs: [], custom: [] };
    phoneBack(cur, prev);
    const now = Date.now(), m = Math.max(cur.qs.length, cur.as.length), full = (a, n) => Array.from({ length: n }, (_, i) => a[i] || '');
    memAns[now] = full(memAns[prev.t] || [], prev.qs.length).concat(full(cur.as, m));
    GM_setValue(KEY, { t: now, ans: full(prev.ans || [], prev.qs.length).map(Boolean).concat(full(cur.as, m).map(Boolean)), n: (prev.n || 0) + 1, username: cur.username || prev.username, email: cur.email || prev.email,
      qs: prev.qs.concat(full(cur.qs, m)), custom: prev.custom.concat(cur.custom.filter(c => !c.s || c.p)), from: location.href, base: last ? Object.assign({}, last, { base: null }) : null });
  }
  // 1.18 #4: the email / username of the page before (never a password), 10 minutes
  const WHO = 'who:' + site, WHO_TTL = 6e5, up = el => { const a = []; for (let x = el; x; x = x.parentNode || x.host) a.push(x); return a; };
  const formOf = x => x.tagName === 'FORM' ? x : x.form || up(x).find(n => n.tagName === 'FORM') || null;
  const NOTME = /newsletter|subscri|search|invit|friend|\brefer|\bshare\b|contact.?(us|form)|feedback|\bgift|recipient|coupon|\btrack\b|amig[oa]/i;   // 1.19 #2: somebody else's email
  const isCode = el => /one-time-code/i.test(el.autocomplete || '') || /(^|[^a-z])(codes?|otp|passcode|c[oó]digo)([^a-z]|$)/.test((words(el) + ' ' + labelFull(el)).toLowerCase());   // 1.19 #1
  function keepWho(x) {
    if (roots().some(rt => pwIn(rt).some(vis))) return;
    const f = formOf(x) || x.getRootNode(), btn = x.tagName === 'FORM' ? '' : btnText(x);
    const els = roots().flatMap(rt => [...rt.querySelectorAll('input')]).filter(el => ['email', 'text', 'tel', ''].includes((el.type || '').toLowerCase()) && el.value.trim() && vis(el) && up(el).includes(f) && !isSecond(el));
    if (/^\W*send\W*$/i.test(btn) || NOTME.test([btn].concat(f.getAttribute ? [f.getAttribute('id'), f.getAttribute('class'), f.getAttribute('role')] : [], els.map(words)).join(' '))) return;
    let u = '', e = '', weak = false;   // weak = a phone number, or an "email or phone" box: only when nothing better is known
    els.forEach(el => { const v = el.value.trim(); if (!e && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) e = v; else if (u || isCode(el)) return;
      else if (isUser(el, /user|login|screen ?name/)) u = v; else if (els.length < 3 && /e-?mail|phone|mobile/.test(words(el))) { u = v; weak = true; } });
    const w = GM_getValue(WHO, null), p = w && Date.now() - w.t < WHO_TTL ? w : null;
    if (!u && !e || p && weak && !e) return;
    if (p && e && !u && (!p.e || p.e === e)) u = p.u; else if (p && u && !e && (!p.u || p.u === u)) e = p.e;
    GM_setValue(WHO, { t: Date.now(), u, e });
  }
  function merged() {
    const cur = scan(), prev = loadSteps(); cur.raw = { u: cur.username, e: cur.email };
    if (prev) {
      phoneBack(cur, prev);
      cur.username = cur.username || prev.username; cur.email = cur.email || prev.email;
      const off = prev.qs.length, had = memAns[prev.t] || [];
      cur.qs = prev.qs.concat(cur.qs); cur.as = prev.qs.map((_, i) => had[i] || '').concat(cur.as); if (cur.ansN) cur.ansN += off;
      cur.off = off; cur.lost = (prev.ans || []).map((a, i) => a && !had[i] ? i + 1 : 0).filter(Boolean);   // answers typed on an earlier page: gone, so say it
      const have = new Set(cur.custom.map(c => c.h));
      cur.custom = prev.custom.filter(c => !have.has(c.h)).concat(cur.custom);
    }
    if (cur.password && !cur.username && !cur.email && (!cur.change || cur.reset)) { const w = GM_getValue(WHO, null); if (w && Date.now() - w.t < WHO_TTL) { cur.username = w.u; cur.email = w.e; } }
    return cur;
  }

  // ---- model: one row per CSV column ----
  // {h: header shown, v: value, s: secret, fixed: header locked, g: group, on: included}
  function model(d) {
    const src = d.src || { title: d.change ? TITLE : niceTitle(), origin: location.origin };
    const rows = [
      { g: 'login', h: 'Title', v: src.title, fixed: true, auto: true },
      { g: 'login', h: 'Username', v: d.username, fixed: true, need: !d.email && !d.change },
      { g: 'login', h: 'Email', v: d.email, fixed: true, need: !d.username && !d.change },
      { g: 'login', h: 'Password', v: d.password, s: true, fixed: true, need: true },
      { g: 'login', h: 'Website', v: src.origin, fixed: true, auto: true },
    ];
    if (d.totp) rows.push({ g: 'login', h: 'TOTP Secret Key', label: '2FA key', v: d.totp, s: true, fixed: true });
    rows.push({ g: 'login', h: 'Note', label: 'Notes', v: '', fixed: true, opt: true });   // v1.8.0 #4: Enpass puts a Note column in the item's Notes
    rows.push({ g: 'login', h: 'Recovery codes', v: d.codes || '', s: true, fixed: true, opt: true });   // v1.7.0 #6: paste backup codes here
    // v1.4.1: no tag of our own (Solomon, 2026-12-19); Enpass still adds its dated import tag
    const n = Math.max(d.qs.length, d.as.length, d.ansN || 0);
    for (let i = 0; i < n; i++) {
      rows.push({ g: 'secq', h: 'Sec Q' + (i + 1), label: 'Question ' + (i + 1), v: d.qs[i] || '', fixed: true });
      rows.push({ g: 'secq', h: 'Sec A' + (i + 1), label: 'Answer ' + (i + 1), v: d.as[i] || '', s: true, fixed: true });
    }
    const seen = new Set(rows.map(r => r.h));
    const nm = GM_getValue('names:' + site, {}), nth = {};   // v1.8.0 #5: your renames for this site
    rows.forEach(r => { r.id = r.h; });
    d.custom.forEach(c => { const b = nm[c.h] || (c.full && c.full.length > c.h.length && c.full.length < 121 && cleanHeader(c.full).startsWith(c.h) ? cleanHeader(c.full) : c.h); let h = b, k = 2; while (seen.has(h)) h = b + ' ' + k++; seen.add(h); nth[c.h] = (nth[c.h] || 0) + 1; rows.push({ g: 'extra', id: 'x|' + c.h + '|' + nth[c.h], h, v: c.v, s: c.s, orig: c.h, full: c.full }); });
    rows.forEach(r => { r.on = !!r.v; r.base = r.v; });
    return rows;
  }
  const q = s => '"' + String(s).replace(/"/g, '""') + '"';
  const toCSV = rows => rows.map(r => q(r[0])).join(',') + '\r\n' + rows.map(r => q(r[1])).join(',') + '\r\n';

  // ---- UI: built on first use only, isolated in a closed shadow root ----
  const ICON = {
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    side: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M3 12h18"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    down: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    step: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    key: '<circle cx="12" cy="9.5" r="3.6" fill="currentColor" stroke="none"/><path d="M10.5 12h3l1.1 7h-5.2z" fill="currentColor" stroke="none"/>',
    redo: '<path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    gen: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="9" cy="9" r="1.2" fill="currentColor"/><circle cx="15" cy="9" r="1.2" fill="currentColor"/><circle cx="9" cy="15" r="1.2" fill="currentColor"/><circle cx="15" cy="15" r="1.2" fill="currentColor"/>',
    warn: '<path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  };
  const svg = (k, s = 16) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const CSS = `
  :host{all:initial;direction:ltr!important;unicode-bidi:isolate!important}
  *{box-sizing:border-box}
  .pan{--ink:#14213a;--ink2:#4a5878;--ink3:#5c6987;--line:#dfe5f0;--bg:#fff;--soft:#f4f7fc;--blue:#1f5fd6;--blueH:#174cb0;--blueT:#e8effc;--ok:#137a4b;--okT:#e3f4ec;--warn:#8a5a00;--warnT:#fff4dc;--err:#b42318;--errT:#fdecea;--field:#fff;--lineH:#c3cde0;--warnL:#e3a33b;
    position:fixed;right:16px;bottom:16px;width:440px;caret-color:var(--blue);container-type:inline-size;max-width:calc(100vw - 32px);max-height:min(640px,calc(100vh - 32px));display:flex;flex-direction:column;
    background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:14px;
    box-shadow:0 18px 40px -12px rgba(20,33,58,.28),0 4px 10px -4px rgba(20,33,58,.12);
    font:13px/1.45 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased;
    --eo:cubic-bezier(.23,1,.32,1);animation:in .18s var(--eo);transform-origin:100% 100%}
  @keyframes in{from{opacity:0;transform:translateY(8px) scale(.985)}}
  @keyframes fade{from{opacity:0}}
  @media (prefers-reduced-motion:reduce){.pan{animation:fade .15s ease}}
  ::selection{background:var(--blueT);color:var(--ink)}
  header{display:flex;align-items:center;gap:10px;padding:14px 12px 12px 16px;border-bottom:1px solid var(--line)}
  .mark{width:28px;height:28px;border-radius:8px;background:var(--blue);color:#fff;display:grid;place-items:center;flex:none}
  .ttl{flex:1;min-width:0}
  .ttl b{display:block;font-size:14px;font-weight:600;letter-spacing:-.005em}
  .ttl span{display:block;color:var(--ink3);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .ib{width:30px;height:30px;border-radius:8px;border:0;background:transparent;color:var(--ink3);display:grid;place-items:center;cursor:pointer;flex:none}
  .ib:hover{background:var(--soft);color:var(--ink)}
  #x:hover{background:var(--errT);color:var(--err)}
  .body{overflow:auto;padding:4px 16px 8px;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
  .body::-webkit-scrollbar{width:8px}.body::-webkit-scrollbar-thumb{background:var(--line);border-radius:8px}
  .note{display:flex;gap:8px;align-items:flex-start;margin:12px 0 4px;padding:8px 10px;border-radius:9px;font-size:12px;line-height:1.4}
  .note svg{flex:none;margin-top:1px}
  .note.info{background:var(--blueT);color:var(--ink2)} .note.warn{background:var(--warnT);color:var(--warn)} .note.ok{background:var(--okT);color:var(--ok)} .note.err{background:var(--errT);color:var(--err)}
  h3{margin:18px 0 6px;font-size:11.5px;font-weight:600;color:var(--ink2);display:flex;justify-content:space-between}
  h3{align-items:center} .gt{border:0;background:none;font:500 11.5px/1 inherit;font-family:inherit;color:var(--ink3);font-variant-numeric:tabular-nums;padding:4px 6px;margin-right:-6px;border-radius:6px;cursor:pointer}
  .gt:hover{background:var(--soft);color:var(--blue)}
  .row{display:grid;grid-template-columns:18px 108px 1fr 26px;align-items:center;gap:8px;min-height:34px;border-radius:8px;padding:0 4px 0 2px}
  .row:hover{background:var(--soft)}
  .row.q ~ .row.q{margin-top:8px}
  .row.off .lab,.row.off .val{opacity:.45}
  .row.miss .val{border-color:var(--warnL);background:var(--warnT)}
  .row.miss .val::placeholder{color:var(--warn)}
  input[type=checkbox]{width:16px;height:16px;margin:0;accent-color:var(--blue);cursor:pointer}
  .lab{color:var(--ink2);font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:5px}
  .lab svg{color:var(--ink3);flex:none}
  label.lab{padding-left:7px;cursor:pointer}
  textarea.lab{display:block;white-space:pre-wrap;overflow:hidden;resize:none;field-sizing:content;max-height:120px;line-height:1.3;border:1px solid transparent;background:transparent;font:inherit;color:var(--ink2);padding:5px 6px;border-radius:6px;width:100%}
  textarea.lab:hover{border-color:var(--line)}
  .val{width:100%;min-width:0;font:inherit;color:var(--ink);background:var(--field);border:1px solid var(--line);border-radius:7px;padding:5px 8px;height:30px;transition:border-color .12s,box-shadow .12s}
  .val:hover{border-color:var(--lineH)}
  .val:focus-visible,textarea.lab:focus-visible{outline:none;border-color:var(--blue);box-shadow:0 0 0 3px var(--blueT)}
  .val::placeholder{color:var(--ink3)}
  .val[type=password]{letter-spacing:.12em}
  .tog{width:26px;height:26px}
  .tog[aria-pressed=true]{color:var(--blue)}
  .tog.none{visibility:hidden}
  :focus{outline:none} :focus-visible{outline:2px solid var(--blue);outline-offset:2px} .pan:focus-visible{outline:none}
  footer{display:flex;gap:8px;align-items:center;padding:12px 16px 14px;border-top:1px solid var(--line);flex-wrap:wrap}
  .btn{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 12px;border-radius:9px;font-family:inherit;font-weight:600;font-size:13px;line-height:1;cursor:pointer;border:1px solid var(--line);background:var(--bg);color:var(--ink)}
  .btn:hover{background:var(--soft)}
  .btn.pri{background:var(--blue);border-color:var(--blue);color:#fff}
  .btn.pri:hover{background:var(--blueH);border-color:var(--blueH)}
  .btn:active:not(:disabled){transform:scale(.97)}
  .btn.ghost{border-color:transparent;color:var(--ink2)} .btn.ghost:hover{background:var(--soft);color:var(--ink)}
  .btn:disabled{opacity:.45;cursor:not-allowed}
  .sp{flex:1}
  .link{border:0;background:none;color:var(--ink3);font-family:inherit;font-size:12px;cursor:pointer;padding:4px;text-decoration:underline;text-underline-offset:3px}
  .link:hover{color:var(--err)}
  .note .link{padding:0;font-size:inherit;color:inherit}
  .done{padding:22px 16px 6px;text-align:left}
  .done .big{display:flex;gap:10px;align-items:center;font-size:15px;font-weight:600}
  .done .big span{width:30px;height:30px;border-radius:50%;background:var(--okT);color:var(--ok);display:grid;place-items:center}
  .done .alt{margin:12px 0 0;color:var(--ink3);font-size:12px}
  .done code{font:12px Consolas,ui-monospace,monospace;background:var(--soft);padding:2px 6px;border-radius:5px;word-break:break-all}
  ol{margin:14px 0 4px;padding-left:20px;color:var(--ink2)} li{margin:5px 0} li b{color:var(--ink);font-weight:600}
  .kbd{font:11px Consolas,ui-monospace,monospace;border:1px solid var(--line);border-bottom-width:2px;border-radius:4px;padding:0 4px;color:var(--ink3)}
  .empty{padding:26px 8px;text-align:center;color:var(--ink2)} .empty b{display:block;color:var(--ink);font-size:14px;margin-bottom:4px}
  /* v1.6.0 modern refresh: Enpass blue, Windows 11 type, soft filled fields */
  .pan{--blue:#2B6DE8;--blueH:#1F58C4;--blueT:#e9f0fd;--soft:#f3f6fb;--line:#e3e8f1;border-radius:16px;box-shadow:0 24px 56px -20px rgba(20,33,58,.32),0 2px 8px -2px rgba(20,33,58,.10)}
  header{padding:16px 14px 14px 18px}
  .mark{width:34px;height:34px;border-radius:10px;box-shadow:inset 0 -1px 0 rgba(0,0,0,.14)}
  .ttl b{font:600 15px/1.25 "Segoe UI Variable Display","Segoe UI",system-ui,sans-serif;letter-spacing:-.01em}
  .body{padding:6px 18px 10px}
  h3{margin:20px 0 8px;font-size:12px}
  .row{grid-template-columns:20px 108px 1fr 26px;min-height:38px;padding:0 6px 0 4px;border-radius:10px}
  .val{background:var(--soft);border-color:transparent;border-radius:9px;height:32px;padding:6px 10px}
  .val:hover{border-color:var(--line)} .val:focus-visible{background:var(--field)}
  .row.miss .val{border-color:var(--warnL)}
  input[type=checkbox]{appearance:none;-webkit-appearance:none;width:18px;height:18px;border:1.5px solid var(--lineH);border-radius:6px;background:var(--field) center/12px no-repeat;transition:background-color .12s,border-color .12s}
  input[type=checkbox]:hover{border-color:var(--blue)}
  input[type=checkbox]:checked{background-color:var(--blue);border-color:var(--blue);background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 12.5l4.5 4.5L19 7.5'/%3E%3C/svg%3E")}
  .note{border-radius:12px;padding:10px 12px}
  footer{padding:14px 18px 16px}
  .btn{height:36px;border-radius:10px;padding:0 14px}
  .btn.pri{box-shadow:0 1px 2px rgba(31,88,196,.35),inset 0 1px 0 rgba(255,255,255,.16)}
  .done .big{font:600 16px/1.3 "Segoe UI Variable Display","Segoe UI",system-ui,sans-serif}
  /* v1.6.2 eye button inside the password box; fields use the full width */
  .row{grid-template-columns:20px 108px 1fr}
  .row>input[type=checkbox]{grid-area:1/1} .row>.lab{grid-area:1/2} .row>.val{grid-area:1/3}
  .row>.tog{grid-area:1/3;justify-self:end;width:28px;height:28px;margin-right:2px;border-radius:7px}
  .row>.tog.none{display:none} .row>.tog:hover{color:var(--ink);background:var(--line)}
  .row>.tog:not(.none)~.val,.row>.val:has(~.tog:not(.none)){padding-right:34px}
  /* v1.6.3 rows fade under the header/footer while scrolling; long values end in an ellipsis */
  .body::before,.body::after{content:'';display:block;position:sticky;height:14px;margin:0 -18px;pointer-events:none;z-index:2}
  .body::before{top:-6px;margin-bottom:-14px;background:linear-gradient(var(--bg),rgba(255,255,255,0))}
  .body::after{bottom:-10px;margin-top:-14px;background:linear-gradient(rgba(255,255,255,0),var(--bg))}
  .val{text-overflow:ellipsis}
  /* v1.7.0 generator button, offer card */
  .row>.gen{grid-area:1/3;justify-self:end;width:28px;height:28px;margin-right:32px;border-radius:7px}
  .row>.gen:hover{color:var(--ink);background:var(--line)} .row:has(>.gen)>.val{padding-right:64px}
  .row>.tog,.row>.gen{position:relative;z-index:1}   /* 1.10.1: buttons sit above the box, so a real click reaches them */
  .pan.offer{width:340px;display:block;padding:14px 16px 16px;max-height:none}
  .oh{display:flex;align-items:center;gap:10px} .oh b{flex:1;font:600 14px/1.3 "Segoe UI Variable Display","Segoe UI",system-ui,sans-serif}
  .oh .mark{width:28px;height:28px;border-radius:8px}
  .offer p{margin:10px 0 0} .offer .dim{color:var(--ink2)} .offer i{font-style:normal;color:var(--err)}
  .oa{display:flex;gap:8px;margin-top:14px}
  /* v1.8.0 email chips */
  .chips{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 6px 148px}
  .chip{border:1px solid var(--line);background:var(--bg);border-radius:999px;padding:4px 10px;font:inherit;font-size:12px;color:var(--ink2);cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .chip:hover{border-color:var(--blue);color:var(--blue)} .chip.ghost{border-color:transparent}
  .done .good{color:#167A45} .done .bad{color:#B42318}
  .body.done{padding:20px 18px 20px}
  .val[type=password]:placeholder-shown{letter-spacing:normal}
  header:has(+.done) #re{display:none}
  /* 1.10.4 strength line, optional rows link, done screen */
  .hint{display:flex;gap:6px;align-items:flex-start;margin:0 0 6px 148px;font-size:11.5px;line-height:1.35;color:var(--ink2)}
  .hint svg{flex:none;margin-top:1px} .hint.strong svg{color:var(--ok)} .hint.ok svg{color:var(--blue)} .hint.weak{color:var(--warn)}
  .addopt{margin:4px 0 2px 140px;text-decoration:none;color:var(--blue)} .addopt:hover{color:var(--blueH);text-decoration:underline}
  .done .big em{font-style:normal}
  .done .fn{margin:6px 0 0 40px} .done .fn code{font-size:11px;color:var(--ink3)}
  .steps{list-style:none;padding:0;margin:14px 0 4px 40px;color:var(--ink2)} .steps li{margin:6px 0}
  .steps .good svg{vertical-align:-2px}
  .dact{display:flex;justify-content:flex-end;margin-top:18px}
  /* 1.10.5 motion: press feedback, message slot, spinner, done screen */
  .btn,.ib,.chip,.gt{transition:background-color .15s ease,border-color .15s ease,color .15s ease,transform .16s var(--eo)}
  .ib:active,.chip:active,.gt:active{transform:scale(.94)}
  input[type=checkbox]{transition:background-color .12s,border-color .12s,transform .16s var(--eo)} input[type=checkbox]:active{transform:scale(.9)}
  .msg{flex:none;padding:0 16px} .msg:empty{display:none}
  .msg .note{margin:8px 0 0;transition:opacity .15s ease} .msg .note.out{opacity:0}
  @starting-style{.msg .note{opacity:0}}
  .spin{display:inline-block;width:11px;height:11px;margin-right:7px;vertical-align:-1px;border:1.5px solid var(--line);border-top-color:var(--blue);border-radius:50%;animation:spin .7s linear infinite}
  @keyframes spin{to{transform:rotate(360deg)}}
  .body.done{animation:fade .15s ease}
  .done .big span.pop{animation:pop .22s var(--eo)} @keyframes pop{from{transform:scale(.8);opacity:.4}}
  @media (prefers-reduced-motion:reduce){.btn:active:not(:disabled),.ib:active,.chip:active,.gt:active,input[type=checkbox]:active{transform:none} .done .big span.pop{animation:none} .spin{animation-duration:1.8s} .msg .note{transition:none}}
  /* 1.16 audit: a Hebrew name or label still reads right; unticked rows readable; visible checkbox edge; short windows; the page stays put */
  .val:not([type=password]),.lab,.ttl span,.offer p,.note span{unicode-bidi:plaintext;text-align:left}
  .row.off .lab,.row.off .val{opacity:1;color:var(--ink3)} .row.off:not(.miss) .val:not(:focus-visible){background:transparent;border-color:var(--line)}
  input[type=checkbox]{border-color:#7c88a3}
  .body,.pan.offer{overscroll-behavior:contain} .pan.offer{max-height:calc(100vh - 32px);overflow:auto}
  .body.done::before,.body.done::after{display:none} .done .big span.bad{background:var(--errT);color:var(--err)} .done .big span.calm{background:var(--blueT);color:var(--ink2)}
  @media (max-height:340px){.pan,.pan.offer{right:8px;bottom:8px;max-height:calc(100vh - 16px)} .pan>header{padding:6px 8px 6px 12px} .pan>header .mark{width:26px;height:26px;border-radius:8px}
    .pan>footer{padding:6px 12px 8px;flex-wrap:nowrap} .pan>footer .btn{height:30px} .pan.offer{padding:8px 12px 10px} .offer p{margin-top:4px} .oa{margin-top:8px}}
  /* 1.24 */
  .pan.left{right:auto;left:16px;transform-origin:0 100%}
  textarea.val{height:auto;min-height:32px;max-height:112px;resize:none;field-sizing:content;line-height:1.45;overflow:auto;scrollbar-width:thin}
  .body:not(.done){padding-bottom:6px} .body::after{margin-top:0;bottom:-6px} .body>h3:first-child{margin-top:8px} .addopt{text-align:left}
  .offer .note{margin:10px 0 0} .oh{gap:8px} .oh #ox{margin-left:-6px}
  @media (max-width:480px){#mv{display:none}}
  @media (forced-colors:active){input[type=checkbox]{appearance:auto;-webkit-appearance:auto} input[type=checkbox],input[type=checkbox]:checked{background-image:none}}
  /* 1.32: a shown password in letters you can tell apart; long questions and values get the full width */
  .row:has(>.tog:not(.none))>.val[type=text]{font-family:Consolas,"Cascadia Mono",ui-monospace,monospace;font-size:13.5px}
  .row.long{grid-template-columns:20px 1fr;row-gap:2px;padding-top:6px;padding-bottom:6px} .row.long>.lab{grid-area:1/2;min-height:20px} .row.long>textarea.lab{padding:1px 6px} .row.long>.val{grid-area:2/2;font-size:12.5px} .row.long>.tog,.row.long>.gen{grid-area:2/2}
  .note[hidden],.hint[hidden],.btn[hidden],.done .fn code[hidden]{display:none!important}
  /* 1.33 */
  .body>#tyn[hidden]:first-child+h3{margin-top:8px}
  .msg .note{margin:8px 0}
  .row>.cpw{grid-area:1/3;justify-self:end;width:28px;height:28px;margin-right:62px;border-radius:7px;position:relative;z-index:1} .row>.cpw:hover{color:var(--ink);background:var(--line)}
  .row:has(>.cpw)>.val{padding-right:94px} .row:has(>.cpw):not(:has(>.gen))>.cpw{margin-right:32px} .row:has(>.cpw):not(:has(>.gen))>.val{padding-right:64px}
  .row:has(>.val:placeholder-shown)>.cpw{display:none} .row:has(>.cpw)>.val:placeholder-shown{padding-right:64px}
  .hint .link{text-decoration:underline} .hint #otpc{margin-left:6px} #otp b{font-variant-numeric:tabular-nums;letter-spacing:.02em}
  .offer .weakp{color:var(--warn)} .offer .weakp svg{vertical-align:-2px} .offer .note b{overflow-wrap:anywhere}
  .done .fn{color:var(--ink2);overflow-wrap:anywhere} .done .fn code{display:block;width:fit-content;margin-top:6px}
  .hint .link{color:var(--blue);font-weight:600;padding:0} .hint .link:hover{color:var(--blueH)}
  @container (max-width:380px){.body::before,.body::after{margin-left:-12px;margin-right:-12px} .chips,.hint{margin-left:112px} .addopt{margin-left:104px} .done .fn,.steps{margin-left:0} .row{grid-template-columns:18px 76px 1fr;gap:6px} .row.long{grid-template-columns:18px 1fr} .row>.cpw{display:none} .row:has(>.cpw)>.val{padding-right:64px} .lab,textarea.lab{font-size:12px} textarea.lab{padding:4px 0 4px 3px} .body{padding:4px 12px 8px} footer{padding:10px 12px 12px;gap:6px} .btn{padding:0 10px} .btn .bt{display:none} header{padding:12px 8px 10px 12px}}`;

  let snap = null, saved = null, keptEl = null;
  let hostEl = null, ui = null, rows = [], lastFocus = null, kept = {};
  // 1.15 #6: a site's modal <dialog> makes everything outside it dead: move the panel into it, and out again when it closes
  const watched = new WeakSet(), focusHere = () => !!(ui && ui.activeElement);
  const deepFocus = () => { let a = document.activeElement; while (a && a !== hostEl && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a; };
  function place() {   // 1.17 #5
    const all = roots().flatMap(rt => [...rt.querySelectorAll('dialog,[popover]')]), m = all.filter(x => x.matches(':modal')).pop() || all.filter(x => x.matches(':popover-open') && x.querySelector('input')).pop() || document.documentElement;
    if (m !== document.documentElement && !watched.has(m)) { watched.add(m); ['close', 'toggle'].forEach(n => m.addEventListener(n, e => { if (e.target === m && m.contains(hostEl)) place(); })); }
    if (hostEl.parentNode !== m || !hostEl.isConnected) m.appendChild(hostEl);
  }
  document.addEventListener('close', e => { if (hostEl && e.target.contains && e.target.contains(hostEl)) place(); }, true);
  function ensureUI() {
    if (hostEl) { place(); return; }
    hostEl = document.createElement('div');
    hostEl.setAttribute('data-enpass-capture', '');
    hostEl.style.cssText = 'position:fixed;z-index:2147483647;inset:auto 0 0 auto';
    ui = hostEl.attachShadow({ mode: 'closed' });
    ui.innerHTML = `<style>${CSS}</style><section class="pan" role="dialog" aria-label="Enpass Signup Capture" hidden></section>`;
    place();
    ['keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'paste', 'copy', 'cut', 'focusin', 'focusout', 'pointerdown', 'mousedown', 'touchstart', 'pointerup', 'mouseup', 'touchend', 'click'].forEach(n => hostEl.addEventListener(n, e => e.stopPropagation()));   // 1.15 #5: the page's shortcuts and focus traps never see what you type here
    ui.addEventListener('click', e => {   // 1.33
      const t = e.target.closest('button'); if (!t) return; const pw = () => (rows.find(r => r.id === 'Password') || { v: '' }).v;
      if (t.classList.contains('cpw')) copyOne(pw(), 'Password');
      else if (t.id === 'otpc') copyOne(t.closest('#otp').dataset.c, 'Code');
      else if (t.id === 'mmf') { const n = fillPage(pw()); open(); flash('ok', 'check', `The same password is now in ${n} box${n === 1 ? '' : 'es'} on the page.`); }
      else if (t.id === 'tyf') { const r = rows.find(x => x.id === 'Email'), v = mailFix(r.v); if (!v) return; const n = open.made ? 0 : fillEmail(v); r.v = v; r.edited = r.on = true; open(); flash('ok', 'check', n ? 'Email corrected here and on the page.' : 'Email corrected here.'); }
    });
    ui.addEventListener('click', e => { if (e.target.id !== 'mk') return; const i = rows.findIndex(r => r.id === 'Password'), g = pan().querySelector(`.gen[data-i="${i}"]`); if (g) { g.focus(); g.click(); } });   // 1.32 #8
    ui.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    ui.addEventListener('keydown', e => {   // 1.10.2: Tab wraps inside the panel instead of jumping into the page's password box
      if (e.key !== 'Tab' || !isOpen()) return;
      const f = [...pan().querySelectorAll('button,input,textarea,select,[tabindex]:not([tabindex="-1"])')].filter(x => !x.disabled && x.offsetParent);
      if (!f.length) return;
      const a = ui.activeElement, first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (a === first || a === pan())) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
    });
  }
  const pan = () => ui.querySelector('.pan');
  const firstBox = () => { const a = roots().flatMap(rt => [...rt.querySelectorAll('input')]).filter(vis); return a.find(isPw) || a.find(e => /^(email|text|)$/.test(e.type)) || null; };
  const mine = () => Object.fromEntries(rows.filter(r => r.edited || r.tick !== undefined).map(r => [r.id, { v: r.v, base: r.base, edited: r.edited, tick: r.tick }]));   // 1.11 #7
  const isOpen = () => !!(ui && !pan().hidden);
  function close() { if (!ui || pan().hidden) return; const unsaved = snap && !!pan().querySelector('#dl'); pan().hidden = true; if (!sides.mine) sides.now = undefined; open.showOpt = false; open.pre = null; kept = mine(); keptEl = firstBox(); rows = []; pan().textContent = ''; if (lastFocus && lastFocus.focus) lastFocus.focus(); lastFocus = null;
    if (unsaved) {   // 1.20 #1: not saved yet: the save card comes back with what you typed here
      const now = scan().password; if (now && now !== snap.d.password) return;   // the form holds another password by now: wait for its button
      snap.ed = Object.assign({}, snap.ed, kept); if (Date.now() - snap.t < PEND_TTL) GM_setValue(PEND, snap); const no = snapHere && roots().some(rt => pwIn(rt).some(vis)) && siteError(); offer(no ? 'err' : 'save', no || '');   // 1.21 #5
     
    } }

  // 1.10.4 #7 #8: empty Notes / Recovery codes rows hide behind a link; counts only rows that hold something
  const hid = r => r.opt && !r.v && !r.on && !open.showOpt;
  const cnt = g => { const rs = rows.filter(r => r.g === g && !hid(r)), f = rs.filter(r => r.v).length; return f > 1 || f && g !== 'login' ? (rs.filter(r => r.v && r.id !== 'Title').every(r => r.on) ? 'Untick all' : 'Tick all') : ''; };
  const DLT = () => open.change ? 'Downloads an update file; auto-import changes the password of your Enpass item (Ctrl+Enter)' : 'Saves it to Enpass through a file in Downloads (Ctrl+Enter)';
  function headerHTML(sub, ttl) {
    return `<header><div class="mark">${svg('key', 18)}</div><div class="ttl"><b>${ttl || 'Signup Capture'}</b><span aria-live="polite">${esc(sub)}</span></div>
      <button class="ib" id="mv" title="Move to the other side" aria-label="Move to the other side">${svg('side')}</button>
      <button class="ib" id="re" title="Scan the page again" aria-label="Scan the page again">${svg('redo')}</button>
      <button class="ib" id="x" title="Close (Esc)" aria-label="Close">${svg('x', 18)}</button></header>`;
  }
  // 1.25 #1: the page after the button still asks for a NEW password (the form came back with an error); a log-in page does not
  const stillNew = () => { const b = roots().flatMap(rt => pwIn(rt)).filter(el => vis(el) && !isPin(el)); if (!b.length) return false; if (b.length > 1 && b.some(isOld)) return open.change;   // 1.26 #7
    const f = formOf(b[0]), bt = [...(f || b[0].getRootNode()).querySelectorAll('button,input[type=submit]')].filter(vis).map(btnText).join(' ');
    return b.length > 1 || /new-password/i.test(b[0].autocomplete || '') || makesNew(b[0]) || !/current-password/i.test(b[0].autocomplete || '') && !LOGIN.test(document.title + ' ' + location.pathname + ' ' + bt) && !/inicio de sesi|\bacceso\b|\bingreso\b|conectar(se|te)?\b|log.?on\b|sign.?on\b/i.test(document.title + ' ' + bt); };   // 1.26 #10
  // 1.32 #9: your side, unless it would sit on the form's button or password box and the other side does not
  const sides = flip => {
    const ps = [...ui.querySelectorAll('.pan')].filter(x => !x.hidden), p = ps[ps.length - 1]; if (!p) return;
    if (flip) { const l = !p.classList.contains('left'); GM_setValue('side', l ? 'left' : ''); sides.now = l; sides.mine = true; }
    else if (sides.now === undefined) {
      const l = GM_getValue('side', '') === 'left', W = document.documentElement.clientWidth, w = p.offsetWidth, top = innerHeight - 16 - p.offsetHeight, hit = left => keep.filter(r => r.bottom > top && r.top < innerHeight && (left ? r.left < 16 + w : r.right > W - 16 - w)).length;
      const pws = roots().flatMap(rt => pwIn(rt)).filter(vis), fs = new Set(pws.map(formOf).filter(Boolean)), keep = pws.concat([...fs].flatMap(f => [...f.querySelectorAll('button,input[type=submit],input[type=image]')].filter(vis))).filter(x => x.ownerDocument === document).map(x => x.getBoundingClientRect());
      const a = hit(l), b = a ? hit(!l) : 0; sides.now = b < a ? !l : l;
    }
    ui.querySelectorAll('.pan').forEach(x => x.classList.toggle('left', sides.now));
  };
  function open(pre, ed) {
    ensureUI(); const of = ui.querySelector('.offer'); if (of) of.remove();
    if (!open.quiet && !open.keep && !focusHere() && document.activeElement !== document.body) lastFocus = deepFocus();
    const at = ui.activeElement, spot = at && pan().contains(at) && at !== pan() ? { id: at.id, k: ['gen', 'tog', 'gt', 'chip'].find(c => at.classList.contains(c)), r: at.dataset.i && rows[at.dataset.i] ? rows[at.dataset.i].id : at.classList.contains('chip') ? 'Email' : '', g: at.dataset.g } : null;   // 1.17 #12
    if (pre) { open.pre = pre; open.ed = ed || null; open.here = snapHere; } else if (!isOpen()) open.pre = null; if (!isOpen() && !sides.mine) sides.now = undefined;
    const held = open.pre, d = held || merged(), steps = loadSteps(); download.ok = false; open.change = !!d.change; open.off = d.off || 0; open.src = d.src || null; open.after = !!held; open.made = !!held && !open.here && !stillNew();   // 1.24 #1, 1.25 #1
    if (keptEl && !keptEl.isConnected && !steps) kept = {};   // 1.14 #12: the site swapped the form
    keptEl = null; const typed = Object.assign({}, (held && open.ed) || {}, kept, mine()); kept = {}; open.ed = null;  // v1.5.5: Rescan keeps what you typed
    rows = model(d);
    if (!d.totp && !qrKey && !open.quiet) findQR().then(k => { if (k && isOpen()) { if (open.pre) open.pre = Object.assign({}, open.pre, { totp: k }); open(); flash('ok', 'check', '2FA key read from the QR code on this page.'); } });   // v1.9.0 #2
    rows.forEach(r => {
      const m = typed[r.id]; if (!m) return;
      if (m.edited && m.base === r.base) { r.v = m.v; r.edited = true; r.on = !!r.v; }   // the page changed that box since = the page wins
      if (m.tick !== undefined) { r.tick = m.tick; r.on = m.tick; }
    });
    const p = pan(), sy = !p.hidden && p.querySelector('.body:not(.done)') ? p.querySelector('.body').scrollTop : 0; p.hidden = false;   // 1.10.5 #3
    const groups = [['login', 'Login'], ['secq', 'Security questions'], ['extra', 'Other fields']];
    let notes = '';
    if (steps) notes += `<div class="note info">${svg('step', 14)}<span>What you typed on ${steps.n > 1 ? 'the pages' : 'the page'} before is added here. <button class="link" id="clr">Forget it</button></span></div>`;
    if (d.change) notes += `<div class="note info">${svg('info', 14)}<span>This changes the password of your <b>${esc(TITLE)}</b> login in Enpass.${!d.username && !d.email ? ` If you have more than one ${esc(TITLE)} login, type its username below.` : ''}</span></div>`;
    if (d.lost && d.lost.length) notes += `<div class="note warn">${svg('warn', 14)}<span>The answer to question ${d.lost.join(' and ')} was typed on an earlier page and is not kept. Type it again below.</span></div>`;
    const blank = !d.password && !d.username && !d.email && !d.totp && !(d.custom || []).length && !(d.qs || []).length;
    const hasForm = roots().some(rt => rt.querySelector('input[type=password],input[type=email],input[type=text],input:not([type])'));
    if (blank && !steps) notes += `<div class="note info">${svg('info', 14)}<span>${hasForm ? 'Nothing typed in this form yet. Fill it in, then <button class="link" id="rs2">Scan again</button>.' : 'No sign-up form found on this page. Open Capture on the sign-up page after you fill it in, or type the details below.'}</span></div>`;
    else if (!d.password) notes += `<div class="note info">${svg('info', 14)}<span>No password on this page yet. If it comes on the next page, press the site's <b>Next</b>: Capture remembers this and opens again there.</span></div>`;
    else if (d.mismatch && !rows.some(r => r.id === 'Password' && r.edited)) notes += `<div class="note err" id="mm">${svg('warn', 14)}<span>The two password boxes don't match. ${open.made ? 'The last one will be saved.' : 'The site will not accept that. <button class="link" id="mmf">Use the last one in both</button>'}</span></div>`;
    if (!blank && !d.username && !d.email && !d.change) notes += `<div class="note warn" id="nou">${svg('warn', 14)}<span>No username or email found. Type one of them below.</span></div>`;
    notes += `<div class="note warn" id="tyn" hidden>${svg('warn', 14)}<span></span></div>`;
    open.blank = blank; let list = '';
    groups.forEach(([g, name]) => {
      const rs = rows.map((r, i) => [r, i]).filter(([r]) => r.g === g && !hid(r));
      if (!rs.length) return;
      list += `<h3>${name}<button class="gt" data-g="${g}" title="Tick or untick all ${name.toLowerCase()}">${cnt(g)}</button></h3>`;
      rs.forEach(([r, i]) => {
        const lab = r.fixed ? `<label class="lab" for="c${i}" title="${esc(r.label || r.h)}">${esc(r.label || r.h)}</label>`
          : `<textarea class="lab" rows="1" data-i="${i}" placeholder="${esc(r.orig || '')}" aria-label="Rename field ${esc(r.h)}" title="${esc(r.full && r.full !== r.h ? r.full + ' (click to rename)' : 'Rename this field')}">${esc(r.h)}</textarea>`;
        list += `<div class="row${/^(question|sec q)/i.test(r.label || r.h) ? ' q' : ''}${!r.s && (r.v.length > 30 && r.h !== 'Note' || !r.fixed && r.h.length > 30) ? ' long' : ''}${r.on ? '' : ' off'}${r.need && !r.v && !blank ? ' miss' : ''}" data-i="${i}">
          <input type="checkbox" id="c${i}" data-i="${i}" ${r.on ? 'checked' : ''}${r.h === 'Title' && r.fixed ? ' disabled title="Enpass always needs a title"' : ''} aria-label="Include ${esc(r.label || r.h)}">${lab}
          ${r.h === 'Note' ? `<textarea class="val" rows="1" data-i="${i}" placeholder="Empty" aria-label="Notes">${esc(r.v)}</textarea>` : `<input class="val" data-i="${i}" type="${r.s ? 'password' : 'text'}" value="${r.s ? '' : esc(r.v)}" placeholder="${r.need && !blank ? 'Missing' : 'Empty'}" aria-label="${esc(r.label || r.h)}" autocomplete="off" spellcheck="false" title="${r.s ? "" : esc(r.v)}">`}
          <button class="ib tog${r.s ? '' : ' none'}" data-i="${i}" title="Show / hide" aria-label="Show ${esc(r.label || r.h)}" aria-pressed="false" tabindex="${r.s ? 0 : -1}"${r.s ? '' : ' aria-hidden="true"'}>${svg('eye', 15)}</button>${r.h === 'Password' ? `<button class="ib cpw" title="Copy only the password" aria-label="Copy only the password">${svg('copy', 15)}</button>` : ''}${open.made ? '' : r.h === 'Password' ? `<button class="ib gen" data-i="${i}" title="Make a strong password and fill it into the page" aria-label="Make a strong password">${svg('gen', 15)}</button>` : (r.h === 'Username' && !r.v) ? `<button class="ib gen" data-i="${i}" title="Suggest a username and fill it into the page" aria-label="Suggest a username">${svg('user', 15)}</button>` : /^Sec A\d/.test(r.h) ? `<button class="ib gen" data-i="${i}" title="Make a random answer (not a real fact) and fill it into the page" aria-label="Make a random answer">${svg('gen', 15)}</button>` : ''}</div>`;
        if (r.h === 'Email' && !r.v) list += chipsHTML();
        if (r.h === 'Password') list += strNote(r.v);
        if (r.h === 'TOTP Secret Key') list += `<div class="hint" id="otp" hidden>${svg('lock', 13)}<span>Code right now: <b></b> <button class="link" id="otpc">Copy the code</button></span></div>`;
      });
      if (g === 'login' && rows.some(hid)) list += `<button class="link addopt" id="addopt">+ Add a note or recovery codes</button>`;
    });
    p.innerHTML = headerHTML(host, d.change ? 'Password change' : '') +
      `<div class="body">${notes}${list}</div>
      <div class="msg"></div><footer><button class="btn pri" id="dl" title="${DLT()}">${svg('down')}${d.change ? 'Update in Enpass' : 'Save to Enpass'}</button>
        ${d.change || open.made || d.password ? '' : `<button class="btn" id="step" title="Keep the email/username for the next page">${svg('step')}Save step</button>`}
        <button class="btn ghost" id="cp" aria-label="Copy all fields" title="Copies every ticked field as text, the password too">${svg('copy')}<span class="bt">Copy all</span></button>
</footer>`;
    p.querySelectorAll('.val').forEach(v => { if (rows[v.dataset.i].s) v.value = rows[v.dataset.i].v; });  // v1.5.7: passwords never in markup
    wire();
    if (sy) p.querySelector('.body').scrollTop = sy;
    p.tabIndex = -1; if (!open.quiet && !open.keep) {
      const i = spot && spot.r ? rows.findIndex(r => r.id === spot.r) : -1, row = i >= 0 ? p.querySelector(`.row[data-i="${i}"]`) : null;
      const to = !spot ? null : spot.g ? p.querySelector(`.gt[data-g="${spot.g}"]`) : row ? (spot.k && row.querySelector('.' + spot.k)) || row.querySelector('.val') : /^[a-z]\w*$/.test(spot.id) ? p.querySelector('#' + spot.id) : null;
      if (to) to.focus({ preventScroll: true });
      setTimeout(() => { if (isOpen() && !focusHere()) p.focus({ preventScroll: true }); }, 0);
    }
  }
  function wire() {
    const p = pan();
    p.querySelector('#x').onclick = close; p.querySelector('#mv').onclick = () => sides(true); sides();
    p.querySelector('#re').onclick = () => { const other = open.pre && scan().password, keep = other && open.made; if (other && !keep) { open.pre = null; GM_deleteValue(PEND); snap = null; } open(); if (keep) flash('ok', 'info', 'Kept the login you just made, not what is on this page.'); };   // 1.25 #2
    p.querySelectorAll('input[type=checkbox]').forEach(c => c.onchange = () => {
      rows[c.dataset.i].on = rows[c.dataset.i].tick = c.checked; c.closest('.row').classList.toggle('off', !c.checked); sync();
    });
    { const em = p.querySelector('.val[aria-label="Email"]'); if (em) em.onblur = () => setTimeout(() => { if (em.isConnected && rows.length) sync(); }, 0); } tickCode();
    p.querySelectorAll('.val').forEach(v => v.oninput = () => {
      const r = rows[v.dataset.i]; r.v = r.h === 'Note' ? v.value.replace(/\s*\n\s*/g, ' ') : v.value; r.edited = true; if (!r.s) v.title = v.value;
      if (v.value && !r.on) { r.on = true; r.tick = undefined; v.closest('.row').querySelector('input[type=checkbox]').checked = true; v.closest('.row').classList.remove('off'); }
      v.closest('.row').classList.toggle('miss', !!r.need && !v.value); sync();
      if (r.h === 'Password') { const mm = pan().querySelector('#mm'); if (mm) mm.remove(); const o = pan().querySelector('#pws'), n = strNote(r.v); if (o) o.outerHTML = n || ''; else if (n) v.closest('.row').insertAdjacentHTML('afterend', n); }
    });
    p.querySelectorAll('.gt').forEach(b => b.onclick = () => {
      const rs = rows.filter(r => r.g === b.dataset.g && r.v && r.id !== 'Title'), on = !rs.every(r => r.on);
      rows.forEach((r, i) => { if (r.g !== b.dataset.g || !r.v || r.id === 'Title') return; r.on = r.tick = on; const row = p.querySelector(`.row[data-i="${i}"]`); row.classList.toggle('off', !on); row.querySelector('input[type=checkbox]').checked = on; });
      sync();
    });
    p.querySelectorAll('textarea.lab').forEach(h => { h.onkeydown = e => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) e.preventDefault(); }; h.onblur = () => { if (!h.value.trim()) h.value = rows[h.dataset.i] ? rows[h.dataset.i].h : ''; }; h.oninput = () => {
      const r = rows[h.dataset.i], v = h.value.replace(/\s+/g, ' ').trim(); r.h = v || r.orig || r.h;
      if (r.orig) { const nm = GM_getValue('names:' + site, {}); if (v && v !== r.orig) nm[r.orig] = v; else delete nm[r.orig]; GM_setValue('names:' + site, nm); }
    }; });
    p.querySelectorAll('.chip').forEach(c => c.onclick = () => {
      if (c.dataset.mail === 'set') {
        const v = prompt('Your sign-up email (kept only in Tampermonkey on this PC):', GM_getValue('myEmail', ''));
        if (v && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim())) GM_setValue('myEmail', v.trim());
        open(); if (v && v.trim() && GM_getValue('myEmail', '') !== v.trim()) flash('warn', 'warn', `"${v.trim().slice(0, 60)}" is not a complete email address, so it was not saved.`); return;   // 1.16 #10
      }
      const n = open.made ? 0 : fillEmail(c.dataset.mail), r = rows.find(x => x.h === 'Email');
      if (r) { r.v = c.dataset.mail; r.edited = true; }
      open(); flash('ok', 'check', n ? `Email put in ${n} box${n > 1 ? 'es' : ''} on the page.` : open.made ? 'Email added to this login.' : 'Email added here. No email box found on the page.');
    });
    p.querySelectorAll('.tog').forEach(b => b.onclick = () => {
      const v = b.closest('.row').querySelector('.val'), show = v.type === 'password';
      v.type = show ? 'text' : 'password'; b.innerHTML = svg(show ? 'eyeOff' : 'eye', 15); b.setAttribute('aria-pressed', String(show));
    });
    p.querySelectorAll('.gen').forEach(b => b.onclick = () => {
      if (rows[b.dataset.i].h === 'Username') {   // v1.10.0 #10
        const nm = userPhrase(), boxes = userEls(), r = rows[b.dataset.i], row = b.closest('.row'), v = row.querySelector('.val');
        boxes.forEach(el => setVal(el, nm));
        r.v = nm; r.on = r.edited = true; v.value = nm; v.title = nm;
        row.querySelector('input[type=checkbox]').checked = true; row.classList.remove('off', 'miss'); sync();
        flash('ok', 'check', boxes.length ? `Username ${nm} put in ${boxes.length} box${boxes.length > 1 ? 'es' : ''} on the page.` : `Username ${nm} added here. No username box found on the page.`);
        return;
      }
      if (/^Sec A(\d+)/.test(rows[b.dataset.i].h)) {   // v1.9.0 #3
        const k = +rows[b.dataset.i].h.slice(5) - 1, a = answerPhrase(), box = ansEls()[k - (open.off || 0)], r = rows[b.dataset.i], row = b.closest('.row'), v = row.querySelector('.val'), t = row.querySelector('.tog');
        if (box) { setVal(box, a); const all = ansEls(undefined, true), nx = all[all.indexOf(box) + 1]; if (nx && isConf(nx)) setVal(nx, a); }
        r.v = a; r.on = r.edited = true; v.value = a; v.type = 'text'; t.innerHTML = svg('eyeOff', 15); t.setAttribute('aria-pressed', 'true');
        row.querySelector('input[type=checkbox]').checked = true; row.classList.remove('off', 'miss'); sync();
        flash('ok', 'check', box ? `Random answer put in answer box ${k + 1} on the page. Enpass keeps it.` : 'Random answer made. No matching answer box found on the page.');
        return;
      }
      const G = makePw(), pw = G.pw, n = fillPage(pw);
      if (n) { open(); const t2 = pan().querySelector('.tog:not(.none)'), v2 = t2 && t2.closest('.row').querySelector('.val'); if (v2) { v2.type = 'text'; t2.innerHTML = svg('eyeOff', 15); t2.setAttribute('aria-pressed', 'true'); }
        flash('ok', 'check', `New ${G.desc}, also put in ${n} password box${n > 1 ? 'es' : ''} on the page.`); return; }
      const r = rows[b.dataset.i], row = b.closest('.row'), v = row.querySelector('.val'), t = row.querySelector('.tog');
      r.v = pw; r.on = r.edited = true; v.value = pw; v.type = 'text'; t.innerHTML = svg('eyeOff', 15); t.setAttribute('aria-pressed', 'true');
      row.querySelector('input[type=checkbox]').checked = true; row.classList.remove('off', 'miss'); sync();
      { const o = pan().querySelector('#pws'), h = strNote(pw); if (o) o.outerHTML = h; else row.insertAdjacentHTML('afterend', h); }
      flash('ok', 'check', 'New password made. No password box found on the page: paste it there yourself.');
    });
    p.querySelector('#dl').onclick = () => download();
    p.onkeydown = e => { const b = p.querySelector('#dl'); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && b && !b.disabled) { e.preventDefault(); if (!e.repeat) download(); } };
    p.querySelector('#cp').onclick = copy;
    const stp = p.querySelector('#step'); if (stp) stp.onclick = () => { const sc = typedHere(scan()); if (!sc.username && !sc.email) { flash('warn', 'warn', 'Nothing to keep yet. Type your email or username in the form first.'); return; } addStep(sc); GM_setValue(RE, { t: Date.now(), from: location.href }); flash('ok', 'check', 'Step saved (no password kept). Capture opens again by itself on the next page.'); };
    const clr = p.querySelector('#clr'); if (clr) clr.onclick = () => { GM_deleteValue(KEY); open(); };
    const rs2 = p.querySelector('#rs2'); if (rs2) rs2.onclick = () => open();
    const ao = p.querySelector('#addopt'); if (ao) ao.onclick = () => { open.showOpt = true; open(); const nv = pan().querySelector('.val[aria-label="Notes"]'); if (nv) nv.focus(); };
    sync();
  }
  function sync() {
    { const i = ['Username', 'Email'].map(h => rows.findIndex(r => r.id === h)), R = i.map(k => rows[k]), has = R.some(r => r && r.v.trim());   // 1.32 #12: one of the two is enough
      if (!open.change && !open.blank) i.forEach((k, n) => { const w = pan().querySelector(`.row[data-i="${k}"]`); if (!w) return; w.classList.toggle('miss', !has);
        w.querySelector('.val').placeholder = !has ? (n ? 'Missing' : 'Missing, or use the email') : n ? 'Empty' : 'Your email is used'; });   // #13
      const nu = pan().querySelector('#nou'); if (nu) nu.hidden = has;
      const st = pan().querySelector('#step'); if (st) st.hidden = !has;   // 1.33 #14
      const ty = pan().querySelector('#tyn'), em = R[1], at = pan().querySelector('.val[aria-label="Email"]'), fx = em && em.on && !(at && ui.activeElement === at) ? mailFix(em.v) : '';   // 1.33 #3
      if (ty) { ty.hidden = !fx; if (fx) ty.querySelector('span').innerHTML = `Is the email right? Did you mean <b>${esc(fx)}</b>? ${open.made ? 'If you typed it wrong at the site too, fix it there.' : '<button class="link" id="tyf">Yes, fix it</button>'}`; } }
    const p = pan(), n = rows.filter(r => r.on && r.v.trim()).length, real = rows.filter(r => r.on && r.v.trim() && !r.auto).length;
    p.querySelector('.ttl span').textContent = real ? `${n} field${n === 1 ? '' : 's'} ready · ${host}` : `Nothing captured yet · ${host}`;
    p.querySelector('.ttl span').title = host;   // 1.25 #12
    const dl = p.querySelector('#dl'); dl.disabled = real === 0; dl.title = real ? DLT() : 'Fill in the form (or type below) first'; p.querySelector('#cp').disabled = real === 0;
    p.querySelectorAll('h3 .gt').forEach(em => { em.textContent = cnt(em.dataset.g); });
  }
  function flash(kind, icon, msg) {
    const b = pan().querySelector('.msg') || pan().querySelector('.body'); let n = b.querySelector('.note.flash');   // 1.10.5 #1 #2: above the buttons, no scroll jump
    if (!n) { n = document.createElement('div'); n.setAttribute('role', 'status'); b.prepend(n); }
    n.className = `note ${kind} flash`; n.innerHTML = `${svg(icon, 14)}<span>${esc(msg)}</span>`;
    clearTimeout(flash.t); if (kind === 'ok') flash.t = setTimeout(() => { if (!n.isConnected) return; n.classList.add('out'); setTimeout(() => n.isConnected && n.remove(), 160); }, Math.max(6000, msg.split(/\s+/).length * 450));
  }
  const CORE = /^(Title|Username|Email|Password|Website|TOTP Secret Key|Tags)$/;
  const uniq = cols => { const seen = {}; return cols.map(([h, v]) => { const k = h.toLowerCase(); seen[k] = (seen[k] || 0) + 1; return [seen[k] > 1 ? `${h} ${seen[k]}` : h, v]; }); };
  const collect = () => uniq(rows.filter(r => (r.on && r.v.trim() || r.id === 'Title') && r.h.trim()).map(r => [(r.s && !CORE.test(r.h) ? "*" : "") + (/question|answer/i.test(r.h) ? cleanHeader(r.h) : r.h.trim()), r.id === 'Title' && !r.v.trim() ? r.base : r.v]));
  function download(sure) {
    if (!rows.length) { open(); return; }   // 1.11 #13: never an empty file
    if (!sure && !rows.some(r => r.on && r.h === 'Password' && r.v) && !(download.ok && Date.now() - download.ok > 900)) {  // v1.5.8: no silent password-less items; 1.17 #6
      if (download.ok) return;
      download.ok = Date.now(); flash('warn', 'warn', 'There is no password in here. Press the blue button again to save it anyway.'); return;
    }
    download.ok = false;
    const d = new Date(), t0 = Date.now(), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const name = `enpass_${open.change ? 'change' : 'login'}_${(open.src ? open.src.site : site).replace(/[^a-z0-9.-]/gi, '_')}_${date}_${[d.getHours(), d.getMinutes(), d.getSeconds()].map(x => String(x).padStart(2, '0')).join('')}.csv`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([toCSV(collect())], { type: 'text/csv;charset=utf-8' }));
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    const val = id => (rows.find(r => r.id === id && r.on) || { v: '' }).v.trim(), what = [val('Title'), val('Username') || val('Email')].filter(Boolean).join(' · ');   // 1.33 #18
    { const s = scan(); saved = s.password ? { p: s.password, u: s.username, e: s.email, sent: true } : null; }   // 1.14 #10
    GM_deleteValue(KEY); GM_deleteValue(PEND); GM_deleteValue(WHO); tellTabs(); snap = null; rows = []; open.pre = null; qrKey = '';   // 1.15 #8: the next login on this page must not get this one's 2FA key
    const p = pan();
    p.innerHTML = headerHTML(`${host} · saved`, open.change ? 'Password change' : '') + `<div class="body done" role="status">
      <div class="big"><span>${svg('check', 16)}</span><em id="bigt">Saved to Downloads</em></div>
      <p class="fn">${esc(what)}<code hidden>${esc(name)}</code></p>
      <ul class="steps"><li id="ai"><span class="spin" aria-hidden="true"></span>Checking auto-import…</li>
      ${open.after ? '' : `<li><b>Next:</b> back here, press the site's <b>${open.change ? 'Save / Change password' : 'Register / Create'}</b> button</li>`}</ul>
      <p class="alt" hidden>${open.change ? "Don't use Enpass's own <b>File → Import</b> for this file: it would add a second login and leave the old password as it is." : 'The file is still in Downloads: right-click it and choose <b>Import into Enpass</b>.'}</p>
      <div class="dact"><button class="btn pri" id="ok">Done</button></div></div>`;
    p.querySelector('#x').onclick = close; p.querySelector('#mv').onclick = () => sides(true); sides(); p.querySelector('#re').onclick = () => open(); p.querySelector('#ok').onclick = close;
    p.querySelector('#ok').focus();
    const byHand = said => { p.querySelector('.fn code').hidden = false; if (!said || open.change) p.querySelector('.alt').hidden = false; }, ai = p.querySelector('#ai'), manual = 'In Downloads, right-click the file and choose <b>Import into Enpass</b>';
    autoStatus(st => {
      if (!ai.isConnected) return;
      ai.innerHTML = st && st.auto_import ? `<span class="spin" aria-hidden="true"></span>Auto-import is on: it goes into <b>${esc(st.vault)}</b> in about half a minute. Enpass opens by itself and moves the mouse, so please wait until this says it is done.` : st ? `Auto-import is off. ${manual}.` : `<b class="bad">The auto-importer is not answering,</b> so this file waits in Downloads. Start it from the Watchdog card, or right-click the file and choose <b>Import into Enpass</b>.`;
      if (st && st.auto_import) { p.querySelector('#ok').textContent = 'Hide'; watchResult(name, ai, 0, t0); } else byHand(true);
    });
  }
  // v1.9.0 #1 ask the watcher what happened to this file (kind + short message only)
  function watchResult(file, ai, n, t0) {
    if (!ai.isConnected || typeof GM_xmlhttpRequest !== 'function') return;
    const late = 'In Downloads, right-click the file and choose <b>Import into Enpass</b>';
    const byHand = said => { const x = ai.closest('.body'); if (!x) return; x.querySelector('.fn code').hidden = false; if (!said || open.change) x.querySelector('.alt').hidden = false; },
      top = (t, cls, ic) => { const x = ai.closest('.body'), bt = x && x.querySelector('#bigt'), ck = x && x.querySelector('.big span'); if (!bt || bt.textContent === t) return; bt.textContent = t; ck.className = cls; ck.innerHTML = svg(ic, 16); },   // 1.33 #17
      ready = () => { const b = pan().querySelector('#ok'); if (b) b.textContent = 'Done'; }, none = () => { ready(); top('Saved to Downloads', '', 'check'); byHand(true); ai.innerHTML = `<b>No answer from the importer yet.</b> Check Enpass. If the item is not there: ${late}.`; };
    if (n > 600) { none(); return; }
    GM_xmlhttpRequest({ method: 'GET', url: 'http://127.0.0.1:8791/status?file=' + encodeURIComponent(file), timeout: 1500,
      onload: r => {
        let res = null; try { res = JSON.parse(r.responseText).result; } catch (e) { /* no answer */ }
        if (res && res.t && res.t * 1000 < t0) res = null;   // 1.10.9 #1: result of an earlier save with the same file name
        const k = res && res.kind, more = () => setTimeout(() => watchResult(file, ai, n + 1, t0), 2000);
        if (!ai.isConnected) return;
        const msg = esc((res && res.msg || '').replace(/^Not imported:\s*/i, '').replace(/^(\d+) item\(s\) -> /, (m, c) => `${c} item${c === '1' ? '' : 's'} in `));
        if (k && !/^(WAIT|AUTO)$/.test(k)) ready();
        const doneUI = t => { top(t, '', 'check'); const bd = ai.closest('.body'); ai.innerHTML = `<b class="good">${svg('check', 13)}</b> ${msg || 'Done'}`;
          if (bd) { const bt = bd.querySelector('#bigt'), fn = bd.querySelector('.fn'), alt = bd.querySelector('.alt'); if (bt) bt.textContent = t; const ck = bd.querySelector('.big span'); if (ck) ck.classList.add('pop'); if (fn) fn.querySelector('code').hidden = true; if (alt) alt.hidden = true; } };   // 1.10.4 #14 #15 headline = the result
        if (k === 'OK' || k === 'RETRY') doneUI('Added to Enpass');
        else if (k === 'UPDATED') doneUI('Password updated in Enpass');
        else if (k === 'STOP' && /already in Enpass/.test(res.msg || '')) { ai.textContent = 'You chose Cancel, so Enpass keeps what it already had.';   // 1.17 #8
          const bt = pan().querySelector('#bigt'), ck = pan().querySelector('.big span'); if (bt) bt.textContent = 'Nothing changed in Enpass'; if (ck) { ck.className = 'calm'; ck.innerHTML = svg('info', 16); } }
        else if (k === 'STOP' || k === 'ERROR') { byHand(); ai.innerHTML = `<b class="bad">Why:</b> ${msg || 'the importer gave no reason'}`;   // 1.16 #4
          const bt = pan().querySelector('#bigt'), ck = pan().querySelector('.big span'); if (bt) bt.textContent = open.change ? 'Password not updated in Enpass' : 'Not imported into Enpass'; if (ck) { ck.className = 'bad'; ck.innerHTML = svg('warn', 16); } }
        else if (k === 'WAIT') { top('Unlock Enpass to finish', 'calm', 'lock'); ai.innerHTML = '<span class="spin" aria-hidden="true"></span><b>Waiting for Enpass:</b> unlock it and the import runs by itself.'; more(); }
        else if (k === 'AUTO') { top('Importing into Enpass', 'calm', 'down'); ai.innerHTML = `<span class="spin" aria-hidden="true"></span>${n > 40 ? 'Still working. The importer may be asking you something: look for its pop-up.' : 'Importing into Enpass now, about half a minute. Please leave the mouse alone…'}`; more(); }   // 1.13 #13
        else if (n > 40) none();
        else more();
      }, onerror: () => { if (!ai.isConnected) return; ready(); top('Saved to Downloads', '', 'check'); byHand(true); ai.innerHTML = `<b>The auto-importer stopped answering.</b> ${late}.`; }, ontimeout: () => { if (!ai.isConnected) return; if (n > 40) none(); else setTimeout(() => watchResult(file, ai, n + 1, t0), 2000); } });
  }
  function copyOne(t, what) {   // 1.33 #2 #8
    (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => { flash('ok', 'check', `${what} copied. Capture wipes the clipboard after 60 s. Windows clipboard history (Win+V) may still keep a copy.`); wipeClip(); })
      .catch(() => flash('err', 'warn', 'This page blocked the clipboard. Show it with the eye and copy it by hand.'));
  }
  function copy() {
    const t = toCSV(collect());
    (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject())
      .then(() => { flash('ok', 'check', (rows.some(r => r.id === 'Password' && r.on && r.v) ? 'Copied (it holds the password).' : 'Copied. There is no password in it.') + ' Capture wipes the clipboard after 60 s, or when you come back to this page. Windows clipboard history (Win+V) may still keep a copy.'); wipeClip(); })
      .catch(() => flash('err', 'warn', "This page blocked the clipboard. Use Save to Enpass instead."));
  }
  function wipeClip() {   // 1.10.4 #13: the page can only write the clipboard while it has focus
    const wipe = () => navigator.clipboard.writeText('').catch(() => {});
    const stop = () => { clearTimeout(wipeClip.t); if (wipeClip.f) window.removeEventListener('focus', wipeClip.f); wipeClip.f = null; ['copy', 'cut'].forEach(n => document.removeEventListener(n, wipeClip.c, true)); };
    stop(); wipeClip.c = stop; ['copy', 'cut'].forEach(n => document.addEventListener(n, stop, true));   // 1.15 #10: you copied something else on this page: leave it alone
    wipeClip.t = setTimeout(() => {
      if (document.hasFocus()) { wipe(); return; }
      wipeClip.f = () => { window.removeEventListener('focus', wipeClip.f); wipeClip.f = null; wipe(); };
      window.addEventListener('focus', wipeClip.f); setTimeout(() => { if (wipeClip.f) window.removeEventListener('focus', wipeClip.f); wipeClip.f = null; }, 600000);
    }, 60000);
  }
  const undo = () => { const b = !isOpen() && ui && ui.querySelector('.offer #oback'); if (!b) return; const p = scan().password; if (!p || p === shut.pw) b.click(); };   // 1.25 #5: not when another form is filled in by now
  const toggle = () => (undo(), isOpen() ? close() : snap && !scan().password ? open(snap.d, snap.ed) : open());   // 1.20 #4
  GM_registerMenuCommand('Capture this form  (Alt+Shift+E)', toggle);
  document.addEventListener('keydown', e => {
    if (e.altKey && e.shiftKey && !e.ctrlKey && e.code === 'KeyE') { e.preventDefault(); const at = ui && ui.activeElement && ui.activeElement.id !== 'oback'; undo(); const o = !isOpen() && ui && ui.querySelector('.offer #osave'); if (o && !at) { lastFocus = document.activeElement; o.focus({ preventScroll: true }); } else toggle(); }   // 1.16 #2: with the save card up, the keys go into it first
    else if (e.key === 'Escape' && (isOpen() || (focusHere() && ui.querySelector('.offer')))) { e.preventDefault(); e.stopImmediatePropagation(); if (isOpen()) close(); else shut(); }   // 1.17 #1 #13
  }, true);
  window.addEventListener('pagehide', () => { if (snap && open.pre && isOpen() && pan().querySelector('#dl') && GM_getValue(PEND, null)) { snap.ed = Object.assign({}, snap.ed, mine()); GM_setValue(PEND, snap); }   // 1.25 #3
    rows = []; open.pre = null; kept = {}; if (ui) { pan().hidden = true; pan().textContent = ''; } });   // 1.11 #13: Back shows the page without a dead panel

  // v1.7.0 #2 + #4: after Register / Create, offer to save; if the site shows an error, say so instead.
  // The snapshot (with the password) sits in Tampermonkey storage for 5 minutes, only so it survives the page change.
  const PEND = 'pending:' + site, PEND_TTL = 5 * 60 * 1000;
  const NOT = 'snooze:' + site, NOT_TTL = 864e5;
  const nots = () => { const n = GM_getValue(NOT, null); return (n && n.list || (n && n.who ? [n] : [])).filter(x => Date.now() - x.t < NOT_TTL); };   // 1.18 #12: every login you said no to
  const whoIs = (d, ed) => { const f = (id, v) => { const m = ed && ed[id]; return m && m.edited && m.base === (v || '') ? m.v : v || ''; }; return String(f('Username', d.username) || f('Email', d.email)).trim(); };   // 1.18 #6
  // 1.10.9 #2: every page clears the leftovers of ALL sites (before: only a new visit to the same site did)
  function sweep() {
    const now = Date.now();
    GM_listValues().forEach(k => {
      const ttl = /^pending:/.test(k) ? PEND_TTL : /^steps:/.test(k) ? STEP_TTL : /^snooze:/.test(k) ? 864e5 : /^who:/.test(k) ? WHO_TTL : /^done:/.test(k) ? 864e5 : /^sent:/.test(k) ? 6e4 : /^reopen:/.test(k) ? 12e4 : 0; if (!ttl) return;   // 1.27 #13
      const v = GM_getValue(k, null), left = v && v.t ? v.t + ttl - now : 0;
      if (left <= 0) GM_deleteValue(k); else if (ttl === PEND_TTL) setTimeout(sweep, left + 500);
    });
  }
  let snapHere = false;
  const HAD = 'done:last', hadIt = () => { const h = snap && GM_getValue(HAD, null); return !!(h && h.id === snap.t && !h.me.includes(ME)); }, ME = Math.random().toString(36).slice(2);   // 1.21 #7
  let gaps = new WeakSet();   // 1.22 #2: required boxes that were empty when the button was pressed
  const tellTabs = () => { if (snap) GM_setValue(HAD, { t: Date.now(), id: snap.t, me: ME }); };
  const checkTabs = () => { if (!isOpen() && ui && ui.querySelector('.offer #osave') && hadIt()) { snap = null; ui.querySelector('.offer').remove(); return true; } return false; };
  window.addEventListener('focus', checkTabs); document.addEventListener('visibilitychange', () => { if (!document.hidden) checkTabs(); }); window.addEventListener('pageshow', checkTabs);
  // 1.11 #6: only the form that holds the password box counts (an empty newsletter box is not an error); newPage = we are already on the next page
  // 1.22 #1: an alert can also bring good news ("Please verify your email address")
  const GOODNEWS = /\bsuccess|welcome|thank|\bcreated\b|\bsent\b|check your (inbox|messages|e-?mail(?! address| (and|or) (your )?(password|user|phone))|phone(?! number))|almost (done|there)|you(.re| are) (now )?(registered|signed up|all set)|(registration|sign-?up) (is |was )?(now )?(complete|successful)|password (is |was |has been |has )?(now )?(changed|updated|reset|saved|set)\b(?! (required|needed|link|request|code|page|instruc))|(account|profile|changes|settings) (is |are |was |were |has been |have been )?(now )?(updated|saved|activated|ready|active)\b|bienvenid|gracias|\bcread[oa]\b|enviamos|hemos enviado|se envi[oó]|[eé]xito|revisa tu (correo|bandeja|e-?mail)(?! (y|o) (tu )?(contrase|usuario|clave))|te (has registrado|registraste)|registro (complet|exitos)|contrase\S+ (se |fue |ha sido |est[aá] |ha )*(cambi|actualiz|guard|restablec)(ad[oa]|[oó])/i;
  const TOVERIFY = /(verify|confirm|activate) (your|the) (e-?mail|account)|(verifi[cq]\w*|confirm\w*|activ\w*) (tu|su) (correo|e-?mail|cuenta)/i;
  const BADNEWS = /\bstronger\b|\b(choose|enter|use|pick|provide|try|type|select) (a |an |some )?(different|another|valid|longer|shorter|unique)\b|\b(closed|unavailable)\b|please wait|\bcerrad[oa]\b|\b(elige|escoge|prueba|usa|introduce|ingresa|escribe) (con )?(otr[oa]|una? [^.!?]{0,30}(v[aá]lid|distint|diferent|m[aá]s ))|error|fail|invalid|incorrect|unsuccess|wrong|already|\bmust\b|\bnot\b|(do|does|did|is|are|was|could|can)n.t\b|cannot|unable|too (short|long|weak|many|common)|at least|(password|name|field|e-?mail|address|phone|this) (is|are) required|\btaken\b|in use|try again|expired|denied|blocked|sorry|inv[aá]lid|err[oó]ne|sin [eé]xito|\bya (existe|est[aá]|hay|fue|tiene)|\bdebes? |demasiad|al menos|obligatori|int[eé]nt|\bno (es|se|son|coincid|pud|pued|ha|hemos|est|cumple|v[aá]lid)/i;
  function goodNews(x, twoMails) {
    const s = x.replace(/[’‘]/g, "'").replace(/(didn't|did not|haven't|have not) (get|receive|see|got|received|seen)[^.?!]*[.?!]*( *(please )?(try|send|resend)[^.?!]*[.?!]*)?/gi, ' ').replace(/(^|[.!?]\s*)(if you|if this|si no|no (has |te )?(recib|lleg))[^.?!]*[.?!]*/gi, '$1 ')
      .replace(/(do not|don't) (forget|worry|share|reply|close)/gi, ' ').replace(/(will not|won't|cannot|can't|can not) [^.!?]*\b(until|unless|before)\b/gi, ' ').replace(/\bmust (first )?(?=verify|confirm|activate)/gi, ' ').replace(/\bdebes? (?=verific|confirm|activ)/gi, ' ');
    return !BADNEWS.test(s) && (GOODNEWS.test(s) || !twoMails && TOVERIFY.test(s));   // twoMails: "confirm your email" is then about the second box
  }
  // 1.26 #1 #3-#6: many ways to say no. STRONG = made for errors; role=alert and the other boxes count only with bad news in them
  const POPUP = '[role=dialog],[role=alertdialog],dialog[open],[class*="modal" i],[class*="popup" i]';   // 1.27 #2
  const STRONG = '.error,.errors,.invalid-feedback,.field-error,[class*="error" i],.alert-danger', LOUD = '[role=alert],[class*="alert" i],[class*="toast" i],[class*="snack" i],[class*="notif" i],[class*="notice" i],[class*="flash" i]',
    SOFT = LOUD + ',.text-danger,.help-block,[class*="danger" i],[class*="invalid" i],[class*="message" i],[class*="msg" i],[aria-live]';
  const MORE = /\bexists?\b|mismatch|\bproblems?\b|\brefused\b|\brejected\b|registrad[oa]\b|\brechazad|\bproblema\b/i, badNews = x => BADNEWS.test(x) || MORE.test(x), COOKIE = { test: x => /cookie|privacy|privacidad|consent/i.test(x) && (/cookie/i.test(x) || !/\b(must|required|need to|have to)\b|please (accept|agree|tick|check|confirm)|\bdebes?\b|obligatori|tienes que/i.test(x)) };   // 1.27 #5
  // 1.27: TAKEN = only a sign-up can be refused like this; WAIT = the site is still busy (#9); a question ("Have a problem?") is not an answer
  const TAKEN = /\b(already|ya) (been |est[aá] |fue |ha sido )?(taken|used|in use|exists?|registered|en uso|usad|registrad|existe)|\b(is|was|been) taken\b|\btaken\b|\bin use\b|\bexists\b|ya existe|(name|e-?mail|address|account|usuario|correo) (is |are |was )?(not (available|allowed|valid|accepted|created)|unavailable|invalid)|no est[aá] disponible|(session|link|invitation) (has |is )?expired/i;
  const SUBJ = /user ?name|e-?mail|password|account|phone|sign.?up|regist|usuario|correo|contrase|cuenta/i, VERIFY = /verif|confirm|activ/i;
  const WAIT = /\b(loading|processing|creating|saving|submitting|sending|signing you|setting .{0,12}up|redirecting|checking|verifying|one moment|just a (moment|second|sec|minute)|hold on|please wait|cargando|procesando|creando|guardando|enviando|verificando|redirigiendo|un momento|espera|espere)\b/i;
  const busy = x => WAIT.test(x) && !/\d|before|again|antes/i.test(x) && !badNews(x.replace(/please wait/gi, ' '));
  // 1.31: wishes and refusals that only mean something while the form is still there
  const ASKS = /\bplease (fill|complete|correct|fix|tick|accept|agree|select|choose|type|provide|add|use (a|an|your|only)\b|check (the |this )?(box|form|field)|enter (?!(the |your |a )?(\S+ )?(code|pin|link)))|fill (in|out) (all|every|the|this)|\bbelongs? to (some|another)|(name|word|e-?mail|address|this) is reserved\b|\bbeen used\b|\bonly (use )?(letters|numbers|digits|lower|latin)|\d+ (letters|characters|digits|numbers|symbols)( or)? (fewer|less|more)\b|\d+ or (fewer|less|more) (letters|characters|digits)|too (simple|easy|similar|large|big|old|young)|easy to guess|(password|name|e-?mail|phone) needs\b|(passwords?|e-?mails?) (differ|are different)|data breach|\bleaked\b|compromised|connection (was |is )?(lost|interrupted)|timed out|\boops\b|\bbroke\b|reached (the|your) (limit|maximum)|limit (was |has been )?reached|completa (todos|el|los|este)|\brellen[ae]|\bdeben\b|\bocupad[oa]\b|\bmuy (cort|larg|d[eé]bil|simple|com[uú]n|f[aá]cil)|\b(es|son) (d[eé]bil|diferente|distint)|s[oó]lo (se )?(permit|acept|puede|letras)|\bacept[ae] (los|las) (t[eé]rm|cond|pol)|(?<!s[oó]lo )\bfaltan? (el|la|un|una|los|las)\b|\bups\b|\bfall[oó]|f[aá]cil de adivinar/i;
  const BROKE = /^\W*(error )?(429|500|502|503|504)\b|bad gateway|service (is )?(temporarily )?unavailable|internal server|^\W*(access denied|forbidden)|too many requests|\b(down for|under) maintenance|\boops\b|something broke|en mantenimiento/i;   // a heading, after the form is gone
  let formHere = false;
  const noAsk = x => x.replace(/[’‘]/g, "'").replace(/(?<!\bwe )\b(didn't|did not|haven't|have not) (get|receive|see|got|received|seen)\b[^.?!]*[.?!]*( *(please )?(try|send|resend)[^.?!]*[.?!]*)?/gi, ' ').replace(/[^.!?]*\?+/g, ' ');
  // 1.28 #7: "Do not close this window", "You will not be charged" are not errors
  const calm = x => x.replace(/[’‘]/g, "'").replace(/\b(do not|don't|no need to|not need to) (close|need|worry|share|refresh|reload|leave|forget|miss|reply|press)\b[^.!?]*/gi, ' ').replace(/\b(will not|won't|not) be (charged|billed|shared)\b/gi, ' ').replace(/\b(must|needs? to|has to) (first )?be (approved|reviewed|activated|verified|confirmed)\b|\b(not|isn't) (yet (ready|active|activated|approved|live|verified|confirmed|set up)|(ready|active|activated|approved|live|verified|confirmed|set up) yet)\b/gi, ' ');   // 1.31: it worked, a person still has to look at it
  const asks = x => formHere && ASKS.test(noAsk(x)) && !GOODNEWS.test(x), says = x => (badNews(calm(noAsk(x))) || asks(x)) && !busy(x);
  const HARD = /error|fail|invalid|incorrect|wrong|problems?\b|\bmust\b|required|too (short|long|weak|many|common)|at least|stronger|match|coincid|expired|denied|declined|blocked|try again|inv[aá]lid|err[oó]ne|\bdebes? |obligatori|demasiad|al menos|int[eé]nt|could ?n.t|cannot|can.t|unable|no (se )?pud/i;
  const calmOnly = t => badNews(t) && !badNews(calm(t));
const reds = new Map(); let inkpot = null;   // 1.29 #1
  const clear = c => /^transparent$|[,/]\s*0\)$/.test(c);
  function redBar(e) {   // 1.30 #3
    for (let n = e, k = 0; n && k < 5 && !/^(BODY|MAIN|FORM|HTML)$/.test(n.tagName); n = n.parentElement, k++) { const c = getComputedStyle(n).backgroundColor; if (!clear(c)) return !n.querySelector('input,select,textarea') && redOf(c, 0.985); }
    return false;
  }
  let brand = new Set();   // 1.31: the shop's own red (its headings and links) is not an alarm
  const red = e => { const c = getComputedStyle(e).color; return redOf(c) && !brand.has(c); };
  const edgy = el => [el, el.parentElement, el.parentElement && el.parentElement.querySelector(':scope > fieldset')].some(x => { if (!x || x.tagName === 'FORM' || x !== el && x.querySelectorAll('input').length > 1) return false; const s = getComputedStyle(x);
    return ['Top', 'Bottom'].some(k => parseFloat(s['border' + k + 'Width']) > 0 && !clear(s['border' + k + 'Color']) && redOf(s['border' + k + 'Color'])) || s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 && redOf(s.outlineColor) || (s.boxShadow.match(/[a-z]+\([^)]*\)/g) || []).some(c => !clear(c) && redOf(c)); });
  let wasEdge = new WeakSet(); const toldEdge = new WeakSet();
  function redOf(c, top = 0.84) {
    const key = c + top; if (reds.has(key)) return reds.get(key);
    let v = (c.match(/^rgba?\((\d+)\D+(\d+)\D+(\d+)/) || []).slice(1).map(Number);
    if (!v.length) try { inkpot = inkpot || Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true }); inkpot.clearRect(0, 0, 1, 1); inkpot.fillStyle = c; inkpot.fillRect(0, 0, 1, 1); v = [...inkpot.getImageData(0, 0, 1, 1).data]; } catch (x) { v = [0, 0, 0]; }
    const [r, g, bl] = v, hi = Math.max(r, g, bl), lo = Math.min(r, g, bl), L = (hi + lo) / 510, S = hi === lo ? 0 : (hi - lo) / 255 / (1 - Math.abs(2 * L - 1)), H = hi === lo ? 0 : 60 * (g - bl) / (hi - lo);
    const is = r === hi && S > 0.45 && L > 0.2 && L < top && H <= 14 && H >= -16; reds.set(key, is); return is;
  }   // 1.28 #5
  const STOPPED = /went wrong|error (has )?occurred|(couldn.t|could not|can.t|cannot|unable to) (create|complete|process|register|sign you)|(sign-?up|registration) failed|try again later|sali[oó] mal|ocurri[oó] un error|no (se pudo|pudimos|hemos podido) (crear|completar|registrar)|int[eé]ntalo (de nuevo )?m[aá]s tarde/i;
  const stopped = t => STOPPED.test(noAsk(t).replace(/(^|[.!?]\s*)si\b[^.!?]*/gi, ' ').replace(/\b(if|when|whenever|in case|should|cuando)\b[^.!?]*/gi, ' '));   // 1.29 #5
  const sayOf = e => { let t = ''; if (!e.querySelector('button,[role=button]')) t = e.innerText || ''; else {   // 1.27 #6
    const w = e.ownerDocument.createTreeWalker(e, 4); let n; while ((n = w.nextNode())) { const p = n.parentElement, b = p.closest('button,[role=button],script,style'); if (b && b !== e && e.contains(b) || !p.getClientRects().length) continue; const c = getComputedStyle(p); if (c.visibility !== 'hidden') t += n.data + (/^inline/.test(c.display) ? '' : ' '); } }
    return t.trim().replace(/\s+/g, ' '); };
  const shown = e => e !== hostEl && vis(e) && (!e.checkVisibility || e.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  let before = new Set(); const told = new Set();   // what the page already said when you pressed its button (a hint is not an answer)
  let wasCalm = new Set();   // 1.30 #1: not red when you pressed
  const nd = t => t.replace(/\d+/g, '#');   // 1.29 #4
  const pageSays = () => new Set(roots().flatMap(rt => [...rt.querySelectorAll([STRONG, SOFT, POPUP, 'h1,h2,h3,p'].join())]).filter(shown).map(sayOf).concat(roots().flatMap(plain).map(x => x[0])).filter(t => t && !told.has(t)).map(nd));
  // 1.27 #1: many sites show the error as plain red text, with no name that says "error"
  function plain(root) {   // gives [text, is it red, is it close to the password box]
    const own = pwIn(root).filter(vis), spots = new Set(own.map(b => { const f = formOf(b), up1 = n => n.parentElement && n.parentElement !== b.ownerDocument.body ? n.parentElement : n; if (f) return up1(f);
      for (let n = b.parentElement; n && n !== b.ownerDocument.body; n = n.parentElement) if ([...n.querySelectorAll(BTN)].some(x => vis(x) && !isEye(x))) return up1(n); return null; }).filter(Boolean));
    const wide = new Set([...spots].map(n => { while (n.parentElement && n.parentElement !== n.ownerDocument.body && n.tagName !== 'MAIN' && !n.matches(POPUP)) n = n.parentElement; return n; }));   // 1.28 #3
    return [...new Set([...wide].flatMap(f => [...f.querySelectorAll('p,span,div,li,small,strong,b,em,td,i,h1,h2,h3,h4,h5,h6,label,font,dd,legend,output')].concat([...f.querySelectorAll('*')].filter(x => x.localName.includes('-')))))].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()) && !e.closest('button,a,[role=button],select,option,nav,footer') && !e.querySelector('input,select,form')
      && (q => !q || own.some(b => q.contains(b)))(e.closest(POPUP)) && shown(e)).map(e => [sayOf(e), red(e) || redBar(e), [...spots].some(x => x.contains(e)), !!e.closest('label,legend')]).concat([...spots].flatMap(f => [...f.querySelectorAll('[data-error],[data-msg],[data-message],[data-validate],[data-tooltip],[class*="error" i],[class*="valid" i],span,small,label')].slice(0, 300)).filter(shown).flatMap(e => ['::after', '::before'].map(p => { const s = getComputedStyle(e, p), t = (s.content || '').replace(/^attr\(([\w-]+)\)$/, (m, a) => JSON.stringify(e.getAttribute(a) || '')); return /^".{6,300}"$/.test(t) && s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0' ? [t.slice(1, -1).replace(/\\"/g, '"'), redOf(s.color) && !brand.has(s.color), true, false] : null; }).filter(Boolean)))   // 1.31: words that live in the style sheet
      .filter(x => x[0].length > 2 && x[0].length <= 300);   // 1.28 #1 #2
  }
  // 1.27 #4 #11: the page's own hints = there before you typed anything; a warning that came while typing is not a hint
  let hints = null, hintsAt = '', pressedAt = 0;
  const readHints = () => { if (hintsAt !== location.href) { hintsAt = location.href; hints = pageSays(); } };
  function readBefore() {
    const now = Date.now(), again = now - pressedAt < 4000; pressedAt = now; if (again) return;   // 1.27 #3: pressed twice, or click + submit
    brand = new Set(roots().flatMap(rt => [...rt.querySelectorAll('h1,h2,h3,a')]).filter(e => shown(e) && !e.closest(STRONG) && !told.has(sayOf(e)) && !badNews(sayOf(e))).map(e => getComputedStyle(e).color));
    wasEdge = new WeakSet(roots().flatMap(rt => [...rt.querySelectorAll('input')]).filter(el => !toldEdge.has(el) && vis(el) && edgy(el)));
    before = pageSays(); { const a = roots().flatMap(plain), hot = new Set(a.filter(x => x[1]).map(x => nd(x[0]))); wasCalm = new Set(a.map(x => nd(x[0])).filter(t => !hot.has(t))); } if (hintsAt !== location.href) readHints(); before.forEach(t => { if (TAKEN.test(noAsk(t)) && !hints.has(t)) before.delete(t); });
  }
  const short = t => t.length > 220 ? cut(t, 215).replace(/\s+\S*$/, '') + '…' : t;
  function siteError(newPage) { const t = findError(newPage); if (t) told.add(t); return short(t); }
  function findError(newPage) {
    const seen = el => { const r = el.getBoundingClientRect(); return r.width && r.height; }, own = roots().flatMap(rt => pwIn(rt)).filter(vis), isLog = b => /current-password/i.test(b.autocomplete || '') || !/new-password/i.test(b.autocomplete || '') && !makesNew(b) && (LOGIN.test(document.title + ' ' + location.pathname) || /inicio de sesi/i.test(document.title));
    const next = !own.length && roots().some(rt => [...rt.querySelectorAll('input,select,textarea')].some(el => /^(text|tel|number|date|select-one|textarea|)$/.test(el.type) && vis(el))), MINE = next ? /user ?name|password|sign.?up|regist|usuario|contrase/i : SUBJ;   // 1.30 #4
    formHere = own.length > 0 && !newPage;
    const hasForm = own.length > 0 && !(newPage && own.length === 1 && isLog(own[0]));   // 1.28 #8
    for (const root of roots()) {
      const boxes = pwIn(root).filter(seen);
      const near = el => boxes.some(b => (b.form ? b.form === el.form : !el.form));
      const typed = [...root.querySelectorAll('input')].filter(el => /^(text|email|tel|password|)$/.test(el.type) && seen(el) && near(el)), mails = typed.filter(el => el.type === 'email' || /e-?mail|correo/.test(words(el))).length;
      const wiped = typed.length > 0 && typed.every(el => !el.value);   // 1.22 #2: the site emptied the whole form = it went through
      const bad = [...root.querySelectorAll('input,select,textarea')].find(el => seen(el) && near(el) && !(wiped && !gaps.has(el) && (!el.willValidate || el.validity.valueMissing || el.validity.valid)) &&
        (el.getAttribute('aria-invalid') === 'true' || (el.willValidate && !el.checkValidity() && !(newPage && el.validity.valueMissing))));
      if (bad && bad.validationMessage) return bad.validationMessage;
      const said = bad ? ((bad.getAttribute('aria-errormessage') || '') + ' ' + (bad.getAttribute('aria-describedby') || '')).split(/\s+/).map(id => id && root.getElementById(id)).filter(x => x && shown(x)).map(x => [sayOf(x), red(x)]).find(([t, r]) => t.length > 2 && t.length <= 300 && (r || badNews(t)) && !(hints && hints.has(nd(t)))) : null;   // 1.29 #7
      if (said) return said[0];
      const ok = e => shown(e) && ![...e.querySelectorAll('input,form,nav,h1')].some(vis) && !e.closest('[class*="chat" i],[id*="chat" i],[id*="intercom" i]'), good = t => goodNews(t, mails > 1);
      const hint = t => !newPage && !told.has(t) && (hints && hints.has(nd(t)) || before.has(nd(t)) && !badNews(t));
      // 1.27 #10 #12: the form is gone: only words about this sign-up count, not every notice on the page
      const both = newPage && own.length > 0 && /sign.?(me.?)?up|regist|create|\bjoin\b|crear/i.test(document.title + ' ' + location.pathname);   // 1.29 #3
      const about = (t, sure) => hasForm || both && says(t) && !GOODNEWS.test(t) && !VERIFY.test(t) || TAKEN.test(noAsk(t)) || stopped(t) || sure && !GOODNEWS.test(t) && MINE.test(t) && !VERIFY.test(t) && says(t);
      const al = [...root.querySelectorAll(STRONG)].filter(ok).map(sayOf).find(t => t.length > 2 && t.length <= (badNews(t) ? 900 : 300) && !good(t) && !busy(t) && !hint(t) && about(t, true));
      if (al) return al;
      const soft = [...root.querySelectorAll(newPage ? LOUD : SOFT)].filter(ok).map(e => [sayOf(e), e.getAttribute('role') === 'alert'])
        .filter(([t, r]) => t.length > 2 && t.length <= (r ? 900 : 300) && !COOKIE.test(t) && !good(t) && !busy(t) && !hint(t) && about(t, r) && (r ? says(t) || !newPage && !before.has(nd(t)) : (says(t) || !newPage && TAKEN.test(t)) && (newPage || !before.has(nd(t))))).sort((x, y) => x[0].length - y[0].length)[0];
      if (soft) return soft[0];
      const pop = [...root.querySelectorAll(POPUP)].filter(ok).map(sayOf).filter(t => t.length > 2 && t.length <= 300 && !COOKIE.test(t) && !good(t) && !busy(t) && !before.has(nd(t)) && (TAKEN.test(noAsk(t)) || stopped(t) || MINE.test(t) && says(t) && !VERIFY.test(t))).sort((x, y) => x.length - y.length)[0];
      if (pop) return pop;
      const turned = newPage || wiped ? null : plain(root).find(([t, r, near, lab]) => r && near && (wasCalm.has(nd(t)) || told.has(t)) && !(lab && t.length < 30 && !says(t)) && t.length > 5 && !good(t) && !COOKIE.test(t) && !busy(t)); if (turned) return turned[0];
      const text = plain(root).find(([t, r, near]) => !good(t) && !COOKIE.test(t) && !busy(t) && (newPage ? near && TAKEN.test(noAsk(t)) : !before.has(nd(t)) && (TAKEN.test(t) || stopped(t) || (near || r) && (HARD.test(calm(noAsk(t))) || asks(t)) && says(t) || near && r && !calmOnly(t)))); if (text) return text[0];
      if (bad) return `Check "${labelOf(bad)}".`;
      const edge = newPage || wiped ? null : typed.find(el => el !== root.activeElement && !wasEdge.has(el) && edgy(el)); if (edge) { toldEdge.add(edge); return `Check "${labelOf(edge)}".`; }   // 1.31
    }
    if (!roots().some(rt => pwIn(rt).some(vis))) { const p = roots().flatMap(rt => [...rt.querySelectorAll('h1,h2,h3,p')]).filter(shown).map(sayOf).find(t => t.length <= 200 && stopped(t) && (newPage || !before.has(nd(t)))); if (p) return p;
      const h = roots().flatMap(rt => [...rt.querySelectorAll('h1,h2')]).filter(shown).map(sayOf).find(t => t.length <= 120 && BROKE.test(t) && (newPage || !before.has(nd(t)))); if (h) return h; }   // 1.31   // #5: the form is gone, but not because it worked
    return '';
  }
  function dismiss(keep) { if (keep !== true) { GM_deleteValue(PEND); snap = null; } const o = ui && ui.querySelector('.offer'); if (!o) return; const back = focusHere() && lastFocus; o.remove(); if (back && back.focus) back.focus({ preventScroll: true }); }   // 1.17 #13
  function shut() {   // 1.24 #6: the X (or Esc) can be taken back for 10 seconds
    const s = snap, ask = ui && ui.querySelector('.offer #osave'), was = offer.last || ['save']; dismiss(); if (s && ask) gone(s, was);
  }
  function gone(s, was, undone) {   // 1.26 #8: "Not now" too
    offer('gone', undone ? 'day' : ''); const o = ui.querySelector('.offer'); shut.pw = s.d.password;
    o.querySelector('#oback').onclick = () => { clearTimeout(shut.t); if (undone) undone(); snap = s; GM_setValue(PEND, s); offer(...was); };
    clearTimeout(shut.t); shut.t = setTimeout(function end() { if (!o.isConnected || !o.querySelector('#oback')) return; if (document.hidden) { document.addEventListener('visibilitychange', () => { shut.t = setTimeout(end, 10000); }, { once: true }); return; } if (o.matches(':hover') || focusHere()) { shut.t = setTimeout(end, 2000); return; } o.remove(); }, 10000);
  }
  function offer(kind, msg, chg) {
    ensureUI(); if (isOpen()) return; if (kind === 'save' || kind === 'err') offer.last = [kind, msg];   // 1.25 #4
    let o = ui.querySelector('.offer');
    if (!o) { if (!sides.mine) sides.now = undefined; o = document.createElement('section'); o.className = 'pan offer'; o.setAttribute('role', 'region'); o.setAttribute('aria-live', 'polite'); o.setAttribute('aria-label', 'Enpass Signup Capture'); ui.append(o); o.addEventListener('focusin', e => { if (e.relatedTarget && e.relatedTarget.getRootNode() !== ui) lastFocus = e.relatedTarget; }); }
    o.dataset.k = kind;
    const ch = snap && snap.change, who = snap ? whoIs(snap.d, snap.ed) : '';
    const head = t => `<div class="oh"><div class="mark">${svg('key', 16)}</div><b>${t}</b><button class="ib" id="mv" title="Move to the other side" aria-label="Move to the other side">${svg('side', 16)}</button><button class="ib" id="ox" title="Close" aria-label="Close">${svg('x', 16)}</button></div>`;
    const more = () => { if (!snap) return ''; const M = model(snap.d), ed = snap.ed || {}, pv = ed.Password && ed.Password.edited ? ed.Password.v : snap.d.password, x = M.filter(r => r.v && (r.g !== 'login' || /^(TOTP|Recovery)/.test(r.h))).map(r => r.label || r.h), out = [];
      const S = strength(pv || '', M), fx = mailFix(ed.Email && ed.Email.edited ? ed.Email.v : snap.d.email);
      if (x.length) out.push(`<p class="dim">Also saved: ${esc(x.slice(0, 3).join(', '))}${x.length > 3 ? ` and ${x.length - 3} more` : ''}</p>`);   // 1.33 #15
      if (fx) out.push(`<div class="note warn">${svg('warn', 14)}<span>Is the email right? Did you mean <b>${esc(fx)}</b>? Press <b>Review</b> to change it here.</span></div>`);   // #4
      if (S.lvl === 'weak' && !/^\d{4,8}$/.test(pv)) out.push(`<p class="weakp">${svg('warn', 13)} Weak password: ${esc(S.why)}.</p>`);   // #9
      return out.join(''); };
    if (kind === 'err') o.innerHTML = head('Not saved yet') + `<p>The site shows a problem: <i>${esc(msg)}</i></p><p class="dim">${BROKE.test(msg) ? 'This is a fault on their side, not yours. Go back and try again later. If the account was made after all, press the button below.' : 'Fix it and press the button again. Capture will offer to save after that.'}</p>
      <div class="oa"><button class="btn" id="osave">${ch ? 'Update anyway' : 'Save anyway'}</button></div>`;
    else if (kind === 'gone') o.innerHTML = head('Not saved') + `<p class="dim">${msg === 'day' ? 'Capture will not ask about this login again today.' : 'Closed without saving this login.'}</p><div class="oa"><button class="btn" id="oback">${svg('redo', 15)}Bring it back</button></div>`;
    else if (kind === 'late') o.innerHTML = head(chg ? 'The site did not change it' : 'The site said no') + `<p>The site shows a problem: <i>${esc(msg)}</i></p><p class="dim">${chg ? 'But the new password was already sent to Enpass. Fix the form and press the button again, or take it back with <b>Undo</b> in “Enpass import settings” on your Desktop.' : 'But this login was already sent to Enpass. Fix the form and press the button again. If you give up, take it back with <b>Undo</b> in “Enpass import settings” on your Desktop.'}</p>`;
    else if (kind === 'msg') o.innerHTML = head('Signup Capture') + `<p>${esc(msg)}</p>`;
    else o.innerHTML = head(ch ? 'Update the password in Enpass?' : 'Save this login to Enpass?') + `<p class="dim">${esc(snap && snap.d.src ? snap.d.src.host : host)}${who ? ' · ' + esc(who) : ''}</p>${who || ch ? '' : '<p>No username or email found on this page.</p>'}${snap && snap.d.mismatch && !(snap.ed && snap.ed.Password && snap.ed.Password.edited) ? `<div class="note warn">${svg('warn', 14)}<span>The two password boxes were not the same. The last one will be saved. Press <b>Review</b> to check it.</span></div>` : ''}${more()}
      <div class="oa"><button class="btn pri" id="osave">${svg(who || ch ? 'down' : 'user')}${ch ? 'Update in Enpass' : who ? 'Save to Enpass' : 'Add it and save'}</button><button class="btn" id="orev">Review</button><button class="btn ghost" id="ono" title="Do not ask again today for this login">Not now</button></div>`;
    o.querySelector('#ox').onclick = kind === 'save' || kind === 'err' ? shut : dismiss; sides();
    const g = id => o.querySelector(id); g('#mv').onclick = () => sides(true);
    if (g('#ono')) g('#ono').onclick = () => { const s = snap, was = offer.last, sn = GM_getValue(NOT, null), sv = saved, d = snap.d, w = whoIs(d, snap.ed).toLowerCase(), R = d.raw || { u: d.username, e: d.email }; if (w) GM_setValue(NOT, { t: Date.now(), list: nots().filter(x => x.who !== w || x.ch !== !!d.change).concat({ t: Date.now(), who: w, ch: !!d.change }).slice(-20) }); saved = { p: d.password, u: R.u, e: R.e }; tellTabs(); dismiss(); gone(s, was, () => { if (sn) GM_setValue(NOT, sn); else GM_deleteValue(NOT); GM_deleteValue(HAD); saved = sv; }); };   // 1.17 #2: quiet for a day, for this login only
    if (g('#orev')) g('#orev').onclick = () => { const d = snap.d, ed = snap.ed; dismiss(true); open(d, ed); };
    if (g('#osave')) g('#osave').onclick = () => { if (checkTabs()) { offer('msg', 'You already answered this in another tab, so nothing was saved twice.'); return; } const d = snap.d, ed = snap.ed; dismiss(true); open(d, ed);
      if (!who && !ch) { const v = pan().querySelector('.val[aria-label="Email"]'); flash('warn', 'warn', 'Type the username or email of this login, then press Save to Enpass.'); if (v) setTimeout(() => v.focus(), 0); }   // 1.18 #4
      else if (!(d.lost && d.lost.length)) download(true); };
    if (kind === 'msg') setTimeout(() => o.isConnected && o.remove(), 6000);
  }
  const GO = /^\W*(next|siguiente)\W*$|place (my |your )?order|pay now|realizar (el )?pedido|\bpagar\b|sign ?(me )?up|register|create|join|continue|submit|save|change|update|reset.{0,6}pass|get started|\bstart\b(?! over)|finish|complete|\bdone\b|confirm|proceed|\bagree\b|\bset.{1,8}pass|activate|accept.{1,8}invit|activar|establecer|open (an |my )?account|let.?s go|reg[ií]str|\bcrear\b|[uú]nete|unirse|continuar|guardar|cambiar|empezar|finalizar|enviar|aceptar/i;   // 1.19 #4 #5
  const BTN = 'button,input[type=submit],input[type=button],input[type=image],[role=button]';
  // 1.22 #3: the words of a button; an icon-only one is read by its hidden name
  const btnText = b => { const s = (b.innerText || (b.type === 'image' ? '' : b.value) || '').trim(); if (/[a-z]/i.test(s)) return s;
    const i = b.querySelector && b.querySelector('img[alt],[aria-label],svg title'); return b.getAttribute && (b.getAttribute('aria-label') || b.getAttribute('alt') || b.getAttribute('title') || i && (i.getAttribute('alt') || i.getAttribute('aria-label') || i.textContent)) || s; };
  // 1.22 #3: a link or plain box that only looks like a button; a link that opens another page is not one
  const goesAway = x => x.tagName === 'A' && !/^\s*(#|javascript:|$)/i.test(x.getAttribute('href') || '');
  const looksBtn = x => !!x.matches && (x.matches('a,[tabindex],[onclick],[class*="btn" i],[class*="button" i]') || /-(btn|button)$/.test(x.localName)) && !x.matches('form,input,select,textarea,label,body') && !goesAway(x) && !x.closest('nav,[role=tab],[role=tablist]');
  const FAKE = /^\W*(sign ?(me )?up( now| free)?|register( now)?|create|create (an |my |your |a )?(free |new )?(account|profile|login)|join( now| free| us)?|get started|continue|next|submit|save( changes)?|(change|update|reset|set|save)( my| your| new)? password|finish|done|activate( my| your)?( account)?|accept (the |my )?invit\w*|reg[ií]str[\wáéíóú]*|crear( mi| una| la)?( cuenta)?|continuar|siguiente|guardar( cambios)?|cambiar( mi| la| tu)? contrase\S+|unirse|[uú]nete|enviar)[^a-z]*$/i;
  const isFake = x => looksBtn(x) && FAKE.test((x.innerText || x.getAttribute('aria-label') || '').trim());
  function related(x, boxes) {
    const a = up(x); if (boxes.includes(x)) return true;
    return boxes.some(p => { const f = formOf(p); if (f) return x === f || x.form === f || a.includes(f);
      for (const n of up(p)) if (n.querySelectorAll && [...n.querySelectorAll(BTN)].some(b => vis(b) && !isEye(b) && btnText(b).trim().length > 1)) return a.includes(n);   // no form: the block around the box that holds its button
      return true; });
  }
  // 1.23 #1: "Create a password" at a checkout, or a ticked "Create an account"
  const makesNew = el => !/current-password/i.test(el.autocomplete || '') && (/\b(create|choose|pick|make|set|set up) (a |an |your |my )?(new |account |secure |strong )?password|\b(crea|crear|cree|elige|elegir|escoge|define) (una |tu |su |la )?(nueva )?contrase/i.test(labelFull(el) + ' ' + (el.placeholder || '') + ' ' + (el.getAttribute('aria-label') || '')) ||
    [...(formOf(el) || el.getRootNode()).querySelectorAll('input[type=checkbox]')].some(c => c.checked && /\b(create|open|make) (an |my |a )?(new |free )?account|crear? (una |mi )?cuenta/i.test(labelFull(c))));
  // 1.23 #3: a button for something else on the page ("Change country", "Update photo")
  const SIDE = /^\W*((change|update|cambiar|actualizar)\s+(?!.*(pass|contrase|clave|account|cuenta|profile|perfil|changes|cambios|continue))\S|(save|guardar)\s+.*(preferenc|address|direcci|draft|borrador|for later|para despu|cookie))/i;
  const BARE = /^\W*(save|save changes|continue|submit|finish|done|guardar|guardar cambios|continuar)\W*$/i;
  const ownBtn = el => { const f = formOf(el); return !!f && [...f.querySelectorAll('button,input[type=submit],input[type=image]')].some(x => x.type !== 'button' && x.type !== 'reset' && vis(x) && !isEye(x)); };
  const SENT = 'sent:' + site;   // 1.26 #2: saved first, button pressed after: if the site says no, say it (no login data in here)
  const tooLate = (e, ch) => { if (isOpen()) close(); offer('late', e, ch); };
  function thenYes() {   // 1.28 #10: "Not saved yet" is showing and the site says it worked after all
    let n = 0; clearInterval(trigger.w); trigger.w = setInterval(() => { const o = ui.querySelector('.offer'); if (++n > 60 || !snap || isOpen() || !o || o.dataset.k !== 'err') { clearInterval(trigger.w); return; }
      if (siteError()) return;   // 1.29 #6: the form may still be there
      if (!roots().flatMap(rt => [...rt.querySelectorAll('h1,h2,h3,p,[role=alert],[role=status],[class*="success" i]')]).filter(shown).map(sayOf).some(t => t.length < 200 && !before.has(nd(t)) && goodNews(t.replace(/welcome (to|back)\b/gi, ' ')))) return;
      clearInterval(trigger.w); const had = focusHere(); offer('save'); if (had) ui.querySelector('#ox').focus({ preventScroll: true }); }, 1000);
  }
  function afterSave(ch) {
    { const o = ui && ui.querySelector('.offer'); if (o && o.dataset.k === 'late') dismiss(); }   // 1.28 #11
    GM_setValue(SENT, { t: Date.now(), ch }); let n = 0; clearTimeout(trigger.t); clearInterval(trigger.w); clearInterval(afterSave.w);
    afterSave.w = setInterval(() => { if (++n > 100 || isOpen() && pan().querySelector('#dl')) { clearInterval(afterSave.w); return; } if (n < 3 || n > 22 && n % 3) return; const e = siteError(); if (e) { clearInterval(afterSave.w); GM_deleteValue(SENT); tooLate(e, ch); } }, 900);
  }
  function trigger(ev) {
    if (!roots().some(rt => pwIn(rt).length)) { clearInterval(trigger.w); clearInterval(afterSave.w); GM_deleteValue(SENT); return; }   // 1.17 #17: no password box, nothing to do; 1.27 #12
    if (!roots().some(rt => pwIn(rt).some(vis)) && !(f => f && pwIn(f).length)(formOf(ev.target))) { clearInterval(trigger.w); clearInterval(afterSave.w); GM_deleteValue(SENT); return; }   // 1.28 #9
    const at = ev.target, form = isOpen() && !!pan().querySelector('#dl'); pressed = formOf(at);   // form = the panel is open and not saved yet
    const skip = otherForms(), d = merged(); pressed = null; if (!d.password) return;
    gaps = new WeakSet(roots().flatMap(rt => [...rt.querySelectorAll('input,select,textarea')]).filter(el => el.validity && el.validity.valueMissing));   // 1.22 #2
    readBefore();
    if (saved && saved.p === d.password && saved.u === d.raw.u && saved.e === d.raw.e) { if (saved.sent) afterSave(!!d.change); return; }   // 1.14 #10: already saved from this page
    const ed = Object.assign({}, keptEl && !keptEl.isConnected && !loadSteps() ? {} : kept, mine()), me = whoIs(d, ed).toLowerCase();
    if (!form && me && nots().some(x => x.who === me && x.ch === !!d.change)) return;   // 1.17 #2
    const seen = roots().flatMap(rt => pwIn(rt)).filter(el => { const r = el.getBoundingClientRect(); return r.width && r.height && getComputedStyle(el).visibility !== 'hidden' && !skip.has(el.form) && !isPin(el); });   // 1.10.9 #8: visible boxes only
    const boxes = seen.length;
    // 1.10.8: judge by the pressed button, page title and address only; the form's links ("Register", "Create user ID") made bank log-ins look like signups
    const t = ev.target, real = ev.submitter || (t.closest && t.closest(BTN)) || null, b = real || (isFake(t) ? t : null);
    // 1.18 #8: a button that has nothing to do with the password form ("How it works") is not "Sign up"
    const OUT = /^\W*(sign ?up|register|get started|reg[ií]str|crear\b|continuar\W*$|unirse|guardar( cambios)?\W*$|cambiar (la |mi )?contrase|create\b|join( now| free| us)?\W*$|continue\W*$|submit|save( changes)?\W*$|change (my )?password|finish|done\W*$)/i;
    if (seen.length && !related(at, seen) && !(real && OUT.test(btnText(b).trim()) && !(BARE.test(btnText(b)) && ownBtn(seen[0])))) return;
    if (b && !d.change && SIDE.test(btnText(b).trim())) return;
    if (b && !real && boxes === 1 && !(seen[0].autocomplete || '').includes('new-password') && [...(formOf(seen[0]) || seen[0].getRootNode()).querySelectorAll(BTN + ',a,[class*="btn" i],[class*="button" i]')].some(x => x !== b && vis(x) && !goesAway(x) && btnText(x).length < 30 && LOGIN.test(btnText(x)))) return;   // "Sign up" beside a log-in box
    const btn = (b ? btnText(b) : '').trim();   // 1.11 #10
    const ctx = btn + ' ' + (LOGIN.test(document.title) ? '' : document.title) + ' ' + location.pathname;
    const newPw = seen.some(el => /(^|\s)new-password(\s|$)/i.test(el.autocomplete || '')) || boxes === 1 && !LOGIN.test(btn) && makesNew(seen[0]);
    // 1.13 #11: "Create account" beside a filled-in log-in box only leads to the sign-up page
    const txt = x => btnText(x).trim(), pf = seen[0] && seen[0].form;
    if (boxes === 1 && !newPw && !d.change && b && (b.type !== 'submit' || !b.form) && ((seen[0].autocomplete || '').toLowerCase() === 'current-password' || (pf && [...pf.querySelectorAll('button,input[type=submit]')].some(x => x !== b && x.type === 'submit' && LOGIN.test(txt(x)))))) return;
    if (!(form || boxes >= 2 || newPw || d.change || loadSteps() || !LOGIN.test(btn) && /sign.?(me.?)?up|register|reg[ií]str|create|join|new.?account|change.?password|enrol|get.?started|free.?trial|open.{1,4}account|\bcrear\b|nueva cuenta|[uú]nete|unirse|inscri|cambiar (la |tu )?contrase|\bset.{1,8}password|activate.{1,8}account|accept.{1,8}invit|invit\w*.accept|(crear?|establecer) (una |la |tu )?contrase|activar.{1,6}cuenta/i.test(ctx) && !(boxes === 1 && (seen[0].autocomplete || '').toLowerCase() === 'current-password'))) return;   // plain log-ins: no offer
    d.src = { title: d.change ? TITLE : niceTitle(), origin: location.origin, host, site };
    snap = { d, ed, t: Date.now(), change: !!d.change }; snapHere = true;
    GM_setValue(PEND, snap); setTimeout(sweep, PEND_TTL + 500);
    clearTimeout(trigger.t); clearInterval(trigger.w); trigger.t = setTimeout(() => {
      if (!snap) return;   // saved meanwhile
      const e = siteError();
      if (isOpen()) {   // 1.18 #1 #2
        if (pan().querySelector('#dl')) {
          const say = x => flash('warn', 'warn', `The site shows a problem: ${x.replace(/[.\s]+$/, '')}. Fix it on the page and press its button again.`);   // 1.21 #5
          if (e) say(e); else { let k = 0; clearInterval(trigger.w); trigger.w = setInterval(() => { if (++k > 90 || !snap || !isOpen() || !pan().querySelector('#dl')) { clearInterval(trigger.w); return; }
            if (k > 20 && k % 3) return; const late = siteError(); if (late) { clearInterval(trigger.w); say(late); } }, 1000); }
          if (!e) flash('warn', 'warn', `This login is not in Enpass yet. Press ${open.change ? 'Update in Enpass' : 'Save to Enpass'} to save it.`); return; }
        if (!focusHere()) lastFocus = null; close();   // the "saved" screen is about the password before
      }
      offer(e ? 'err' : 'save', e); if (e) { thenYes(); return; }
      let n = 0; clearInterval(trigger.w); if (!e) trigger.w = setInterval(() => {   // 1.19 #3: a slow site answers later
        if (++n > 90 || !snap || isOpen() || !ui.querySelector('.offer #ono')) { clearInterval(trigger.w); return; }
        if (n > 20 && n % 3) return; const late = siteError(); if (!late) return;   // 1.29 #2
          // 1.27 #7
        clearInterval(trigger.w); const had = focusHere(); offer('err', late); if (had) ui.querySelector('#ox').focus({ preventScroll: true }); thenYes();
      }, 1000);
    }, 2500);
  }
  // 1.10.6 multi-step: leaving a page with the panel open keeps the step; the next page reopens Capture
  const RE = 'reopen:' + site, RE_TTL = 2 * 60 * 1000;
  const typedHere = sc => { rows.forEach(r => { if (r.edited && r.v && (r.h === 'Username' || r.h === 'Email')) { sc[r.h.toLowerCase()] = r.v; if (r.h === 'Username') sc.phoneRow = null; } }); return sc; };   // 1.15 #7
  function keepStep() {
    if (!isOpen() || !pan().querySelector('#dl')) return;
    const sc = typedHere(scan()); if (sc.password || (!sc.username && !sc.email)) return;
    addStep(sc);
    GM_setValue(RE, { t: Date.now(), from: location.href });
  }
  function live() { if (!isOpen() || !pan().querySelector('#dl') || focusHere()) return;
    if (open.pre) { if (!open.here || !scan().password) return; open.pre = null; GM_deleteValue(PEND); snap = null; }   // still on the sign-up page: follow the form; on the next page: keep what was captured
    open.quiet = true; try { open(); } finally { open.quiet = false; } }
  const inUs = e => !!hostEl && e.composedPath().includes(hostEl);
  // 1.15 #9: "Show password" inside the form is not "Sign up" (as a click, and when that button also submits the form)
  const isEye = b => { if (!b) return false; const s = [b.innerText || b.value || '', b.getAttribute('aria-label') || '', b.title || ''].join(' ').replace(/\s+/g, ' ').trim();
    return /^(show|hide|reveal|view|toggle|mostrar|ocultar|ver)\b/i.test(s) && (/pass|contrase/i.test(s) || /^(show|hide|reveal|view|mostrar|ocultar|ver)( (show|hide|reveal|view|mostrar|ocultar|ver))*$/i.test(s)); };
  const heard = new WeakSet();   // 1.19 #6: also the forms in a frame of the same site
  const listen = doc => {
  if (heard.has(doc)) return; heard.add(doc);
  ['input', 'change'].forEach(t => doc.addEventListener(t, e => {
    const el = e.composedPath()[0] || e.target; if (!inUs(e) && el.form !== undefined && hintsAt !== location.href && roots().some(rt => pwIn(rt).some(vis))) readHints(); if (!filling && !inUs(e) && el.form !== undefined) typedIn = el.form;   // 1.18 #3
    if (!isOpen() || e.target === hostEl || focusHere() || !pan().querySelector('#dl')) return;
    clearTimeout(live.t); live.t = setTimeout(live, 600);
  }, true));
  doc.addEventListener('submit', e => { if (isEye(e.submitter)) return; keepStep(); keepWho(e.submitter || e.target); trigger(e); }, true);
  doc.addEventListener('keydown', e => {   // 1.18 #9
    const el = e.composedPath()[0]; if (e.key !== 'Enter' || e.isComposing || e.repeat || inUs(e) || !el || el.tagName !== 'INPUT' || formOf(el) || ['checkbox', 'radio', 'button', 'submit', 'search'].includes(el.type)) return;
    keepStep(); keepWho(el); trigger({ target: el });
  }, true);
  doc.addEventListener('click', e => {
    const path = e.composedPath(), b = path.find(x => x.matches && x.matches(BTN)) || path.find(isFake);   // 1.18 #3: also a button inside a web component
    if (!b || b.type === 'reset' || inUs(e) || isEye(b)) return;   // 1.20 #7
    if ((b.type === 'submit' || /next|siguiente/i.test(btnText(b)) || GO.test(btnText(b))) && !SIDE.test(btnText(b).trim())) { keepStep(); keepWho(b); }
    if ((b.type === 'submit' || GO.test(btnText(b)))) trigger({ target: b });
  }, true);
  };
  const frame = f => { try { if (f.contentDocument) listen(f.contentDocument); } catch (e) { /* cross-site */ } };
  listen(document); document.querySelectorAll('iframe').forEach(frame);
  document.addEventListener('load', e => { if (e.target.tagName === 'IFRAME') frame(e.target); }, true);
  // 1.27 #8: look for 10 seconds more, until you touch the page
  function nextPage(still, show) {
    let n = 0, hands = false; const stop = e => { if (!inUs(e) && (e.isTrusted || e.type !== 'click')) hands = true; };   // 1.28 #6
    ['click', 'input', 'keydown'].forEach(t => document.addEventListener(t, stop, true));
    clearInterval(trigger.w); trigger.w = setInterval(() => { const end = ++n > 10 || hands || isOpen() || !still(), e = end ? '' : siteError(true); if (!end && !e) return;
      clearInterval(trigger.w); ['click', 'input', 'keydown'].forEach(t => document.removeEventListener(t, stop, true)); if (e) { const had = focusHere(); show(e); if (had) ui.querySelector('#ox').focus({ preventScroll: true }); } }, 1000);
  }
  sweep();
  let pend = GM_getValue(PEND, null);
  if (!pend) try {   // 1.19 #7: signed up on another address (Auth0 ...) that sent you straight here
    const rh = new URL(document.referrer).hostname.replace(/^www\./, ''), k = 'pending:' + siteOf(rh), p = k === PEND ? null : GM_getValue(k, null);
    if (p && p.d && p.d.src && Date.now() - p.t < (AUTH.test(rh) ? PEND_TTL : 2e4)) { if (AUTH.test(rh) && !AUTH.test(host)) p.d.src.title = p.d.change ? TITLE : niceTitle(); GM_deleteValue(k); GM_setValue(PEND, p); pend = p; }
  } catch (e) { /* no page before this one */ }
  if (pend && Date.now() - pend.t < PEND_TTL) { snap = pend; setTimeout(() => { const e = siteError(true); offer(e ? 'err' : 'save', e); if (!e) nextPage(() => snap && ui.querySelector('.offer #ono'), x => offer('err', x)); }, 900); }
  else if (pend) GM_deleteValue(PEND);
  const sent = GM_getValue(SENT, null); if (sent) { GM_deleteValue(SENT); if (!snap && Date.now() - sent.t < 6e4) setTimeout(() => { const e = siteError(true); if (e) { if (!isOpen()) offer('late', e, sent.ch); } else nextPage(() => true, x => offer('late', x, sent.ch)); }, 900); }   // 1.26 #2
  const re = GM_getValue(RE, 0);
  if (re) {
    GM_deleteValue(RE);
    const age = Date.now() - (re.t || re), from = re.from || '';
    const next = from ? (document.referrer === from || (!document.referrer && age < 20000)) : age < 20000;   // 1.10.7 #2 only the page right after the step
    if (age < RE_TTL && next && !snap) setTimeout(() => { if (!isOpen() && roots().some(rt => rt.querySelector('input[type=password],input[type=email],input[type=text],input:not([type])'))) { open.keep = true; try { open(); } finally { open.keep = false; } } }, 700);   // #3 no cursor grab
  }
  GM_registerMenuCommand('Make a strong password (fills the page)', () => {
    const G = makePw(), n = fillPage(G.pw);
    if (isOpen()) open(); else offer('msg', n ? `A new ${G.desc} is in ${n} password box${n > 1 ? 'es' : ''} on this page.` : 'No new-password box found on this page.');
  });
})();
