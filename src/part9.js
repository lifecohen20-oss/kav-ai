
  const d = digitsOf(first !== undefined ? first : q[s.p]);
  if (!d) return tapAny(s, 't-' + sp('לא הוקלד כלום'));
  s.buf = '';
  kbKey(s, d);
  const text = kbFinal(s.buf.replace(/\s+/g, ' ').trim().slice(0, 600));
  s.buf = '';
  if (!text) return kbAsk(s, 't-' + sp('לא הוקלד טקסט נסו שוב'));
  return runTurn(s, q, id, T0, text);
}
// the next request of a call: decides between typing, recording and the hold music of a question that is being answered
async function turnStep(s, q, id, T0) {
  if (s.job) return holdStep(s, id);
  if (s.mode === 'ans') {
    const d = digitsOf(q[s.p]);
    if (d) {
      // the caller stopped the answer: the model is told, so the next question continues from it
      const lm = s.h[s.h.length - 1];
      if (lm && lm.role === 'model' && lm.parts && lm.parts[0]) lm.parts[0].text += ' (המשתמש עצר את ההקראה לפני סופה)';
      // 1 = record and 2 = type right away, any other key opens the menu
      if (d === '1' || d === '2') s.mode = 'menu';
    }
    if (s.mode === 'ans') return tapAny(s, 't-' + KB_MORE);
  }
  if (s.mode === 'menu') {
    const d = digitsOf(q[s.p]);
    if (d === '1') { s.miss = 0; return askFor(s, recPre(s)); }
    if (d === '2') { s.miss = 0; s.buf = ''; const help = s.kbSeen ? KB_SHORT : KB_START; s.kbSeen = true; return kbAsk(s, 't-' + help); }
    s.miss = (s.miss || 0) + 1;
    if (s.miss >= 3) return 'id_list_message=t-' + sp('להתראות');
    return tapAny(s, 't-' + sp(d ? 'המקש לא מוכר' : 'לא התקבלה בחירה'));
  }
  if (s.mode === 'type') return kbStep(s, q, id, T0);
  return runTurn(s, q, id, T0);
}

function endCall(id) {
  const old = calls[id];
  if (old && old.r) del(old.r, old.d);
  delete calls[id];
}

// spoken status messages while the answer is being prepared
const WAIT_MSG = sp('חכה שנייה');
const SEARCH_MSG = sp('חכה שנייה מחפש באינטרנט');
// returns a short read= that plays the next status message, or '' when there is nothing new to say
function statusMsg(s) {
  let msg = '';
  if (!s.waitSaid) { s.waitSaid = true; msg = WAIT_MSG; }
  else if (s.searching && !s.searchSaid) { s.searchSaid = true; msg = SEARCH_MSG; }
  if (!msg) return '';
  s.hn++;
  return 'read=t-' + msg + '=H' + s.e + s.hn + ',no,1,1,1' + TAP_EMPTY;
}

// starts the turn in the background and plays the songs of the songs folder until the answer is ready
function runTurn(s, q, id, T0, typed) {
  if (!typed && !q[s.p]) return tapAny(s, 't-' + AGAIN);
  s.jobT0 = Date.now();
  s.hold = null;
  s.waitSaid = false;
  s.searching = false;
  s.searchSaid = false;
  s.searchSig = new Promise(res => { s.onSearch = res; });
  s.holdP = songsFor(s.ph).catch(() => []);
  s.job = doTurn(s, q, id, s.jobT0, typed).catch(e => { console.error(id, 'turn crashed', e && e.message); return tapAny(s, 't-' + ERR); });
  return holdStep(s, id);
}

async function holdStep(s, id) {
  // right after the question was sent: "חכה שנייה"
  if (!s.waitSaid) return statusMsg(s);
  const files = await Promise.race([s.holdP, sleep(2500).then(() => [])]);
  // no songs: wait for the answer, but speak up as soon as a web search starts
  if (!files || !files.length) {
    const r = await Promise.race([s.job, s.searchSig.then(() => null)]);
    if (r !== null) { s.job = null; return r; }
    const st = statusMsg(s);
    if (st) return st;
    const r2 = await s.job; s.job = null; return r2;
  }
  const r = await Promise.race([s.job, sleep(HOLD_LAG_MS).then(() => null)]);
  if (r !== null) { s.job = null; return r; }
  { const st = statusMsg(s); if (st) return st; }
  if (Date.now() - s.jobT0 > BUDGET + 15000) { s.job = null; return tapAny(s, 't-' + ERR); }
  if (!s.hold) s.hold = { i: Math.floor(Math.random() * files.length) };
  const msgs = [];
  for (let k = 0; k < HOLD_CHAIN; k++) msgs.push('f-' + SD + '/' + files[(s.hold.i + k) % files.length]);
  s.hold.i = (s.hold.i + HOLD_CHAIN) % files.length;
  s.hn++;
  return 'read=' + msgs.join('.') + '=H' + s.e + s.hn + ',no,1,1,1' + TAP_EMPTY;
}

