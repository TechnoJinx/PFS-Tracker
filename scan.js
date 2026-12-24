// PFS Tracker — fill a session from a photo of its Chronicle Sheet.
// The photo is shrunk on the device, sent to Gemini through Firebase AI Logic, and the
// answer fills the Log session form. Nothing is saved until the person taps Save.
(() => {
  const $ = s => document.querySelector(s);
  const APP = window.PFS;
  if (!APP || !$('#sessionForm')) return;

  const SCHEMA = {
    type: 'object',
    properties: {
      scenario_code: { type: 'string', description: 'Adventure number as printed, e.g. "4-14", "Quest 9", "Intro 1", "Bounty 5"' },
      scenario_title: { type: 'string' },
      character_name: { type: 'string' },
      character_number: { type: 'string', description: 'Organized Play # and character #, e.g. "79543-2001"' },
      player_name: { type: 'string' },
      date: { type: 'string', description: 'Session date as YYYY-MM-DD' },
      gm_name: { type: 'string' },
      gm_number: { type: 'string' },
      event_name: { type: 'string' },
      event_code: { type: 'string' },
      gm_credit: { type: 'boolean', description: 'true only if the sheet is marked as GM credit' },
      xp_gained: { type: 'number' },
      treasure_bundles: { type: 'number' },
      gold_earned: { type: 'number', description: 'Total gp gained this session (treasure bundles plus income earned), not a running total' },
      gold_spent: { type: 'number', description: 'Total cost of items bought this session' },
      achievement_points: { type: 'number' },
      downtime_days: { type: 'number' },
      reputation: { type: 'array', items: { type: 'object', properties: { faction: { type: 'string' }, points: { type: 'number' } }, required: ['faction', 'points'] } },
      items_unlocked: { type: 'array', items: { type: 'string' }, description: 'Items this chronicle makes available, each as "name (level, price)" if shown' },
      items_bought: { type: 'array', items: { type: 'string' } },
      items_sold: { type: 'array', items: { type: 'string' } },
      boons: { type: 'array', items: { type: 'string' } },
      conditions: { type: 'array', items: { type: 'string' } },
      notes: { type: 'string', description: 'Anything else worth keeping, e.g. GM notes written on the sheet' },
      unreadable: { type: 'array', items: { type: 'string' }, description: 'Names of fields that were present but hard to read' }
    },
    required: ['reputation', 'items_unlocked', 'boons', 'unreadable']
  };
  const PROMPT = `This photo (possibly taken at an angle, on a table) shows a Pathfinder Society (Second Edition) Chronicle Sheet — the reward record a GM gives each player after an adventure.
Read it and return JSON matching the schema.
- Copy values exactly as written, typed or handwritten. Leave a field out (or use an empty list) if it is blank, crossed out or not on the sheet. Never guess.
- Numbers only, no "gp" or "XP". Gold can have decimals (e.g. 22.4).
- gold_earned is what this session added (gp gained, including income earned), not a starting or final total. gold_spent is the total cost of purchases listed on this sheet.
- reputation: each faction and the reputation gained this session.
- items_unlocked: the items listed as available to purchase on this chronicle. Only include items that are not crossed out.
- If a field is filled in but hard to read, give your best reading and add the field name to "unreadable".
- The date may be written in US order (MM/DD/YY); convert it to YYYY-MM-DD.`;

  // ---------- UI ----------
  const row = $('#scanBtnS'), msg = $('#scanMsg');
  const camBtn = $('#scanCamBtn'), pickBtn = $('#scanPickBtn'), cam = $('#scanCam'), file = $('#scanFile');
  const configured = () => !!window.PFS_TEST_SCANNER || (window.PFS_FIREBASE_CONFIG && window.PFS_FIREBASE_CONFIG.apiKey && !/PASTE/.test(window.PFS_FIREBASE_CONFIG.apiKey));
  const say = (html, kind = '') => { msg.innerHTML = html ? `<div class="scanmsg ${kind}">${html}</div>` : ''; };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Reset every time the Log session window opens.
  new MutationObserver(() => {
    if (!$('#sessionDlg').open) return;
    row.hidden = !configured(); say('');
    document.querySelectorAll('#sessionForm .scanned').forEach(el => el.classList.remove('scanned'));
  }).observe($('#sessionDlg'), { attributes: true, attributeFilter: ['open'] });
  $('#sessionForm').addEventListener('input', e => { if (e.isTrusted && e.target.classList) e.target.classList.remove('scanned'); }); // only when the person edits

  camBtn.onclick = () => { cam.value = ''; cam.click(); };
  pickBtn.onclick = () => { file.value = ''; file.click(); };
  async function handle(input, btn) {
    const f = input.files && input.files[0]; if (!f) return;
    camBtn.disabled = pickBtn.disabled = true; const label = btn.textContent; btn.textContent = 'Reading sheet…';
    say('Reading the chronicle sheet — this takes a few seconds…');
    try {
      const b64 = await shrink(f);
      const data = await read(b64);
      fill(data);
    } catch (e) { console.warn('[scan]', e); say(friendly(e), 'bad'); }
    finally { camBtn.disabled = pickBtn.disabled = false; btn.textContent = label; input.value = ''; }
  }
  cam.onchange = () => handle(cam, camBtn);
  file.onchange = () => handle(file, pickBtn);

  // Phone photos are huge; 2000px on the long side keeps text sharp and the upload small.
  async function shrink(f) {
    const url = URL.createObjectURL(f);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('image')); i.src = url; });
      const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.85).split(',')[1];
    } catch (e) { throw Object.assign(new Error("That file isn't a photo this browser can open. Try a JPG or PNG."), { code: 'bad-image' }); }
    finally { URL.revokeObjectURL(url); }
  }

  async function read(b64) {
    if (window.PFS_TEST_SCANNER) return window.PFS_TEST_SCANNER(b64, PROMPT, SCHEMA);
    if (!window.PFS_LOAD_FIREBASE) throw new Error('Sync code missing (sync.js).');
    const fb = await window.PFS_LOAD_FIREBASE();
    if (!fb) throw Object.assign(new Error(''), { code: 'not-configured' });
    const { F, app, cfg } = fb;
    const ai = F.getAI(app, { backend: new F.GoogleAIBackend() });
    const model = F.getGenerativeModel(ai, {
      model: cfg.geminiModel || 'gemini-3.6-flash',
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: SCHEMA, temperature: 0 }
    });
    const res = await model.generateContent([PROMPT, { inlineData: { mimeType: 'image/jpeg', data: b64 } }]);
    try { return JSON.parse(res.response.text()); }
    catch (e) { throw Object.assign(new Error(''), { code: 'parse-failed' }); }
  }

  function friendly(e) {
    const code = String((e && e.code) || '').replace(/^AI\//, '');
    const data = (e && e.customErrorData) || {};
    const status = data.status;
    // Google's own explanation, without the long URL the SDK puts in front of it
    const why = String((e && e.message) || '').replace(/^.*?Error fetching from \S+:\s*/, '').replace(/^\[\d+[^\]]*\]\s*/, '').replace(/\s*\[\{.*$/, '').slice(0, 220);
    const detail = why ? `<br><small>Google says: ${esc(why)}</small>` : '';
    if (code === 'bad-image') return esc(e.message);
    if (code === 'not-configured') return 'Scanning needs your Firebase settings in firebase-config.js.';
    if (code === 'api-not-enabled')
      return 'Gemini isn’t turned on for this project yet. Firebase console → <b>AI Services → AI Logic → Get started</b>, choose <b>Gemini Developer API</b>. If you just did that, wait a few minutes and try again.';
    if (status === 401 || status === 403 || /app.?check|attestation/i.test(why)) {
      if (/app.?check|attestation|recaptcha/i.test(why)) return 'App Check blocked the request. In the Firebase console go to <b>App Check → APIs → Firebase AI Logic</b> and choose <b>Unenforce</b> (or add a reCAPTCHA key — ask Claude).' + detail;
      return 'Google refused the request (permission).' + detail;
    }
    if (status === 404) return 'That Gemini model isn’t available. Change <b>geminiModel</b> in firebase-config.js to a current Flash model.' + detail;
    if (status === 429 || /quota|RESOURCE_EXHAUSTED/i.test(why)) return 'The free Gemini limit is used up for now — try again later.' + detail;
    if (status === 400) return 'Gemini rejected the request.' + detail;
    if (status) return `Gemini error ${status}.` + detail;
    if (code === 'parse-failed') return "Couldn't read that sheet. Try a sharper photo: whole sheet in frame, flat, good light.";
    if (!navigator.onLine || /Failed to fetch|NetworkError|Load failed|network/i.test(why)) return 'Couldn’t reach Gemini. Check your internet connection and try again.';
    return 'Scanning failed: ' + esc(why || code || 'unknown error');
  }

  // ---------- fill the Log session form ----------
  const set = (sel, v, ev = 'input') => {
    if (v === null || v === undefined || v === '') return false;
    const el = $(sel); el.value = v; el.classList.add('scanned'); el.dispatchEvent(new Event(ev, { bubbles: true })); return true;
  };
  const num = v => (typeof v === 'number' && isFinite(v)) ? v : (typeof v === 'string' && v.trim() && !isNaN(+v.replace(/[^\d.-]/g, ''))) ? +v.replace(/[^\d.-]/g, '') : null;
  const isoDate = v => { if (!v) return null; const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? v : null; };
  const list = a => (Array.isArray(a) ? a : []).map(x => String(x).trim()).filter(Boolean);

  function codeOf(d) {
    let c = String(d.scenario_code || '').trim();
    if (/^bounty/i.test(c)) c = c.replace(/^bounty\s*#?\s*/i, 'B');
    return c;
  }
  function matchChar(d) {
    const chars = (window.__pfs && window.__pfs.db.characters) || [];
    const numTxt = String(d.character_number || ''), name = String(d.character_name || '').toLowerCase().trim();
    const byNum = chars.find(c => c.num && new RegExp(`(^|\\D)${String(c.num).replace(/\D/g, '')}$`).test(numTxt.replace(/\s/g, '')));
    if (byNum) return byNum;
    if (!name) return null;
    return chars.find(c => c.name.toLowerCase() === name) || chars.find(c => { const n = c.name.toLowerCase(); return n.includes(name) || name.includes(n); }) || null;
  }

  function fill(d) {
    if (!d || typeof d !== 'object') throw Object.assign(new Error(''), { code: 'parse-failed' });
    const filled = [], warn = [];
    const code = codeOf(d);
    if (set('#sCode', code)) filled.push('scenario');
    if (d.scenario_title && !$('#sName').value) set('#sName', d.scenario_title);
    if (/^B\d+$/i.test(code)) $('#sType').value = 'Bounty';
    if (d.gm_credit === true) $('.seg label:has(input[value=gm])').click();
    if (set('#sDate', isoDate(d.date))) filled.push('date');
    const ch = matchChar(d);
    if (ch) { set('#sChar', ch.id, 'change'); filled.push('character'); }
    else if (d.character_name) warn.push(`Character on the sheet: <b>${esc(d.character_name)}</b> — not in your Characters list, so pick who gets the credit.`);
    const ev = [d.event_name, d.event_code && `#${d.event_code}`].filter(Boolean).join(' ');
    if (ev && !$('#sEvent').value) set('#sEvent', ev);

    $('#sChron').open = true;
    if (set('#sXp', num(d.xp_gained))) filled.push('XP');
    if (set('#sGold', num(d.gold_earned))) filled.push('gold');
    if (set('#sSpent', num(d.gold_spent))) filled.push('gold spent');
    if (set('#sAcp', num(d.achievement_points))) filled.push('AcP');
    const rep = (Array.isArray(d.reputation) ? d.reputation : []).filter(r => r && r.faction && num(r.points) !== null);
    if (rep.length) {
      $('#sRep').innerHTML = '';
      rep.forEach(r => {
        $('#sRepAdd').click();
        const row = $('#sRep').lastElementChild, [f, n] = row.querySelectorAll('input');
        f.value = r.faction; n.value = num(r.points); f.classList.add('scanned'); n.classList.add('scanned');
      });
      filled.push('reputation');
    }
    const lines = [];
    if (list(d.boons).length) lines.push('Boons: ' + list(d.boons).join('; '));
    if (list(d.items_unlocked).length) lines.push('Unlocked: ' + list(d.items_unlocked).join('; '));
    if (list(d.items_bought).length) lines.push('Bought: ' + list(d.items_bought).join('; '));
    if (list(d.items_sold).length) lines.push('Sold: ' + list(d.items_sold).join('; '));
    if (list(d.conditions).length) lines.push('Conditions: ' + list(d.conditions).join('; '));
    if (lines.length) { const cur = $('#sItems').value.trim(); set('#sItems', (cur ? cur + '\n' : '') + lines.join('\n')); filled.push('items & boons'); }
    const notes = [d.gm_name && `GM: ${d.gm_name}${d.gm_number ? ' (' + d.gm_number + ')' : ''}`, num(d.treasure_bundles) !== null && `Treasure bundles: ${num(d.treasure_bundles)}`, d.notes].filter(Boolean).join(' · ');
    if (notes) { const cur = $('#sNotes').value.trim(); set('#sNotes', (cur ? cur + '\n' : '') + notes); }
    $('#sChron').dispatchEvent(new Event('input', { bubbles: true }));

    const LABEL = { scenario_code: 'scenario number', xp_gained: 'XP', gold_earned: 'gold earned', gold_spent: 'gold spent', achievement_points: 'AcP', character_number: 'character number', items_unlocked: 'items' };
    const hard = list(d.unreadable).map(k => LABEL[k] || k.replace(/_/g, ' '));
    if (hard.length) warn.push(`Hard to read: <b>${esc(hard.join(', '))}</b> — double-check those.`);
    if (!filled.length) { say("Couldn't find chronicle details in that photo. Make sure the whole sheet is in frame and in focus.", 'bad'); return; }
    say(`Filled from the photo: ${esc(filled.join(', '))}. <b>Check the highlighted fields before saving.</b>${warn.length ? '<br>' + warn.join('<br>') : ''}`, warn.length ? 'warn' : 'ok');
  }
})();