// one turn: take the recording (or the typed text), ask Gemini, read the answer aloud, upload it; returns the reply for Yemot
async function doTurn(s, q, id, T0, typed) {
  const ask = pre => tapAny(s, pre);
  // after the answer the caller is invited to type or record the next question
  const more = pre => ansFor(s, pre);
  const deadline = T0 + BUDGET;
  const qn = s.name;
  try {
    let userPart;
    let qAudio = null;
    let tq = typed;
    if (typed) {
      let m;
      if ((m = SHORT_RE.exec(tq))) { s.len = 'short'; tq = tq.slice(m[0].length).trim() || 'אשר לי בקצרה שמעכשיו התשובות יהיו קצרות'; }
      else if ((m = LONG_RE.exec(tq))) { s.len = ''; tq = tq.slice(m[0].length).trim() || 'אשר לי בקצרה שמעכשיו התשובות יהיו מפורטות'; }
      userPart = { text: 'השאלה הוקלדה במקשי הטלפון ולכן ייתכנו בה שגיאות כתיב ובלי סימני פיסוק. אם בתחילתה יש בקשה לקצר או להאריך את התשובות, זו הנחיה לגבי אורך התשובה שלך ולא חלק מהשאלה. הבן את הכוונה וענה: ' + tq };
    } else {
      const audio = await download(qn, deadline, s.d);
      del(qn, s.d);
      qAudio = audio;
      userPart = { inlineData: { mimeType: 'audio/wav', data: audio.toString('base64') } };
    }
    if (s.r) { del(s.r, s.d); s.r = ''; }
    const t1 = Date.now();

    const a = await askModel(s.len === 'short' ? s.sys + SHORT_NOTE : s.sys, [...(s.base || []), ...s.h.slice(-8), { role: 'user', parts: [userPart] }], deadline, s);
    const parts = (((a.candidates || [])[0] || {}).content || {}).parts || [];
    let text = parts.filter(p => !p.thought).map(p => p.text || '').join('').trim();
    if (!text) throw new Error('empty answer ' + JSON.stringify((a.promptFeedback || {})).slice(0, 100));
    const ctl = parseCtl(text);
    text = ctl.text || 'בסדר';
    if (ctl.ctl.voice === 'male' || ctl.ctl.voice === 'female') s.vc = ctl.ctl.voice;
    else if (ctl.ctl.voice === 'default') s.vc = '';
    if (ctl.ctl.len === 'short') s.len = 'short';
    else if (ctl.ctl.len === 'long') s.len = '';
    if (ctl.ctl.pace === 'slow' || ctl.ctl.pace === 'fast') s.pace = ctl.ctl.pace;
    else if (ctl.ctl.pace === 'normal') s.pace = '';
    const qtext = tq || ctl.q;
    const histQ = { role: 'user', parts: [{ text: qtext || '[שאלה קולית]' }] };
    // the history keeps text only (question and answer), read back later by the Yemot voice
    s.save = { qt: qtext || 'לא תומללה', at: text };
    const t2 = Date.now();

    let pcm = null;
    try {
      pcm = await tts(text, deadline, { voice: VOICE_BY[s.vc], pace: s.pace });
    } catch (te) {
      console.error(id, 'gemini voice unavailable, Yemot reads the answer:', String(te.message).slice(0, 80));
    }
    const t3 = Date.now();
    // recorded question + Gemini voice: the history keeps the original recordings (wav), like the old version
    if (pcm && qAudio && s.save) { s.save.qa = qAudio; s.save.aa = pcm; }
    // a requested file is played right after the answer
    const media = await takeMedia(s);
    const tail = media ? '.' + media : '';
    s.h.push(histQ, { role: 'model', parts: [{ text }] });
    if (s.h.length > 12) s.h = s.h.slice(-12);

    // no Gemini audio: Yemot reads the text itself
    if (!pcm) {
      console.log(id, 'turn', s.n, 'ok (yemot voice)', 'gemini', t2 - t1, 'ms total', Date.now() - T0, 'ms');
      return more('t-' + (sp(text) || ERR) + tail);
    }

    const rn = 'r' + s.e + 'n' + s.n;
    await upload(rn, pcm, deadline, s.d, 30000);
    s.r = rn;
    console.log(id, 'turn', s.n, typed ? 'ok (typed)' : 'ok', 'gemini', t2 - t1, 'ms tts', t3 - t2, 'ms total', Date.now() - T0, 'ms');
    return more('f-' + s.d + '/' + rn + tail);
  } catch (e) {
    console.error(id, 'turn', s.n, 'failed after', Date.now() - T0, 'ms:', e.message, e.stderr ? '| ' + String(e.stderr).replace(/\s+/g, ' ') : '');
    s.mediaP = null;
    s.save = null;
    if (!typed) del(qn, s.d);
    return ask('t-' + ERR);
  }
}
