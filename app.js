'use strict';
// OMOTENASI予約（予約台帳）の画面。データはこの端末の中だけで扱い、外へは送らない。
// お客様の文字は必ず textContent で表示する（画面に仕込まれた文字が命令として動かないように）。
// 画面の並びと操作は、飲食店でよく使われる予約台帳の管理画面（本人が見せてくれた画面写真）に合わせている。
(function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'value' && tag === 'textarea') el.textContent = v; // 複数行の欄は、属性では中身が出ない（出ないまま保存すると消えてしまう）
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'style') el.style.cssText = v; // 属性ではなくCSSOMで入れる（厳しいCSPのままで使える）
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
    return el;
  }
  const SVGNS = 'http://www.w3.org/2000/svg';
  function sv(tag, attrs, ...kids) {
    const el = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    for (const k of kids.flat()) if (k != null) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return el;
  }
  const pad = (n) => String(n).padStart(2, '0');
  const fmtDate = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parseDate = (s) => new Date(s + 'T00:00:00');
  const addDays = (s, n) => { const d = parseDate(s); d.setDate(d.getDate() + n); return fmtDate(d); };
  const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
  const toTime = (m) => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  const jpDate = (s) => { const d = parseDate(s); return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日(' + WD[d.getDay()] + ')'; };
  const mdw = (s) => { const d = parseDate(s); return (d.getMonth() + 1) + '月' + d.getDate() + '日(' + WD[d.getDay()] + ')'; };
  const stamp = (iso) => { const d = new Date(iso); return mdw(fmtDate(d)) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const ymLabel = (ym) => +ym.slice(0, 4) + '年' + +ym.slice(5, 7) + '月';
  const STATUS = { booked: '予約', seated: '来店中', left: '退店', cancel: '予約取消', noshow: 'No Show' };
  const EV = { new: '新規', change: '変更', cancel: '取消' };
  const ACTIVE = new Set(['booked', 'seated', 'left']);
  const COLORS = ['#1d6fd8', '#22a06b', '#f59e0b', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#9ca3af', '#a16207'];
  const coarse = matchMedia('(pointer: coarse)').matches;
  const wide = () => matchMedia('(min-width: 1001px)').matches;
  const yen = (n) => '¥' + Number(n || 0).toLocaleString('ja-JP');

  const S = { today: '', date: '', view: 'ledger', lmode: 'time', boot: null, day: [], homeYm: '', homeMode: 'count', rcTab: 'all', rcLimit: 10, cTab: 'list', cSort: 'kana', aTab: 'top', ap: {}, pTab: 'list' };

  // ---------- 台帳とのやりとり（すべてこの端末の中で完結する） ----------
  const C = window.YoyakuCore, V = window.YoyakuVault, A = window.YoyakuAccount;
  const vault = new V.Vault(V.idbStorage());
  // 受け口（インターネット上の置き場所）が決まっていれば、メールアドレスとパスワードで使う形になる。
  // 決まっていなければ、前と同じ「合言葉・この端末の中だけ」の形で動く。
  const acct = window.YOYAKU_API && A ? new A.Account(V.idbStorage('yoyaku-daicho-account'), window.YOYAKU_API) : null;
  let L = null; // 開いている間だけの台帳（ロックすると消える）
  let base = null; // 前に保存した時の台帳の形（変わったところだけを受け口に送るため）
  let saving = Promise.resolve();
  function openLedger(db) { L = new C.Ledger(db); if (acct) base = A.indexDb(L.db); }
  function persist() {
    if (!acct) { saving = saving.catch(() => {}).then(() => vault.save(L.db)); return saving; }
    const op = A.diffDb(base, L.db); // 変わったところは、その場で取り出す（あとで受け取った変更と混ざらないように）
    const db = L.db;
    saving = saving.catch(() => {}).then(async () => { if (op) await acct.record(op); await acct.saveLocal(db); });
    if (op) scheduleSync(800);
    return saving;
  }

  // ---------- 受け口と台帳をそろえる（アカウントの形の時だけ） ----------
  const SY = { timer: null, every: null, running: null, at: 0, err: '', again: false };
  function scheduleSync(ms) { if (!acct) return; clearTimeout(SY.timer); SY.timer = setTimeout(() => { syncNow().catch(() => {}); }, ms || 0); }
  async function syncNow() {
    if (!acct || !L || !acct.unlocked) return;
    if (SY.running) { SY.again = true; return SY.running; }
    SY.running = (async () => {
      showSync('busy');
      try {
        await saving.catch(() => {});
        if (!L) return;
        const r = await acct.sync(L.db);
        if (!L) return;
        openLedger(r.db); // 受け取った変更を入れた台帳で開き直す（この間の手元の変更は、同じ台帳に入っている）
        SY.at = Date.now(); SY.err = '';
        showSync();
        if (r.changed) await refreshAfterRemote();
      } catch (e) {
        SY.err = e.code === 'offline' ? 'offline' : e.status === 401 ? 'login' : e.message;
        showSync();
        if (e.status === 401 && L) { await lockNow('入り直し'); gateMsg('ほかの端末でパスワードが変わったか、この端末が外されました。もう一度パスワードを入れてください。'); }
      } finally {
        SY.running = null;
        if (SY.again) { SY.again = false; scheduleSync(500); }
      }
    })();
    return SY.running;
  }
  function showSync(state) {
    const el = $('#sync-state'); if (!el) return;
    el.hidden = !acct || !L;
    if (!acct || !L) return;
    const n = acct.pending.length;
    let t, cls;
    if (state === 'busy') { t = '↻ そろえています'; cls = 'busy'; }
    else if (SY.err === 'offline') { t = '⚠ つながっていません' + (n ? '（未送信 ' + n + '件）' : ''); cls = 'warn'; }
    else if (SY.err === 'login') { t = '⚠ 入り直しが必要です'; cls = 'warn'; }
    else if (SY.err) { t = '⚠ そろえられませんでした'; cls = 'warn'; }
    else if (n) { t = '未送信 ' + n + '件'; cls = 'warn'; }
    else if (SY.at) { const d = new Date(SY.at); t = '✓ そろっています ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); cls = 'ok'; }
    else { t = ''; cls = ''; }
    el.textContent = t; el.className = 'sync-state ' + cls; el.title = SY.err && SY.err !== 'offline' && SY.err !== 'login' ? SY.err : '';
  }
  // ほかの端末の変更を受け取った時：入力中なら邪魔をせず、お知らせだけ出す
  async function refreshAfterRemote() {
    S.boot = await api('GET', '/bootstrap');
    $('#store-name').textContent = S.boot.settings.storeName || 'OMOTENASI予約';
    const ae = document.activeElement;
    const busy = P || $$('dialog[open]').length || ['settings', 'security', 'search', 'print', 'csv', 'widget'].includes(S.view) || (S.view === 'customers' && S.cTab !== 'list') || (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName));
    if (busy) { toast('ほかの端末の変更を受け取りました', false, { label: '画面を更新', fn: () => show(S.view) }); return; }
    show(S.view);
  }
  function startSyncLoop() {
    clearInterval(SY.every);
    SY.every = setInterval(() => { if (document.visibilityState === 'visible') syncNow().catch(() => {}); }, 30000);
  }
  if (acct) {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && L) scheduleSync(300); });
    window.addEventListener('online', () => { if (L) scheduleSync(300); });
  }
  async function api(method, url, body) {
    if (!L) { showGate(); throw new Error('ロックされています'); }
    touch();
    const u = new URL(url, 'http://local'); const q = Object.fromEntries(u.searchParams); const p = u.pathname;
    const b = body || {};
    let out, m;
    if (p === '/bootstrap' && method === 'GET') out = L.bootstrap();
    else if (p === '/settings' && method === 'PUT') out = L.updateSettings(b);
    else if (p === '/reservations' && method === 'GET') out = L.listReservations(q.from, q.to);
    else if (p === '/reservations' && method === 'POST') out = L.saveReservation(b);
    else if ((m = /^\/reservations\/(r_[a-f0-9]{16})(\/status)?$/.exec(p))) {
      if (method === 'PUT' && !m[2]) out = L.saveReservation(b, m[1]);
      else if (method === 'PUT') out = L.setStatus(m[1], b.status, b.staff);
      else if (method === 'DELETE') out = L.deleteReservation(m[1]);
    } else if (p === '/availability' && method === 'GET') out = L.availability(q.date, q.time, q.stayMin, q.guests, q.exclude, q.resetMin);
    else if (p === '/home' && method === 'GET') out = L.homeMonth(q.ym);
    else if (p === '/month' && method === 'GET') out = L.month(q.ym);
    else if (p === '/dayinfo' && method === 'PUT') out = L.setDayInfo(b.date, b.text);
    else if (p === '/received' && method === 'GET') out = L.received(q.tab, q.limit);
    else if (p === '/search' && method === 'GET') out = L.search(q.q);
    else if (p === '/analytics' && method === 'GET') out = L.analytics(q.kind, q);
    else if (p === '/customers' && method === 'GET') out = L.listCustomers({ q: q.q, stale: q.stale === '1', hidden: q.hidden === '1', limit: q.limit, sort: q.sort, tag: q.tag, minVisits: q.minVisits });
    else if (p === '/customers' && method === 'POST') out = L.saveCustomer(b);
    else if (p === '/customers/duplicates' && method === 'GET') out = L.duplicateGroups();
    else if (p === '/customers/merge' && method === 'POST') out = L.mergeCustomers(b.keep, b.ids);
    else if (p === '/customers/notsame' && method === 'POST') out = L.markNotSame(b.a, b.b);
    else if ((m = /^\/customers\/(c_[a-f0-9]{16})$/.exec(p))) {
      if (method === 'GET') out = L.getCustomer(m[1]);
      else if (method === 'PUT') out = L.saveCustomer(b, m[1]);
      else if (method === 'DELETE') out = L.deleteCustomer(m[1]);
    } else if (p === '/log' && method === 'GET') out = { log: L.log(300) };
    if (out === undefined) throw new Error('見つかりません');
    if (method !== 'GET' && !out.conflicts) {
      try { await persist(); } catch (e) { throw new Error('保存できませんでした。端末の空き容量を確かめてください（' + e.message + '）'); }
    }
    return JSON.parse(JSON.stringify(out)); // 画面側で書き換えても台帳に響かないよう写しを渡す
  }
  const qs = (o) => Object.entries(o).filter(([, v]) => v !== '' && v != null).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');

  // 操作がない時・アプリを閉じて時間がたった時に、自動でロックする
  let lastTouch = Date.now();
  function touch() { lastTouch = Date.now(); }
  ['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, touch, { passive: true }));
  function idleLimit() { return (L ? L.db.settings.autoLockMin : 10) * 60000; }
  function checkIdle() { if (L && Date.now() - lastTouch > idleLimit()) lockNow('自動ロック'); }
  setInterval(checkIdle, 15000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkIdle(); });
  async function lockNow(why) {
    if (L) { try { L._log(why || 'ロック'); await persist(); } catch (e) { /* 保存できなくてもロックはする */ } }
    // 送っていない変更があれば、ロックの前に送っておく（3秒まで。送れなければ次に開いた時に送る）
    if (acct && L && why !== '入り直し') await Promise.race([syncNow().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    L = null; base = null; vault.lock();
    if (acct) { acct.lock(); clearInterval(SY.every); clearTimeout(SY.timer); showSync(); }
    gateMode = 'unlock'; showGate();
  }

  function download(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  // iPadでは共有メニュー（「ファイル」に保存・AirDrop）を出す。出せない端末ではダウンロード
  async function shareOrDownload(name, blob) {
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return 'shared'; } catch (e) { if (e.name === 'AbortError') return 'aborted'; }
    }
    download(name, blob);
    return 'downloaded';
  }
  let toastTimer;
  function toast(msg, bad, action) {
    const t = $('#toast'), b = $('#toast-act');
    $('#toast-text').textContent = msg; t.className = 'toast show' + (bad ? ' bad' : '');
    b.hidden = !action; b.onclick = null;
    if (action) { b.textContent = action.label; b.onclick = () => { t.className = 'toast'; action.fn(); }; }
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = 'toast'; }, action ? 7000 : bad ? 4000 : 2000);
  }
  const fail = (e) => toast(e.message || String(e), true);

  // 確認の小窓（OKなら true、入力欄つきなら入力した文字）
  function ask(title, body, opt) {
    opt = opt || {};
    const d = $('#dlg-ask');
    $('#ask-title').textContent = title;
    const box = $('#ask-body'); box.replaceChildren();
    let ta = null;
    if (opt.input != null) { ta = h('textarea', { value: opt.input, 'aria-label': title }); box.append(ta); }
    else box.textContent = body;
    $('#ask-yes').textContent = opt.ok || 'OK';
    $('#ask-no').textContent = opt.cancel || 'キャンセル';
    return new Promise((resolve) => {
      const done = (v) => { d.close(); $('#ask-yes').onclick = null; $('#ask-no').onclick = null; $('#ask-x').onclick = null; resolve(v); };
      $('#ask-yes').onclick = () => done(ta ? ta.value : true);
      $('#ask-no').onclick = () => done(ta ? null : false);
      $('#ask-x').onclick = () => done(ta ? null : false);
      d.oncancel = (e) => { e.preventDefault(); done(ta ? null : false); };
      d.showModal();
      if (ta) ta.focus();
    });
  }

  // ---------- 合言葉 ----------
  let gateMode = 'unlock';
  async function start() {
    if (!window.isSecureContext || !window.crypto || !crypto.subtle || !window.indexedDB) {
      document.body.textContent = 'この開き方では暗号化が使えないため、台帳を開けません。https:// で始まるアドレスか、ホーム画面のアイコンから開いてください。';
      return;
    }
    S.today = C.localDate();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* なくても台帳は使える */ });
    if (navigator.storage && navigator.storage.persist) { try { S.persisted = await navigator.storage.persist(); } catch (e) { S.persisted = false; } }
    if (acct) {
      await acct.load();
      $('#gate-form').hidden = true; $('#gate-acct').hidden = false;
      $('#gate-note').textContent = 'お客様の情報は、この端末の中で暗号化してから、インターネット上の置き場所に預けます。置き場所の会社にも、作った人にも中身は読めません。同じメールアドレスとパスワードで、iPadとiPhoneから同じ台帳が見られます。';
      $('#gate-dir').textContent = 'パスワードを忘れた時は、登録したメールアドレスに確認コードを送って再設定できます。';
      gateMode = acct.st ? 'unlock' : 'login';
      showGate();
      return;
    }
    gateMode = (await vault.exists()) ? 'unlock' : 'setup';
    showGate();
  }
  function showGate() {
    $('#app').hidden = true; $('#gate').hidden = false;
    $$('dialog[open]').forEach((d) => d.close());
    $('#movebar').hidden = true;
    closePanel(true);
    if (acct) { gateScreen(gateMode === 'unlock' && acct.st ? 'unlock' : gateMode === 'unlock' ? 'login' : gateMode); return; }
    const setup = gateMode === 'setup';
    $('#gate-pass2-wrap').hidden = !setup;
    $('#gate-pass2').required = setup;
    $('#gate-btn').textContent = setup ? '台帳を作る' : '開く';
    $('#gate-hint').textContent = setup ? 'はじめに合言葉を決めます（8文字以上）。忘れるとデータを開けません。紙に書いて金庫など安全な場所に保管してください。' : '';
    $('#gate-pass').value = ''; $('#gate-pass2').value = ''; $('#gate-err').textContent = '';
    $('#gate-pass').focus();
  }
  $('#gate-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#gate-err').textContent = '';
    $('#gate-btn').disabled = true;
    $('#gate-btn').textContent = '確かめています…';
    try {
      const pass = $('#gate-pass').value;
      if (gateMode === 'setup') {
        if (pass !== $('#gate-pass2').value) throw new Error('確認用の合言葉が一致しません');
        const db = C.emptyDb();
        L = new C.Ledger(db);
        L._log('台帳を作成');
        await vault.setup(pass, db);
      } else {
        const db = await vault.unlock(pass);
        if (!db) throw new Error('合言葉が違います');
        L = new C.Ledger(db);
        L._log('開く');
        await persist();
      }
      gateMode = 'unlock';
      touch();
      await enter();
    } catch (err) { if (!vault.unlocked) L = null; $('#gate-err').textContent = err.message; }
    finally { $('#gate-btn').disabled = false; $('#gate-btn').textContent = gateMode === 'setup' ? '台帳を作る' : '開く'; $('#gate-pass').value = ''; $('#gate-pass2').value = ''; }
  });

  // ---------- メールアドレスとパスワードの入口（アカウントの形） ----------
  const G = { email: '', msg: '' };
  function gateMsg(t) { G.msg = t; const el = $('#gate-acct .gate-msg'); if (el) { el.textContent = t; el.hidden = !t; } }
  function gateScreen(name, extra) {
    const box = $('#gate-acct'); box.replaceChildren();
    const err = h('p', { class: 'err', role: 'alert' });
    const msg = h('p', { class: 'gate-msg', text: G.msg, hidden: !G.msg });
    const input = (label, attrs) => { const el = h('input', attrs); return [h('label', null, label, el), el]; };
    const link = (text, fn) => h('button', { type: 'button', class: 'linkbtn', text, onclick: () => { G.msg = ''; fn(); } });
    // ボタンを押したら、終わるまで二度押しできないようにする
    const form = (fields, btnText, fn, links) => {
      const btn = h('button', { type: 'submit', class: 'primary', text: btnText });
      const f = h('form', { autocomplete: 'on' }, msg, ...fields, err, btn, links ? h('div', { class: 'gate-links' }, ...links) : null);
      f.addEventListener('submit', async (e) => {
        e.preventDefault(); err.textContent = ''; btn.disabled = true; btn.textContent = '確かめています…';
        try { await fn(); } catch (x) { err.textContent = x.code === 'offline' ? 'インターネットにつながっていません。つながってから、もう一度お試しください。' : x.message; }
        finally { btn.disabled = false; btn.textContent = btnText; }
      });
      box.append(f);
      nextOnEnterGate(f);
      const first = $('input', f); if (first && !coarse) first.focus();
      return f;
    };
    const emailIn = () => input('メールアドレス（ID）', { type: 'email', autocomplete: 'username', inputmode: 'email', autocapitalize: 'off', required: true, value: G.email });
    const passIn = (label, ac) => input(label || 'パスワード', { type: 'password', autocomplete: ac || 'current-password', required: true });
    const codeIn = () => input('メールに届いた確認コード（6けた）', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, pattern: '[0-9 ]*', required: true });
    const newPass = () => { const [l1, p1] = passIn('新しいパスワード（' + A.MIN_PASS + '文字以上）', 'new-password'); const [l2, p2] = passIn('もう一度（確認）', 'new-password'); return { els: [l1, l2], get: () => { if (p1.value !== p2.value) throw new Error('確認用のパスワードが一致しません'); return p1.value; } }; };

    if (name === 'login') {
      const [le, e] = emailIn(), [lp, p] = passIn();
      form([le, lp], 'ログイン', async () => {
        G.email = e.value;
        const pass = p.value;
        await acct.login(e.value, pass); p.value = '';
        if (await offerBio(pass, () => openAccountLedger())) return;
        await openAccountLedger();
      }, [link('パスワードを忘れた', () => { G.email = e.value; gateScreen('reset1'); }), link('はじめて使う（登録する）', () => { G.email = e.value; gateScreen('signup1'); })]);
    } else if (name === 'unlock') {
      const [lp, p] = passIn();
      // 端末（iPhoneの「パスワード」など）にパスワードを保存・自動入力してもらうための、見えないID欄
      const who = h('input', { type: 'email', name: 'username', autocomplete: 'username', value: acct.email, readonly: true, tabindex: '-1', 'aria-hidden': 'true', class: 'vh' });
      form([h('p', { class: 'gate-who', text: acct.email }), lp, who], '開く', async () => {
        const pass = p.value;
        const r = await acct.unlock(pass); p.value = ''; G.msg = '';
        const next = async () => {
          if (!(await openAccountLedger())) return;
          if (r.offline) toast('インターネットにつながっていないため、この端末の中の台帳で開きました。つながると自動でそろえます');
        };
        if (await offerBio(pass, next)) return;
        await next();
      }, [link('パスワードを忘れた', () => { G.email = acct.email; gateScreen('reset1'); }), link('この端末からログアウト', gateLogout)]);
      gateBio(box);
    } else if (name === 'signup1') {
      const [le, e] = emailIn();
      form([h('p', { class: 'hint', text: 'IDにするメールアドレスを入れてください。確認コードを送ります。パスワードを忘れた時の再設定のメールも、ここに届きます。' }), le], '確認コードを送る', async () => {
        await acct.signupStart(e.value); G.email = A.normEmail(e.value);
        G.msg = G.email + ' に確認コードを送りました（届くまで1分ほどかかることがあります）。'; gateScreen('signup2', { oldVault: await vault.exists() });
      }, [link('戻る', () => gateScreen('login'))]);
    } else if (name === 'signup2') {
      const [lc, c] = codeIn(), np = newPass();
      const fields = [lc, ...np.els];
      let oldIn = null;
      if (extra && extra.oldVault) {
        const [lo, o] = input('前の合言葉（この端末の台帳を移す時だけ。空なら新しい台帳で始めます）', { type: 'password', autocomplete: 'off' });
        oldIn = o; fields.push(lo);
      }
      form([h('p', { class: 'gate-who', text: G.email }), ...fields], '登録する', async () => {
        const pw = np.get();
        let db = null;
        if (oldIn && oldIn.value) { db = await vault.unlock(oldIn.value); vault.lock(); if (!db) throw new Error('前の合言葉が違います'); }
        const { recoveryCodes } = await acct.signupFinish(G.email, c.value.replace(/\D/g, ''), pw);
        // はじめの台帳を受け口に預ける（前の台帳を移す時は、その中身）
        openLedger(db || C.emptyDb());
        L._log(db ? '前の台帳をアカウントへ移す' : '台帳を作成');
        base = A.indexDb(L.db);
        await acct.saveLocal(L.db);
        try { await acct.uploadSnapshot(L.db); } catch (x) { /* 届かなければ、次にそろえる時に預ける */ }
        L = null; base = null;
        gateScreen('recovery', { codes: recoveryCodes });
      }, [link('確認コードを送り直す', async () => { try { await acct.signupStart(G.email); gateMsg('確認コードを送り直しました。'); } catch (x) { gateMsg(x.message); } }), link('戻る', () => gateScreen('signup1'))]);
    } else if (name === 'recovery') {
      const chk = h('input', { type: 'checkbox' });
      const btn = h('button', { type: 'button', class: 'primary', text: '台帳を開く', disabled: true, onclick: async () => { btn.disabled = true; try { await openAccountLedger(); } catch (x) { fail(x); btn.disabled = false; } } });
      chk.addEventListener('change', () => { btn.disabled = !chk.checked; });
      const [c1, c2] = extra.codes;
      box.append(h('div', { class: 'gate-rc' },
        h('h2', { text: '復旧コード（2つ）' }),
        h('p', { class: 'hint', text: 'パスワードを忘れて、ログインしたことのある端末も手元にない時は、メールの確認コードと、どちらか1つの復旧コードで台帳を開けます。両方なくすと、だれにも開けません（作った人にも）。' }),
        h('div', { class: 'rc-label', text: '1つ目：お店で保管（金庫など）' }), h('p', { class: 'rc-code', text: c1 }),
        h('div', { class: 'rc-label', text: '2つ目：信頼できる人に預ける（ご家族など）' }), h('p', { class: 'rc-code', text: c2 }),
        h('button', { type: 'button', text: '🖨 緊急キットを印刷する（2枚）', onclick: () => printKit(acct.email, { 1: c1, 2: c2 }) }),
        h('p', { class: 'warn-box', text: '印刷するか紙に書き写して、パスワードとは別の場所に保管してください。写真やメモアプリには残さないでください。この画面は二度と出ません。' }),
        h('label', { class: 'chk' }, chk, '2つとも紙に残しました'), btn));
    } else if (name === 'reset1') {
      const [le, e] = emailIn();
      form([h('p', { class: 'hint', text: '登録したメールアドレスに、確認コードを送ります。' }), le], '確認コードを送る', async () => {
        await acct.resetStart(e.value); G.email = A.normEmail(e.value);
        G.msg = '登録があれば、' + G.email + ' に確認コードを送りました（届くまで1分ほどかかることがあります）。'; gateScreen('reset2');
      }, [link('戻る', () => gateScreen(acct.st ? 'unlock' : 'login'))]);
    } else if (name === 'reset2') {
      const [lc, c] = codeIn();
      form([h('p', { class: 'gate-who', text: G.email }), lc], '次へ', async () => {
        const r = await acct.resetVerify(G.email, c.value.replace(/\D/g, ''));
        G.msg = ''; gateScreen('reset3', r);
      }, [link('確認コードを送り直す', async () => { try { await acct.resetStart(G.email); gateMsg('確認コードを送り直しました。'); } catch (x) { gateMsg(x.message); } }), link('戻る', () => gateScreen('reset1'))]);
    } else if (name === 'reset3') {
      const np = newPass();
      const fields = [];
      let rcIn = null;
      if (extra && extra.usesDevice) fields.push(h('p', { class: 'hint', text: 'この端末はログインしたことがあるので、新しいパスワードを決めるだけで戻せます。' }));
      else { const [lr, r] = input('復旧コード（紙に控えた24文字）', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', required: true, placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX' }); rcIn = r; fields.push(h('p', { class: 'hint', text: 'この端末ではまだログインしたことがないため、復旧コードが要ります。ログインしたことのあるiPadが手元にあれば、そのiPadで再設定すると復旧コードなしで戻せます。' }), lr); }
      form([...fields, ...np.els], 'パスワードを決めて開く', async () => {
        await acct.resetFinish(np.get(), rcIn ? rcIn.value : '');
        G.msg = '';
        if (!(await openAccountLedger())) return;
        toast('パスワードを再設定しました。ほかの端末では、新しいパスワードで開き直してください');
      }, [link('はじめからやり直す', () => gateScreen('reset1'))]);
    } else if (name === 'bioOffer') {
      const err = h('p', { class: 'err', role: 'alert' });
      let left = false;
      const go = async (on) => {
        if (left) return; left = true;
        if (!on) { try { await acct.bioDecline(); } catch (e) { /* 聞く印が残せなくても開く */ } }
        await extra.next();
        if (on && L) { L._log('指紋・顔で開くをオン'); await persist(); toast('オンにしました。次からは、ロックの画面で「指紋・顔で開く」を押してください'); }
      };
      box.append(h('div', { class: 'gate-rc' },
        h('h2', { text: '次から、指紋・顔で開けるようにしますか？' }),
        h('p', { class: 'hint', text: '次からロックの画面で「指紋・顔で開く」を押すだけで開けます。安全のため、' + A.BIO_DAYS + '日に1回はパスワードを求めます。' }),
        h('p', { class: 'hint', text: '押すと端末が「パスキーを保存しますか」と聞いてきます。「続ける」や「保存」を押し、指紋か顔で確かめてください。' }),
        h('p', { class: 'warn-box', text: '指紋や顔が合わない時は、端末の暗証番号でも開けます。端末の暗証番号をスタッフと共有している端末では、「今はしない」を選んでください。' }),
        err,
        bioButton(extra.prep, 'オンにする（指紋・顔で確かめる）', err, () => go(true)),
        h('div', { class: 'gate-links' }, h('button', { type: 'button', class: 'linkbtn', text: '今はしない（台帳を開く）', onclick: () => { extra.prep.dkExt = null; go(false).catch(fail); } }))));
    } else if (name === 'loading') {
      box.append(h('p', { class: 'hint', text: '台帳を受け取っています…' }));
    }
  }
  // 指紋・顔の鍵を作るボタン。押してすぐに端末の確認を出す（間に時間がかかると、端末が確認を出さないことがある）
  function bioButton(prep, label, err, onDone) {
    const btn = h('button', { type: 'button', class: 'primary gate-bio-btn', text: label });
    let step = 'create';
    btn.onclick = () => {
      err.textContent = ''; btn.disabled = true; touch();
      const p = step === 'create' ? acct.enableBio(prep) : acct.finishBio(prep);
      p.then(async (r) => {
        if (r.needCheck) { step = 'check'; btn.textContent = 'もう一度、指紋・顔で確かめる'; btn.disabled = false; err.textContent = '鍵を作りました。仕上げに、もう一度だけ指紋か顔で確かめてください。'; return; }
        btn.textContent = 'オンにしました'; await onDone();
      }, (x) => { err.textContent = x.message; btn.disabled = false; if (x.code === 'bio_unsupported' || x.code === 'bio_prep') btn.remove(); });
    };
    return btn;
  }
  // パスワードで開いた直後：使える端末でオフなら「指紋・顔で開けるようにしますか」と聞く（聞いた時は true）
  async function offerBio(pass, next) {
    let prep = null;
    try { if (await acct.bioShouldOffer()) prep = await acct.prepareBio(pass); } catch (e) { prep = null; }
    if (!prep) return false;
    G.msg = ''; gateScreen('bioOffer', { prep, next });
    return true;
  }
  // ロックの画面の「指紋・顔で開く」（この端末でオンにしてある時だけ出す）
  async function gateBio(box) {
    let st, pre;
    try { st = await acct.bioState(); pre = await acct.bioPrepare(); } catch (e) { return; }
    if (!st.on || !box.isConnected) return;
    const err = h('p', { class: 'err', role: 'alert' });
    const wrap = h('div', { class: 'gate-bio' });
    if (st.expired) {
      wrap.append(h('p', { class: 'gate-msg', text: '前にパスワードを入れてから30日たちました。安全のため、今回はパスワードで開いてください。開くと、また指紋・顔で開けます。' }));
      box.prepend(wrap);
      return;
    }
    const btn = h('button', { type: 'button', class: 'primary gate-bio-btn', text: '指紋・顔で開く', onclick: async () => {
      err.textContent = ''; btn.disabled = true; btn.textContent = '確かめています…';
      const asked = acct.unlockBio(pre);
      try {
        const r = await asked; G.msg = '';
        if (!(await openAccountLedger())) return;
        if (r.offline) toast('インターネットにつながっていないため、この端末の中の台帳で開きました。つながると自動でそろえます');
      } catch (x) {
        err.textContent = x.code === 'offline' ? 'インターネットにつながっていません。つながってから、もう一度お試しください。' : x.message;
        if (/^bio_(revoked|expired)$/.test(x.code) || x.code === 'no_bio') { btn.remove(); or.remove(); }
      } finally {
        if (btn.isConnected) { btn.disabled = false; btn.textContent = '指紋・顔で開く'; }
        try { pre = await acct.bioPrepare(); } catch (e) { /* そのまま */ }
      }
    } });
    const or = h('p', { class: 'hint gate-or', text: 'または、パスワードで開く' });
    wrap.append(btn, err, or);
    box.prepend(wrap);
  }
  // 緊急キット（印刷用）。1枚目はお店で保管、2枚目は信頼できる人に預ける。パスワードは書かない
  function printKit(email, codes) {
    const area = $('#print-area'); area.replaceChildren();
    const day = new Date().toLocaleDateString('ja-JP');
    const sheet = (title, rows, notes) => h('div', { class: 'pg kit' },
      h('h1', { text: 'OMOTENASI予約　緊急キット（' + title + '）' }), h('p', { class: 'kit-date', text: '作った日 ' + day }),
      h('table', null, h('tbody', null, rows.map(([k, v]) => h('tr', null, h('th', { text: k }), h('td', { class: v ? 'kit-val' : 'kit-blank', text: v || '' }))))),
      h('ul', null, notes.map((t) => h('li', { text: t }))));
    const url = window.YOYAKU_HOME || (location.origin + location.pathname);
    if (codes[1]) area.append(sheet('お店で保管', [['開くアドレス', url], ['ID（メールアドレス）', email], ['復旧コード 1', codes[1]], ['保管した場所', '']], [
      'パスワードを忘れても、この紙と、登録したメールに届く確認コードで台帳を開けます（「パスワードを忘れた」から）。',
      'パスワードはこの紙に書かず、別の場所に保管してください。',
      '写真に撮ったり、メモアプリやパソコンに残したりしないでください。',
      'この復旧コードを作り直したら、この紙は細かく破って捨ててください。']));
    if (codes[2]) area.append(sheet('信頼できる人に預ける', [['ID（メールアドレス）', email], ['復旧コード 2', codes[2]], ['預けた人', ''], ['預けた日', '']], [
      'お店の人が、パスワードと「お店で保管」の紙の両方をなくした時のための紙です。',
      'この紙だけでは台帳は開けません（お店のメールに届く確認コードも要ります）。',
      'お店の人に頼まれた時だけ、本人であることを確かめてから、直接伝えてください。',
      '写真に撮らず、なくさない場所に保管してください。']));
    window.print();
  }
  function nextOnEnterGate(f) {
    f.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.target.tagName !== 'INPUT' || e.target.type === 'checkbox') return;
      const list = $$('input:not([type=checkbox])', f).filter((x) => x.offsetParent !== null && !x.readOnly), i = list.indexOf(e.target);
      if (i >= 0 && i < list.length - 1) { e.preventDefault(); list[i + 1].focus(); }
    });
  }
  async function gateLogout() {
    const n = (await acct.s.get('pending') || []).length;
    const ok = await ask('この端末からログアウト', (n ? 'まだ送れていない変更が' + n + '件あります。ログアウトすると、その変更は消えます。\n\n' : '') + 'この端末の中の台帳を消して、ログインする前の状態に戻します。受け口に預けた台帳は消えません（ほかの端末や、もう一度ログインすれば見られます）。', { ok: 'ログアウトする' });
    if (!ok) return false;
    await acct.logout(); G.email = ''; G.msg = '';
    gateMode = 'login'; showGate();
    return true;
  }
  // ログインのあと：端末の中の台帳を開き、なければ受け口から受け取る
  async function openAccountLedger() {
    let db = null;
    try { db = await acct.loadLocal(); } catch (e) { db = null; }
    if (!db) {
      gateScreen('loading');
      try { db = (await acct.sync(null)).db; }
      catch (e) {
        if (e.code !== 'no_snap') {
          acct.lock();
          G.msg = e.code === 'offline' ? 'この端末にはまだ台帳がありません。インターネットにつないでから、もう一度開いてください。' : e.message;
          gateScreen(acct.st ? 'unlock' : 'login');
          return false;
        }
        // 登録の途中で閉じた時など、受け口にまだ台帳がない時は、新しい台帳を作って預ける
        db = C.emptyDb(); openLedger(db); L._log('台帳を作成');
        await acct.uploadSnapshot(L.db);
      }
    }
    openLedger(db);
    L._log('開く'); await persist();
    gateMode = 'unlock'; touch(); G.msg = '';
    SY.err = ''; SY.at = 0;
    await enter();
    startSyncLoop(); scheduleSync(200);
    return true;
  }

  async function enter() {
    S.boot = await api('GET', '/bootstrap');
    $('#gate').hidden = true; $('#app').hidden = false;
    $('#store-name').textContent = S.boot.settings.storeName || 'OMOTENASI予約';
    if (!S.date) S.date = S.today;
    if (!S.homeYm) S.homeYm = S.today.slice(0, 7);
    show(S.view);
  }

  // ---------- 左のメニュー・画面の切り替え ----------
  $('#btn-side').addEventListener('click', () => {
    if (wide()) document.body.classList.toggle('side-closed');
    else document.body.classList.toggle('side-open');
  });
  $$('#side [data-go]').forEach((b) => b.addEventListener('click', () => { if (!wide()) document.body.classList.remove('side-open'); show(b.dataset.go); }));
  $$('#side .grp').forEach((b) => b.addEventListener('click', () => { $('#grp-' + b.dataset.grp).classList.toggle('open'); }));
  $('#btn-lock').addEventListener('click', () => lockNow('ロック'));

  function show(view) {
    if (view !== 'ledger' && P) closePanel(true);
    S.view = view;
    $$('#side [data-go]').forEach((b) => b.classList.toggle('on', b.dataset.go === view));
    $$('main > .view').forEach((v) => { v.hidden = v.id !== 'v-' + view; });
    if (['print', 'csv', 'widget'].includes(view)) $('#grp-tools').classList.add('open');
    if (['settings', 'security'].includes(view)) $('#grp-settings').classList.add('open');
    const run = { home: renderHome, received: renderReceived, ledger: loadDay, search: renderSearch, customers: renderCustomers, analytics: renderAnalytics, print: renderPrint, csv: renderCsv, widget: renderWidget, settings: renderSettings, security: renderSecurity }[view];
    $('#main').scrollTop = 0;
    run().catch(fail);
  }

  function courseName(id) { const c = S.boot.courses.find((x) => x.id === id); return c ? c.name : ''; }
  // 予約のコース（台帳のコースと、トレタから取り込んだ台帳にないコース名）。sep＝数の付け方
  function courseList(r, fmt) {
    const f = fmt || ((n, k) => n + (k ? '×' + k : ''));
    return [...(r.courses || []).map((x) => f(courseName(x.courseId), x.count)), ...(r.extCourses || []).map((x) => f(x.name, x.count))].filter(Boolean);
  }
  function tableNames(ids) { return ids.map((id) => (S.boot.tables.find((t) => t.id === id) || {}).name).filter(Boolean).join(', '); }
  function capText(t) { return (t.min || 1) === t.cap ? t.cap + ' 名' : (t.min || 1) + '-' + t.cap + ' 名'; }
  function sama(c) { return c ? (c.name || c.kana || c.phone || 'お名前なし') + ' 様' : 'お名前なし'; }
  function guestsText(r) { return (r.guestsMin && r.guestsMin !== r.guests ? r.guestsMin + '-' : '') + r.guests + '名様'; }
  function smokeIcon(t) { return t.smoke === '喫煙' ? '🚬' : t.smoke === '禁煙' ? '🚭' : ''; }
  function isVip(c) { return c && c.tags.some((t) => /^vip$/i.test(t)); }

  // ---------- ホーム（月のカレンダー） ----------
  $('#h-today').addEventListener('click', () => { S.homeYm = S.today.slice(0, 7); renderHome().catch(fail); });
  $('#h-prev').addEventListener('click', () => { S.homeYm = C.ymAdd(S.homeYm, -1); renderHome().catch(fail); });
  $('#h-next').addEventListener('click', () => { S.homeYm = C.ymAdd(S.homeYm, 1); renderHome().catch(fail); });
  $$('#h-mode button').forEach((b) => b.addEventListener('click', () => { S.homeMode = b.dataset.mode; renderHome().catch(fail); }));
  async function renderHome() {
    const r = await api('GET', '/home?ym=' + S.homeYm);
    $('#h-title').textContent = ymLabel(S.homeYm);
    $$('#h-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.homeMode));
    const cal = $('#h-cal'); cal.replaceChildren();
    WD.forEach((w, i) => cal.append(h('div', { class: 'wd' + (i === 0 ? ' sun' : i === 6 ? ' sat' : ''), text: w })));
    for (let s = r.start; s <= r.end; s = addDays(s, 1)) {
      const d = r.days[s], wd = parseDate(s).getDay();
      const cell = h('button', { class: 'day' + (wd === 0 || d.hol ? ' sun' : wd === 6 ? ' sat' : '') + (s.slice(0, 7) !== S.homeYm ? ' other' : '') + (s === S.today ? ' today' : ''), onclick: () => { S.date = s; show('ledger'); } },
        h('span', { class: 'dn', text: +s.slice(8) }), d.hol ? h('span', { class: 'holn', text: d.hol }) : '');
      if (d.closed && !d.lunch.groups && !d.dinner.groups) cell.append(h('span', { class: 'cnt closed', text: '休業日' }));
      else if (S.homeMode === 'count') {
        cell.append(h('span', { class: 'cnt' + (d.lunch.off ? ' off' : ''), text: '☀ ' + (d.lunch.off && !d.lunch.groups ? 'お休み' : d.lunch.groups + '組 (' + d.lunch.guests + '名)') }),
          h('span', { class: 'cnt' + (d.dinner.off ? ' off' : ''), text: '☾ ' + (d.dinner.off && !d.dinner.groups ? 'お休み' : d.dinner.groups + '組 (' + d.dinner.guests + '名)') }));
      } else if (d.info) cell.append(h('span', { class: 'memo', text: d.info }));
      cal.append(cell);
    }
    const ti = (r.days[S.today] && r.days[S.today].info) || L.db.dayInfo[S.today] || '';
    $('#h-info').replaceChildren(h('b', { text: '本日の情報（' + mdw(S.today) + '）' }), h('div', { text: ti || '情報はありません', style: 'white-space:pre-wrap;margin-top:6px' }));
  }

  // 予約の変更履歴：何が、何から何に変わったか
  function diffRows(diff) {
    return (diff || []).map(([k, a, b]) => h('div', { class: 'df' }, h('span', { class: 'df-k', text: k === '自由項目' ? S.boot.free.label || k : k }), h('span', null, h('span', { class: a ? 'df-a' : '', text: a || 'なし' }), ' → ', h('b', { text: b || 'なし' }))));
  }
  function historyBox(r) {
    const year = (iso) => { const y = new Date(iso).getFullYear(); return y === +S.today.slice(0, 4) ? '' : y + '年'; };
    return h('div', { class: 'hist' }, h('div', { class: 'hist-t', text: '変更履歴（新しい順）' }), r.history.slice().reverse().map((x) => h('div', { class: 'hist-e' },
      h('div', null, h('span', { class: 'badge ' + x.type, text: EV[x.type] }), ' ' + year(x.t) + stamp(x.t) + (x.staff ? '　担当：' + x.staff : '') + (x.by === 'toreta' ? '　トレタから取り込み' : '')),
      x.diff ? (x.diff.length ? diffRows(x.diff) : h('div', { class: 'df', text: '内容は同じまま' })) : x.type === 'new' ? null : h('div', { class: 'df', text: '（変更の中身は残っていません）' }))));
  }

  // ---------- 受付履歴 ----------
  $$('#rc-tabs button').forEach((b) => b.addEventListener('click', () => { S.rcTab = b.dataset.tab; S.rcLimit = 10; renderReceived().catch(fail); }));
  $('#rc-more').addEventListener('click', () => { S.rcLimit += 10; renderReceived().catch(fail); });
  async function renderReceived() {
    $$('#rc-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.rcTab));
    const r = await api('GET', '/received?tab=' + S.rcTab + '&limit=' + S.rcLimit);
    const t = $('#rc-table'); t.replaceChildren();
    t.append(h('thead', null, h('tr', null, ['更新日', '来店日時', 'ご予約者', '人数, テーブル', '備考'].map((x) => h('th', { text: x })))));
    const tb = h('tbody');
    for (const row of r.rows) {
      const x = row.reservation;
      tb.append(h('tr', { class: 'click', onclick: () => openReservation(x) },
        h('td', null, h('div', { text: stamp(row.t) + ' ' + (row.type === 'new' ? '受付' : row.type === 'cancel' ? '取消' : '変更') }), row.staff ? h('div', { class: 'muted', text: row.staff }) : null, h('span', { class: 'badge ' + row.type, text: EV[row.type] })),
        h('td', { text: mdw(x.date) + ' ' + x.time }),
        h('td', null, h('b', { class: 'who', text: sama(x.customer) }), row.diff && row.diff.length ? h('div', { class: 'rc-diff' }, diffRows(row.diff)) : null),
        h('td', null, h('div', { text: guestsText(x) }), h('div', { class: 'muted', text: tableNames(x.tableIds) || 'ウェイティング' })),
        h('td', null, x.tags.map((g) => h('div', { class: 'badge tag', text: g })), x.flags.map((f) => h('div', null, h('span', { class: 'badge flag' + (f === '営業時間外' ? '' : ' f2'), text: f }))))));
    }
    if (!r.rows.length) tb.append(h('tr', null, h('td', { colspan: 5, class: 'muted', text: '該当する受付はありません' })));
    t.append(tb);
    $('#rc-more').hidden = r.total <= r.rows.length;
  }

  // ---------- 予約台帳 ----------
  $('#d-prev').addEventListener('click', () => goDate(addDays(S.date, -1)));
  $('#d-next').addEventListener('click', () => goDate(addDays(S.date, 1)));
  $('#d-today').addEventListener('click', () => goDate(S.today));
  $('#d-input').addEventListener('change', (e) => { if (e.target.value) goDate(e.target.value); });
  $$('#l-mode [data-mode]').forEach((b) => b.addEventListener('click', () => { S.lmode = b.dataset.mode; loadDay().catch(fail); }));
  $('#btn-new').addEventListener('click', () => openForm(null, { date: S.date }));
  $('#btn-more').addEventListener('click', () => { $('#morebox').hidden = !$('#morebox').hidden; });
  $('#show-cancel').addEventListener('change', () => renderDayViews());
  $('#floor-close').addEventListener('click', () => { S.lmode = 'time'; loadDay().catch(fail); });
  $('#btn-print-day').addEventListener('click', () => { S.printDate = S.date; show('print'); });
  function goDate(d) {
    S.date = d;
    if (P && P.f) { P.f.date = d; renderPanel(); }
    loadDay().catch(fail);
  }

  async function loadDay() {
    const r = await api('GET', '/reservations?from=' + S.date + '&to=' + S.date);
    S.day = r.reservations; S.dayInfo = r.info;
    $('#d-label').textContent = jpDate(S.date);
    $('#d-input').value = S.date;
    $$('#l-mode [data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.lmode));
    const info = $('#day-info');
    const holNow = C.holidayName(S.date);
    const hoursNow = C.hoursText(S.boot.settings, S.date);
    info.replaceChildren(h('span', { class: 'ic', text: 'ⓘ' }), h('div', { class: 'txt' }, h('span', { class: 'ttl', text: '本日の情報' }), r.info || '情報はありません',
      h('div', { class: hoursNow === '休業日' ? 'red' : 'muted', style: 'margin-top:2px', text: (holNow ? holNow + '　' : '') + '営業：' + hoursNow })),
      h('button', { class: 'link', text: '変更', onclick: editDayInfo }));
    renderDayViews();
  }
  async function editDayInfo() {
    const v = await ask('本日の情報（' + mdw(S.date) + '）', '', { input: S.dayInfo || '', ok: '保存' });
    if (v == null) return;
    try { await api('PUT', '/dayinfo', { date: S.date, text: v }); toast('保存しました'); loadDay().catch(fail); } catch (e) { fail(e); }
  }
  function renderDayViews() {
    const fl = S.lmode === 'floor';
    $$('#l-mode [data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.lmode));
    $('#l-time').hidden = S.lmode !== 'time';
    $('#l-list').hidden = S.lmode !== 'list';
    $('#l-floor').hidden = !fl;
    if (fl) renderFloor();
    else if (S.lmode === 'time') renderTime();
    else renderList();
  }

  function hoursRange(list) {
    const st = S.boot.settings;
    let s = Math.floor(toMin(st.open) / 60) * 60, e = Math.ceil(toMin(st.close) / 60) * 60;
    for (const r of list) { s = Math.min(s, Math.floor(toMin(r.time) / 60) * 60); e = Math.max(e, Math.ceil((toMin(r.time) + r.stayMin) / 60) * 60); }
    if (P && P.f && P.f.start && P.f.end) { s = Math.min(s, Math.floor(toMin(P.f.start) / 60) * 60); e = Math.max(e, Math.ceil(toMin(P.f.end) / 60) * 60); }
    return [s, Math.min(e, 30 * 60)];
  }
  function slotW() { return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--slot')) || 44; }

  function renderTime() {
    const showCancel = $('#show-cancel').checked;
    const list = S.day.filter((r) => showCancel || ACTIVE.has(r.status));
    const [s, e] = hoursRange(list);
    const slot = slotW(), slots = (e - s) / 30, px = (m) => ((m - s) / 30) * slot;
    const dayHours = C.hoursFor(S.boot.settings, S.date);
    const isOpen = (tm) => dayHours.some((x) => tm >= toMin(x.open) && tm < toMin(x.close));
    const grid = $('#grid'); grid.replaceChildren();
    const head = h('div', { class: 'g-head' }, h('div', { class: 'g-corner', text: 'テーブル' }));
    for (let m = s; m < e; m += 60) head.append(h('div', { class: 'g-hour', text: toTime(m) }));
    grid.append(head);
    const picking = P && P.f && (P.step === 'form');
    const rows = S.boot.tables.slice();
    const waiting = list.filter((r) => !r.tableIds.length);
    if (waiting.length) rows.unshift({ id: '', name: 'ウェイティング', waiting: true });
    const rowEls = [];
    for (const t of rows) {
      const cells = h('div', { class: 'g-cells', style: 'width:' + slots * slot + 'px' });
      for (let i = 0; i < slots; i++) {
        const tm = s + i * 30;
        cells.append(h('div', { class: 'g-cell' + (tm % 60 === 0 ? ' h' : '') + (isOpen(tm) ? ' open' : ''), 'data-tm': tm }));
      }
      if (!t.waiting && !picking) {
        cells.addEventListener('click', (ev) => {
          const cell = ev.target.closest('.g-cell'); if (!cell) return;
          openForm(null, { date: S.date, time: toTime(+cell.dataset.tm), tableIds: [t.id] });
        });
      }
      const row = h('div', { class: 'g-row' + (t.waiting ? ' waiting' : ''), 'data-tid': t.id },
        h('div', { class: 'g-name' }, h('span', { class: 'tn' }, h('span', { class: 'smk', text: t.waiting ? '' : smokeIcon(t) }), t.name), h('span', { class: 'tc', text: t.waiting ? '' : capText(t) })), cells);
      rowEls.push({ t, row, cells });
      grid.append(row);
    }
    const g = { s, e, slot, px, rowEls };
    for (const { t, cells } of rowEls) {
      const mine = t.waiting ? waiting : list.filter((r) => r.tableIds.includes(t.id));
      for (const r of mine) {
        if (picking && P.r && r.id === P.r.id) continue; // 変更中の予約は、選び直す枠で表す
        const el = blockEl(r, px, slot);
        if (!picking) attachDrag(el, r, t.id, g);
        cells.append(el);
      }
      if (picking && !t.waiting) cells.append(pickSlot(t, px, slot));
    }
    if (S.date === S.today) {
      const now = new Date(), nm = now.getHours() * 60 + now.getMinutes();
      if (nm >= s && nm <= e) for (const { cells } of rowEls) cells.append(h('div', { class: 'g-now', style: 'left:' + px(nm) + 'px' }));
    }
    S.grid = g;
    const wrap = $('#l-time');
    const focus = picking && P.f.start ? toMin(P.f.start) : (S.date === S.today ? new Date().getHours() * 60 : toMin(dayHours[0] ? dayHours[0].open : S.boot.settings.open));
    if (picking || S.scrollKey !== S.date) { wrap.scrollLeft = Math.max(0, px(focus) - 2 * slot); S.scrollKey = S.date; }
  }

  function blockEl(r, px, slot) {
    const c = r.customer;
    const el = h('div', {
      class: 'blk ' + r.status + (r.flags.includes('重複') ? ' over' : '') + (P && P.r && P.r.id === r.id ? ' sel' : ''),
      style: 'left:' + px(toMin(r.time)) + 'px;width:' + Math.max(slot - 4, (r.stayMin / 30) * slot - 3) + 'px',
      title: r.time + '-' + toTime(toMin(r.time) + r.stayMin) + ' ' + guestsText(r) + ' ' + sama(c) + (r.flags.length ? '（' + r.flags.join('・') + '）' : ''),
    },
    r.flags.length ? h('span', { class: 'warn-ic', text: '!' }) : null,
    h('div', { class: 'bi' }, h('div', { class: 't', text: r.time + ' - ' + guestsText(r) }), h('div', { class: 'n' }, sama(c), c ? h('span', { class: 'vc', text: c.visits }) : null)),
    r.tags.length ? h('span', { class: 'tg', text: '🏷' }) : null);
    return el;
  }

  // テーブルを選ぶ枠（右の入力欄が開いている時）：押すと選ぶ／外す
  function pickSlot(t, px, slot) {
    const f = P.f, on = f.tableIds.includes(t.id);
    const st = toMin(f.start), en = toMin(f.end);
    const busy = S.day.some((r) => ACTIVE.has(r.status) && r.id !== (P.r && P.r.id) && r.tableIds.includes(t.id) && st < toMin(r.time) + r.stayMin + (r.resetMin || 0) && toMin(r.time) < en + (+f.resetMin || 0));
    const n = (+f.adults || 0) + (+f.kids || 0);
    const unfit = n && (n > t.cap || n < (t.min || 1));
    return h('div', {
      class: 'slot' + (on ? ' on' : '') + (busy ? ' busy' : '') + (unfit ? ' unfit' : ''),
      style: 'left:' + px(st) + 'px;width:' + Math.max(slot - 4, ((en - st) / 30) * slot - 3) + 'px',
      title: t.name + (busy ? '（この時間は別の予約があります）' : '') + (unfit ? '（人数が定員の範囲外）' : ''),
      text: on ? '✓' : '',
      onclick: (ev) => { ev.stopPropagation(); f.tableIds = on ? f.tableIds.filter((x) => x !== t.id) : [...f.tableIds, t.id]; renderTime(); renderPanel(); },
    });
  }

  // 予約の枠を指でつかんで、別のテーブル・時刻へ動かす（動かした後に確認を出す）
  function attachDrag(el, r, fromTid, g) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      e.preventDefault();
      const sx = e.clientX, sy = e.clientY, rect = el.getBoundingClientRect();
      const offX = e.clientX - rect.left, offY = e.clientY - rect.top;
      let moved = false, ghost = null, target = null;
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* 古い端末 */ }
      const move = (ev) => {
        if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 8) return;
        if (!moved) {
          moved = true;
          ghost = el.cloneNode(true); ghost.classList.add('ghost-blk');
          ghost.style.width = rect.width + 'px'; ghost.style.height = rect.height + 'px';
          document.body.append(ghost); el.classList.add('dragging');
        }
        ghost.style.left = (ev.clientX - offX) + 'px'; ghost.style.top = (ev.clientY - offY) + 'px';
        target = dropTarget(ev.clientX - offX, ev.clientY, g);
        markDrop(target, r, g);
      };
      const end = (cancelled) => {
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', onUp); el.removeEventListener('pointercancel', onCancel);
        if (ghost) ghost.remove();
        el.classList.remove('dragging');
        if (!moved) { if (!cancelled) openReservation(r); return; }
        if (cancelled || !target) { renderTime(); return; }
        proposeMove(r, fromTid, target);
      };
      const onUp = () => end(false), onCancel = () => end(true);
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', onUp); el.addEventListener('pointercancel', onCancel);
    });
  }
  function dropTarget(x, y, g) {
    for (const { t, row, cells } of g.rowEls) {
      const rr = row.getBoundingClientRect();
      if (y < rr.top || y > rr.bottom) continue;
      const cr = cells.getBoundingClientRect();
      let m = g.s + Math.round((((x - cr.left) / g.slot) * 30) / 15) * 15;
      m = Math.max(g.s, Math.min(m, g.e - 15));
      return { tid: t.id, time: toTime(m), row, cells, t };
    }
    return null;
  }
  function markDrop(target, r, g) {
    $$('.drop-mark').forEach((x) => x.remove());
    $$('.g-row.drop').forEach((x) => x.classList.remove('drop'));
    if (!target) return;
    target.row.classList.add('drop');
    target.cells.append(h('div', { class: 'drop-mark', style: 'left:' + g.px(toMin(target.time)) + 'px;width:' + Math.max(g.slot - 4, (r.stayMin / 30) * g.slot - 3) + 'px' }));
  }
  function resInput(r, change) {
    return { date: r.date, time: r.time, stayMin: r.stayMin, resetMin: r.resetMin, timeLimit: r.timeLimit, adults: r.adults, adultsMin: r.adultsMin, kids: r.kids, kidsMin: r.kidsMin, tableIds: r.tableIds, customerId: r.customerId || null, courses: r.courses, source: r.source, memo: r.memo, status: r.status, staff: r.staff, tags: r.tags, free: r.free, ...change };
  }
  function proposeMove(r, fromTid, target) {
    let tables;
    if (!target.tid) tables = [];
    else if (r.tableIds.length <= 1) tables = [target.tid];
    else tables = [...new Set(r.tableIds.map((t) => (t === fromTid ? target.tid : t)))];
    if (target.time === r.time && tables.join() === r.tableIds.join()) { renderTime(); return; }
    const bar = $('#movebar');
    $('#mv-text').replaceChildren(h('b', { text: target.time + ' - ' + guestsText(r) }), h('br'), document.createTextNode(sama(r.customer)), h('br'),
      h('span', { class: 'muted', text: (r.time !== target.time ? r.time + ' → ' + target.time + '　' : '') + (tableNames(r.tableIds) || 'ウェイティング') + ' → ' + (tableNames(tables) || 'ウェイティング') }));
    bar.hidden = false;
    const close = () => { bar.hidden = true; $('#mv-ok').onclick = null; $('#mv-cancel').onclick = null; };
    $('#mv-cancel').onclick = () => { close(); renderTime(); };
    $('#mv-ok').onclick = async () => {
      close();
      const prev = resInput(r, {});
      try {
        const ok = await saveChecked(resInput(r, { time: target.time, tableIds: tables }), r.id);
        if (!ok) { renderTime(); return; }
        await loadDay();
        toast('動かしました', false, { label: '元に戻す', fn: async () => { try { await api('PUT', '/reservations/' + r.id, { ...prev, allowOverlap: true }); await loadDay(); toast('元に戻しました'); } catch (e) { fail(e); } } });
      } catch (e) { fail(e); renderTime(); }
    };
  }
  // 保存（営業時間外・テーブルの重なりは確かめてから）
  async function saveChecked(body, id, opts) {
    const st = S.boot.settings;
    const endM = toMin(body.time) + (body.stayMin || (body.endTime ? toMin(body.endTime) - toMin(body.time) : 0));
    const hs = C.hoursFor(st, body.date);
    if (opts && opts.hoursCheck && !hs.some((x) => toMin(body.time) >= toMin(x.open) && endM <= toMin(x.close))) {
      const msg = hs.length ? 'ご予約が営業時間（' + C.hoursText(st, body.date) + '）の外にかかっています。' : 'この日は休業日です。';
      if (!(await ask(hs.length ? '営業時間外です' : '休業日です', msg + '\nこのまま登録してよろしいですか？'))) return null;
    }
    const url = id ? '/reservations/' + id : '/reservations';
    let r = await api(id ? 'PUT' : 'POST', url, body);
    if (r.conflicts) {
      const msg = r.conflicts.map((c) => c.time + '〜 ' + (c.name ? c.name + ' 様' : 'お名前なし') + '（' + c.tables.join(', ') + '）').join('\n');
      if (!(await ask('テーブルが重なっています', '同じテーブルに重なる予約があります。\n' + msg + '\nこのまま登録してよろしいですか？'))) return null;
      r = await api(id ? 'PUT' : 'POST', url, { ...body, allowOverlap: true });
    }
    return r;
  }

  let resizeTimer;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (L && S.view === 'ledger' && S.lmode === 'time' && S.boot) renderTime(); }, 150); });

  // 予約リスト
  function renderList() {
    const showCancel = $('#show-cancel').checked;
    const list = S.day.filter((r) => showCancel || ACTIVE.has(r.status));
    const t = $('#day-table'); t.replaceChildren();
    t.append(h('thead', null, h('tr', null, ['時間', 'ご予約者', '人数', 'テーブル', 'コース', '予約タグ', 'メモ', '状態'].map((x) => h('th', { text: x })))));
    const tb = h('tbody');
    for (const r of list) {
      const c = r.customer;
      tb.append(h('tr', { class: 'click', onclick: () => openReservation(r) },
        h('td', null, h('b', { text: r.time }), h('div', { class: 'muted', text: '- ' + toTime(toMin(r.time) + r.stayMin) })),
        h('td', null, h('b', { class: 'who', text: sama(c) }), c ? h('span', { class: 'vbadge', text: c.visits }) : null, isVip(c) ? h('span', { class: 'badge vip', text: 'VIP' }) : null,
          c && c.phone ? h('div', { class: 'muted', text: c.phone }) : null, c && c.allergy ? h('div', { class: 'err', text: '⚠ ' + c.allergy }) : null),
        h('td', { class: 'num', text: guestsText(r) }), h('td', { text: tableNames(r.tableIds) || 'ウェイティング' }),
        h('td', { text: courseList(r).join(', ') }),
        h('td', null, r.tags.map((g) => h('div', { class: 'badge tag', text: g }))), h('td', { text: r.memo }),
        h('td', null, h('span', { class: 'pill ' + r.status, text: STATUS[r.status] }), r.flags.map((f) => h('div', null, h('span', { class: 'badge flag f2', text: f }))))));
    }
    if (!list.length) tb.append(h('tr', null, h('td', { colspan: 8, class: 'muted', text: 'この日の予約はありません' })));
    t.append(tb);
  }

  // ---------- フロア図（お店を上から見た図） ----------
  // 図はSVGで描く。1マス＝20。テーブルはテーブルの設定とつなぎ、壁・カウンター・トイレなどは図形として置く
  const CELL = 20;
  function fsv(tag, attrs, ...kids) {
    const el = document.createElementNS(SVGNS, tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null && k !== false && k !== '') el.append(k);
    return el;
  }
  const SHAPES = [
    ['rect', '長方形（壁・カウンター）', 1, 8], ['rectO', '長方形 中ぬき', 2, 6], ['arch', 'アーチ', 4, 4], ['archO', 'アーチ 中ぬき', 4, 4],
    ['circle', '丸（柱など）', 2, 2], ['tri', '三角', 2, 2], ['square', '正方形', 2, 2], ['toilet', 'トイレ', 2, 2], ['text', '文字（入口など）', 4, 1],
  ];
  const SHAPE_NAME = Object.fromEntries(SHAPES.map((x) => [x[0], x[1]]));
  // 図形の中身（左上を0,0として描く。回す時は真ん中で回す）
  function shapeBody(it) {
    const w = it.w * CELL, hh = it.h * CELL, gray = '#b4b8bf', line = '#9ca3af';
    const kids = [];
    if (it.shape === 'rect' || it.shape === 'square') kids.push(fsv('rect', { width: w, height: hh, rx: 3, fill: gray }));
    else if (it.shape === 'rectO') kids.push(fsv('rect', { x: 1.5, y: 1.5, width: w - 3, height: hh - 3, rx: 3, fill: 'none', stroke: line, 'stroke-width': 3 }));
    else if (it.shape === 'circle') kids.push(fsv('ellipse', { cx: w / 2, cy: hh / 2, rx: w / 2, ry: hh / 2, fill: gray }));
    else if (it.shape === 'tri') kids.push(fsv('polygon', { points: w / 2 + ',0 ' + w + ',' + hh + ' 0,' + hh, fill: gray }));
    else if (it.shape === 'arch' || it.shape === 'archO') {
      const t = Math.max(6, Math.min(w, hh) * 0.3);
      const d = 'M0,' + hh + ' A' + w + ',' + hh + ' 0 0 1 ' + w + ',0 L' + w + ',' + t + ' A' + (w - t) + ',' + (hh - t) + ' 0 0 0 ' + t + ',' + hh + ' Z';
      kids.push(it.shape === 'arch' ? fsv('path', { d, fill: gray }) : fsv('path', { d, fill: 'none', stroke: line, 'stroke-width': 2.5 }));
    } else if (it.shape === 'toilet') {
      kids.push(fsv('rect', { width: w, height: hh, rx: 5, fill: line }), fsv('text', { x: w / 2, y: hh / 2, 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: '#fff', 'font-size': Math.min(w, hh) * 0.4, 'font-weight': 700, text: 'WC' }));
    }
    const label = it.shape === 'text' ? (it.label || '文字') : it.label;
    if (label) kids.push(fsv('text', { x: w / 2, y: hh / 2, 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: it.shape === 'text' ? '#374151' : '#1f2328', 'font-size': 13, text: label }));
    return fsv('g', { transform: it.rot ? 'rotate(' + it.rot + ' ' + w / 2 + ' ' + hh / 2 + ')' : null }, kids);
  }
  // テーブル（左上を0,0として描く）。いすは定員の数だけ、長い辺に並べる
  function tableBody(it, t, o) {
    o = o || {};
    const w = it.w * CELL, hh = it.h * CELL, kids = [];
    const n = Math.min(t ? t.cap : 2, 12), chair = o.chair || '#c9ccd1';
    if (it.shape === 'round') {
      for (let i = 0; i < n; i++) {
        const a = (Math.PI * 2 * i) / n - Math.PI / 2;
        kids.push(fsv('circle', { cx: w / 2 + Math.cos(a) * (w / 2 + 3), cy: hh / 2 + Math.sin(a) * (hh / 2 + 3), r: 4, fill: chair }));
      }
      kids.push(fsv('ellipse', { cx: w / 2, cy: hh / 2, rx: w / 2 - 2, ry: hh / 2 - 2, fill: o.fill || '#fff', stroke: o.stroke || '#9ca3af', 'stroke-width': o.sw || 1.5 }));
    } else {
      const horiz = w >= hh, len = horiz ? w : hh;
      const a = Math.ceil(n / 2), b = Math.floor(n / 2);
      const side = (cnt, far) => { for (let i = 0; i < cnt; i++) {
        const c = (len * (i + 0.5)) / cnt, cw = Math.min(14, len / cnt - 4);
        kids.push(horiz ? fsv('rect', { x: c - cw / 2, y: far ? hh - 1 : -4, width: cw, height: 5, rx: 2, fill: chair }) : fsv('rect', { x: far ? w - 1 : -4, y: c - cw / 2, width: 5, height: cw, rx: 2, fill: chair }));
      } };
      side(a, false); side(b, true);
      kids.push(fsv('rect', { x: 1, y: 1, width: w - 2, height: hh - 2, rx: 4, fill: o.fill || '#fff', stroke: o.stroke || '#9ca3af', 'stroke-width': o.sw || 1.5 }));
    }
    const lines = o.lines || [];
    lines.forEach((ln, i) => kids.push(fsv('text', { x: w / 2, y: hh / 2 + (i - (lines.length - 1) / 2) * 16, 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: ln.color || '#1f2328', 'font-size': ln.size || 14, 'font-weight': ln.bold ? 700 : 400, text: ln.text })));
    kids.push(fsv('text', { x: w / 2, y: hh + 15, 'text-anchor': 'middle', fill: '#374151', 'font-size': 13, 'font-weight': 700, text: t ? t.name : '？' }));
    return fsv('g', null, kids);
  }
  function floorSvg(f, extraH) {
    return fsv('svg', { class: 'fl-svg', viewBox: '0 0 ' + f.w * CELL + ' ' + (f.h * CELL + (extraH || 0)), preserveAspectRatio: 'xMidYMin meet', role: 'img', 'aria-label': f.name + 'のフロア図' });
  }

  // 台帳の「フロア図」：決めた時刻に使っている席・次の予約を、図の上に出す
  $('#floor-time').addEventListener('change', (e) => { S.floorTime = e.target.value; renderFloor(); });
  function renderFloor() {
    const st = S.boot.settings, sel = $('#floor-time');
    const o0 = toMin(st.open), o1 = toMin(st.close);
    if (!S.floorTime || S.floorDate !== S.date) {
      const now = new Date(), nm = now.getHours() * 60 + now.getMinutes();
      S.floorTime = toTime(S.date === S.today && nm >= o0 && nm < o1 ? Math.floor(nm / 15) * 15 : (o0 <= 1080 && 1080 < o1 ? 1080 : o0)); S.floorDate = S.date;
    }
    sel.replaceChildren();
    const times = [];
    for (let m = Math.floor(o0 / 15) * 15; m < o1; m += 15) times.push(toTime(m));
    if (!times.includes(S.floorTime)) times.push(S.floorTime);
    times.sort().forEach((x) => sel.append(h('option', { value: x, text: x })));
    sel.value = S.floorTime;
    const tm = toMin(S.floorTime), act = S.day.filter((r) => ACTIVE.has(r.status));
    const tById = new Map(S.boot.tables.map((t) => [t.id, t]));
    const state = (t) => {
      const mine = act.filter((r) => r.tableIds.includes(t.id)).sort((a, b) => a.time.localeCompare(b.time));
      return { now: mine.find((r) => toMin(r.time) <= tm && tm < toMin(r.time) + r.stayMin), next: mine.find((r) => toMin(r.time) > tm) };
    };
    const tapTable = (t, x) => (x.now ? openReservation(x.now) : openForm(null, { date: S.date, time: S.floorTime, tableIds: [t.id] }));
    const box = $('#floor'); box.replaceChildren();
    const floors = S.boot.floors || [];
    let used = 0;
    for (const t of S.boot.tables) if (state(t).now) used++;
    $('#floor-note').textContent = S.floorTime + ' の時点：' + used + ' / ' + S.boot.tables.length + ' テーブルが使用中';

    const tiles = (list) => h('div', { class: 'tiles' }, list.map((t) => {
      const x = state(t);
      return h('div', { class: 'tile ' + (x.now ? x.now.status : 'free'), onclick: () => tapTable(t, x) },
        h('div', { class: 'tt' }, h('span', { text: smokeIcon(t) + ' ' + t.name }), h('small', { text: capText(t) })),
        h('div', { class: 'who2', text: x.now ? sama(x.now.customer) : '空き' }),
        x.now ? h('div', { class: 'sub', text: x.now.time + '-' + toTime(toMin(x.now.time) + x.now.stayMin) + '・' + guestsText(x.now) }) : null,
        x.next ? h('div', { class: 'sub', text: '次：' + x.next.time + ' ' + sama(x.next.customer) }) : null);
    }));
    const editBtn = h('button', { type: 'button', text: floors.length ? 'フロア図を編集' : 'フロア図を作る', onclick: () => openFloorEditor() });
    if (!floors.length) {
      box.append(h('div', { class: 'fl-empty' }, h('span', { text: 'お店を上から見た図（フロア図）はまだありません。作ると、ここに席の図が出ます。' }), editBtn));
      for (const area of [...new Set(S.boot.tables.map((t) => t.area))]) box.append(h('div', null, h('div', { class: 'area-h', text: area || 'エリアなし' }), tiles(S.boot.tables.filter((x) => x.area === area))));
      return;
    }
    if (S.floorIdx == null || S.floorIdx >= floors.length) S.floorIdx = 0;
    const f = floors[S.floorIdx];
    const tabs = floors.length > 1 ? h('div', { class: 'seg fl-tabs' }, floors.map((x, i) => h('button', { type: 'button', class: i === S.floorIdx ? 'on' : '', text: x.name, onclick: () => { S.floorIdx = i; renderFloor(); } }))) : null;
    const pickIds = new Set((act.find((r) => r.id === S.floorPick) || { tableIds: [] }).tableIds);
    const svg = floorSvg(f, 20);
    // 置いたものがある範囲だけを大きく見せる（図の余白を切る）
    if (f.items.length) {
      const x0 = Math.max(0, Math.min(...f.items.map((it) => it.x)) - 1), y0 = Math.max(0, Math.min(...f.items.map((it) => it.y)) - 1);
      const x1 = Math.min(f.w, Math.max(...f.items.map((it) => it.x + it.w)) + 1), y1 = Math.min(f.h, Math.max(...f.items.map((it) => it.y + it.h)) + 1);
      svg.setAttribute('viewBox', x0 * CELL + ' ' + y0 * CELL + ' ' + (x1 - x0) * CELL + ' ' + ((y1 - y0) * CELL + 20));
    }
    for (const it of f.items) {
      if (it.kind === 'shape') { svg.append(fsv('g', { transform: 'translate(' + it.x * CELL + ',' + it.y * CELL + ')' }, shapeBody(it))); continue; }
      const t = tById.get(it.tableId);
      if (!t) continue;
      const x = state(t), r = x.now;
      const o = {};
      if (r) {
        o.fill = r.status === 'seated' ? '#15803d' : '#6b6560'; o.stroke = o.fill; o.chair = '#8a837b';
        o.lines = [{ text: '〜' + toTime(toMin(r.time) + r.stayMin), color: '#fff', bold: true }, { text: r.guests + '名', color: '#fff', size: 12 }];
      } else if (x.next) o.lines = [{ text: '● ' + x.next.time, color: '#c2410c', bold: true }];
      if (pickIds.has(t.id)) { o.stroke = '#1d6fd8'; o.sw = 4; }
      svg.append(fsv('g', { class: 'fl-tbl', transform: 'translate(' + it.x * CELL + ',' + it.y * CELL + ')', onclick: () => tapTable(t, x) }, fsv('title', { text: t.name + '（' + capText(t) + '）' + (r ? '：' + sama(r.customer) : x.next ? '：次 ' + x.next.time : '：空き') }), tableBody(it, t, o)));
    }
    const placed = new Set(floors.flatMap((x) => x.items.filter((it) => it.kind === 'table').map((it) => it.tableId)));
    const rest = S.boot.tables.filter((t) => !placed.has(t.id));
    // 右側：この日の予約（時刻順）。押すと、その予約の席が青くなり、中身が開く
    const side = h('div', { class: 'fl-side' }, h('div', { class: 'fl-side-h', text: 'この日の予約 ' + act.length + '件' }),
      act.length ? act.slice().sort((a, b) => a.time.localeCompare(b.time)).map((r) => h('button', { type: 'button', class: 'fl-res' + (r.id === S.floorPick ? ' on' : '') + (toMin(r.time) <= tm && tm < toMin(r.time) + r.stayMin ? ' now' : ''), onclick: () => { S.floorPick = r.id; renderFloor(); openReservation(r); } },
        h('div', { class: 'fl-res-t', text: r.time + ' - ' + guestsText(r) }), h('div', { class: 'fl-res-n', text: sama(r.customer) }),
        h('div', { class: 'fl-res-s', text: r.tableIds.map((id) => (tById.get(id) || {}).name).filter(Boolean).join('、') || 'ウェイティング（席なし）' }))) : h('div', { class: 'muted', text: '予約はありません' }));
    box.append(h('div', { class: 'fl-top' }, tabs, h('span', { class: 'sep' }), h('span', { class: 'fl-legend' }, h('i', { class: 'lg seated' }), 'ご来店中 ', h('i', { class: 'lg booked' }), 'ご予約の時間 ', h('i', { class: 'lg next' }), '次の予約'), editBtn),
      h('div', { class: 'fl-main' }, h('div', { class: 'fl-map' }, svg), side),
      rest.length ? h('div', null, h('div', { class: 'area-h', text: 'フロア図に置いていないテーブル' }), tiles(rest)) : '');
  }

  // ---------- フロア図の編集（設定） ----------
  // ドラッグで動かし、右下の四角で大きさを変える。右の一覧からテーブルや図形を足す
  async function openFloorEditor() {
    S.boot = await api('GET', '/bootstrap');
    const E = { floors: JSON.parse(JSON.stringify(S.boot.floors || [])), fi: 0, sel: null, tab: 'table', dirty: false };
    if (!E.floors.length) E.floors.push({ id: '', name: 'メインフロア', w: 56, h: 36, items: [] });
    const tById = () => new Map(S.boot.tables.map((t) => [t.id, t]));
    const F = () => E.floors[E.fi];
    const uid = () => 'f_' + Math.random().toString(36).slice(2, 10);
    const ov = h('div', { class: 'fe', role: 'dialog', 'aria-label': 'フロア図の編集' });
    document.body.append(ov);
    const close = async () => {
      if (E.dirty && !(await ask('保存していない変更があります', '保存せずに閉じますか？', { ok: '保存せずに閉じる', cancel: '編集に戻る' }))) return;
      document.removeEventListener('keydown', onKey);
      ov.remove();
      if (S.view === 'ledger') renderDayViews(); else if (S.view === 'settings') renderSettings().catch(fail);
    };
    const save = async () => {
      try {
        S.boot = await api('PUT', '/settings', { floors: E.floors });
        E.floors = JSON.parse(JSON.stringify(S.boot.floors)); E.dirty = false;
        if (E.sel && !F().items.some((x) => x.id === E.sel)) E.sel = null;
        toast('フロア図を保存しました'); draw();
      } catch (err) { fail(err); }
    };
    const touch = () => { E.dirty = true; };
    // 空いている場所を左上から探す
    const freeSpot = (w, hh) => {
      const f = F(), hit = (x, y) => f.items.some((it) => x < it.x + it.w + 1 && x + w + 1 > it.x && y < it.y + it.h + 2 && y + hh + 2 > it.y);
      for (let y = 1; y + hh < f.h; y++) for (let x = 1; x + w < f.w; x++) if (!hit(x, y)) return { x, y };
      return { x: 1, y: 1 };
    };
    const addTable = (t) => {
      const sz = C.tableSize(t.cap), p = freeSpot(sz.w, sz.h);
      const it = { id: uid(), kind: 'table', tableId: t.id, shape: 'rect', x: p.x, y: p.y, w: sz.w, h: sz.h };
      F().items.push(it); E.sel = it.id; touch(); draw();
    };
    const addShape = (shape) => {
      const d = SHAPES.find((x) => x[0] === shape), p = freeSpot(d[2], d[3]);
      const it = { id: uid(), kind: 'shape', shape, x: p.x, y: p.y, w: d[2], h: d[3], rot: 0, label: shape === 'text' ? '入口' : '' };
      F().items.push(it); E.sel = it.id; touch(); draw();
    };
    // まだ置いていないテーブルを、エリアごとにまとめて並べる
    const placeAll = () => {
      const f = F(), on = new Set(E.floors.flatMap((x) => x.items.filter((it) => it.kind === 'table').map((it) => it.tableId)));
      const rest = S.boot.tables.filter((t) => !on.has(t.id));
      if (!rest.length) { toast('置いていないテーブルはありません'); return; }
      for (const area of [...new Set(rest.map((t) => t.area))]) {
        const list = rest.filter((t) => t.area === area);
        if (area) {
          const p = freeSpot(Math.max(4, area.length), 1);
          f.items.push({ id: uid(), kind: 'shape', shape: 'text', x: p.x, y: p.y, w: Math.max(4, area.length), h: 1, rot: 0, label: area });
        }
        for (const t of list) addTableQuiet(t);
      }
      touch(); draw();
    };
    const addTableQuiet = (t) => { const sz = C.tableSize(t.cap), p = freeSpot(sz.w, sz.h); F().items.push({ id: uid(), kind: 'table', tableId: t.id, shape: 'rect', x: p.x, y: p.y, w: sz.w, h: sz.h }); };
    const removeSel = () => { if (!E.sel) return; F().items = F().items.filter((x) => x.id !== E.sel); E.sel = null; touch(); draw(); };
    const selItem = () => F().items.find((x) => x.id === E.sel) || null;
    const clampIt = (it) => { const f = F(); it.w = Math.max(1, Math.min(f.w, it.w)); it.h = Math.max(1, Math.min(f.h, it.h)); it.x = Math.max(0, Math.min(f.w - it.w, it.x)); it.y = Math.max(0, Math.min(f.h - it.h, it.y)); };
    const onKey = (e) => {
      if (!document.body.contains(ov) || /^(INPUT|SELECT|TEXTAREA)$/.test((e.target && e.target.tagName) || '')) return;
      const it = selItem();
      if (!it) return;
      const mv = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (mv) { e.preventDefault(); it.x += mv[0]; it.y += mv[1]; clampIt(it); touch(); draw(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeSel(); }
    };
    document.addEventListener('keydown', onKey);

    // 図の上でのドラッグ（動かす・大きさを変える）。指でもペンでもマウスでも動く
    let drag = null;
    const pt = (svg, e) => { const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; const q = p.matrixTransform(svg.getScreenCTM().inverse()); return { x: q.x / CELL, y: q.y / CELL }; };
    const itemG = (it, ts) => {
      const t = it.kind === 'table' ? ts.get(it.tableId) : null;
      const body = it.kind === 'table' ? tableBody(it, t, { fill: it.id === E.sel ? '#e8f1fd' : '#fff' }) : shapeBody(it);
      const g = fsv('g', { class: 'fe-it' + (it.id === E.sel ? ' on' : ''), transform: 'translate(' + it.x * CELL + ',' + it.y * CELL + ')', 'data-id': it.id }, body);
      if (it.id === E.sel) {
        g.append(fsv('rect', { class: 'fe-selbox', x: -3, y: -3, width: it.w * CELL + 6, height: it.h * CELL + 6, rx: 4 }));
        g.append(fsv('rect', { class: 'fe-handle', x: it.w * CELL - 7, y: it.h * CELL - 7, width: 16, height: 16, rx: 3, 'data-handle': '1' }));
      }
      return g;
    };
    const canvas = () => {
      const f = F(), ts = tById();
      const svg = floorSvg(f, 20);
      svg.classList.add('fe-svg');
      svg.append(fsv('defs', null, fsv('pattern', { id: 'fe-grid', width: CELL, height: CELL, patternUnits: 'userSpaceOnUse' }, fsv('path', { d: 'M' + CELL + ',0 L0,0 0,' + CELL, fill: 'none', stroke: '#e5e7eb', 'stroke-width': 1 }))));
      svg.append(fsv('rect', { class: 'fe-bg', width: f.w * CELL, height: f.h * CELL, fill: 'url(#fe-grid)', stroke: '#cbd5e1' }));
      for (const it of f.items) svg.append(itemG(it, ts));
      svg.addEventListener('pointerdown', (e) => {
        const g = e.target.closest('.fe-it');
        if (!g) { if (E.sel) { E.sel = null; draw(); } return; }
        const it = F().items.find((x) => x.id === g.dataset.id);
        if (!it) return;
        e.preventDefault();
        const p = pt(svg, e);
        drag = { id: it.id, mode: e.target.dataset.handle ? 'size' : 'move', sx: p.x, sy: p.y, ox: it.x, oy: it.y, ow: it.w, oh: it.h, moved: false };
        if (E.sel !== it.id) { E.sel = it.id; drawSide(); }
        svg.setPointerCapture(e.pointerId);
        redrawItem(svg, it);
      });
      svg.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const it = F().items.find((x) => x.id === drag.id);
        if (!it) return;
        const p = pt(svg, e), dx = Math.round(p.x - drag.sx), dy = Math.round(p.y - drag.sy);
        if (drag.mode === 'move') { it.x = drag.ox + dx; it.y = drag.oy + dy; } else { it.w = drag.ow + dx; it.h = drag.oh + dy; }
        clampIt(it);
        if (it.x !== drag.ox || it.y !== drag.oy || it.w !== drag.ow || it.h !== drag.oh) drag.moved = true;
        redrawItem(svg, it);
      });
      const end = () => { if (drag) { if (drag.moved) touch(); drag = null; drawSide(); } };
      svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
      return svg;
    };
    const redrawItem = (svg, it) => {
      const old = $$('.fe-it', svg).find((g) => g.dataset.id === it.id);
      const nu = itemG(it, tById());
      if (old) old.remove();
      svg.append(nu);
      // 選んだものは上に出す
      for (const g of $$('.fe-it', svg)) if (g.dataset.id !== E.sel && g.classList.contains('on')) g.replaceWith(itemG(F().items.find((x) => x.id === g.dataset.id), tById()));
    };

    const head = h('div', { class: 'fe-head' });
    const bar = h('div', { class: 'fe-bar' });
    const selBar = h('div', { class: 'fe-selbar' });
    const map = h('div', { class: 'fe-map' });
    const pal = h('div', { class: 'fe-pal' });
    ov.append(head, bar, h('div', { class: 'fe-body' }, h('div', { class: 'fe-left' }, selBar, map), pal));
    head.append(h('button', { type: 'button', class: 'link', text: '閉じる', onclick: close }), h('b', { text: 'フロア図の編集' }), h('button', { type: 'button', class: 'primary', text: '保存', onclick: save }));

    const num = (v, lo, hi, on, label) => { const el = h('input', { type: 'number', min: lo, max: hi, value: v, class: 'fe-num', 'aria-label': label }); el.addEventListener('change', () => on(Math.round(+el.value) || lo)); return el; };
    const drawBar = () => {
      const f = F();
      bar.replaceChildren(
        h('div', { class: 'seg' }, E.floors.map((x, i) => h('button', { type: 'button', class: i === E.fi ? 'on' : '', text: x.name, onclick: () => { E.fi = i; E.sel = null; draw(); } })),
          h('button', { type: 'button', text: '＋', 'aria-label': 'フロアを足す', onclick: async () => {
            if (E.floors.length >= 10) { toast('フロアは10までです', true); return; }
            const name = await ask('新しいフロアの名前', '', { input: '2階', ok: '足す' });
            if (name == null || !name.trim()) return;
            E.floors.push({ id: '', name: name.trim().slice(0, 20), w: f.w, h: f.h, items: [] }); E.fi = E.floors.length - 1; E.sel = null; touch(); draw();
          } })),
        h('button', { type: 'button', text: '名前を変える', onclick: async () => { const name = await ask('フロアの名前', '', { input: f.name, ok: '変える' }); if (name != null && name.trim()) { f.name = name.trim().slice(0, 20); touch(); draw(); } } }),
        h('label', { class: 'fe-size' }, '広さ 横', num(f.w, 10, 120, (v) => { f.w = Math.max(10, Math.min(120, v)); f.items.forEach(clampIt); touch(); draw(); }, '横のマス'), 'マス × 縦', num(f.h, 10, 120, (v) => { f.h = Math.max(10, Math.min(120, v)); f.items.forEach(clampIt); touch(); draw(); }, '縦のマス'), 'マス'),
        h('span', { class: 'sep' }),
        E.floors.length > 1 ? h('button', { type: 'button', class: 'danger-link', text: 'このフロアを消す', onclick: async () => {
          if (!(await ask('「' + f.name + '」を消しますか？', 'このフロアに置いたテーブルと図形の配置が消えます（テーブルの設定と予約は消えません）。保存するまでは元に戻せます。', { ok: '消す' }))) return;
          E.floors.splice(E.fi, 1); E.fi = 0; E.sel = null; touch(); draw();
        } }) : '');
    };
    const drawSel = () => {
      const it = selItem();
      if (!it) { selBar.replaceChildren(h('span', { class: 'muted', text: '図の上のものを押すと選べます。ドラッグで動かし、右下の青い四角で大きさを変えます。矢印キーでも動かせます。' })); return; }
      const t = it.kind === 'table' ? tById().get(it.tableId) : null;
      const kids = [h('b', { text: t ? 'テーブル ' + t.name : SHAPE_NAME[it.shape] })];
      kids.push(h('label', { class: 'fe-size' }, '横', num(it.w, 1, F().w, (v) => { it.w = v; clampIt(it); touch(); draw(); }, '横の大きさ'), '縦', num(it.h, 1, F().h, (v) => { it.h = v; clampIt(it); touch(); draw(); }, '縦の大きさ')));
      if (it.kind === 'table') {
        kids.push(h('button', { type: 'button', text: '縦横を入れかえる', onclick: () => { [it.w, it.h] = [it.h, it.w]; clampIt(it); touch(); draw(); } }));
        kids.push(h('button', { type: 'button', text: it.shape === 'round' ? '四角にする' : '丸にする', onclick: () => { it.shape = it.shape === 'round' ? 'rect' : 'round'; touch(); draw(); } }));
      } else {
        kids.push(h('button', { type: 'button', text: '回す（90°）', onclick: () => { it.rot = ((it.rot || 0) + 90) % 360; if (it.shape !== 'arch' && it.shape !== 'archO' && it.shape !== 'tri') { [it.w, it.h] = [it.h, it.w]; it.rot = 0; clampIt(it); } touch(); draw(); } }));
        const lab = h('input', { value: it.label || '', maxlength: 20, placeholder: '文字（なくてもよい）', class: 'fe-label', 'aria-label': '図形の文字' });
        lab.addEventListener('change', () => { it.label = lab.value.trim().slice(0, 20); touch(); draw(); });
        kids.push(lab);
      }
      kids.push(h('button', { type: 'button', text: '複製', onclick: () => {
        if (it.kind === 'table') { toast('テーブルは1つのフロアに1回だけ置けます', true); return; }
        const c = { ...it, id: uid(), x: it.x + 1, y: it.y + 1 }; clampIt(c); F().items.push(c); E.sel = c.id; touch(); draw();
      } }), h('button', { type: 'button', class: 'danger-link', text: '図から外す', onclick: removeSel }));
      selBar.replaceChildren(...kids);
    };
    const drawPal = () => {
      const f = F(), here = new Set(f.items.filter((x) => x.kind === 'table').map((x) => x.tableId));
      const elsewhere = new Map();
      E.floors.forEach((x, i) => { if (i !== E.fi) for (const it of x.items) if (it.kind === 'table') elsewhere.set(it.tableId, x.name); });
      const tabsEl = h('div', { class: 'seg fe-tabs' }, h('button', { type: 'button', class: E.tab === 'table' ? 'on' : '', text: 'テーブル', onclick: () => { E.tab = 'table'; drawPal(); } }), h('button', { type: 'button', class: E.tab === 'design' ? 'on' : '', text: 'デザイン', onclick: () => { E.tab = 'design'; drawPal(); } }));
      let list;
      if (E.tab === 'table') {
        list = [h('button', { type: 'button', class: 'fe-all', text: '置いていないテーブルをまとめて並べる', onclick: placeAll }),
          h('p', { class: 'hint', text: '押すと図に足します。テーブルを増やす・名前を変えるのは、設定の「テーブル」でできます。' }),
          ...S.boot.tables.map((t) => {
            const on = here.has(t.id), other = elsewhere.get(t.id);
            return h('button', { type: 'button', class: 'fe-pi' + (on ? ' placed' : ''), onclick: () => { if (on) { E.sel = f.items.find((x) => x.tableId === t.id).id; draw(); } else addTable(t); } },
              h('span', { class: 'fe-pn', text: t.name }), h('span', { class: 'muted', text: capText(t) + (t.area ? '・' + t.area : '') }), h('span', { class: 'fe-ps', text: on ? '配置済み' : other ? other + 'に配置' : '＋ 置く' }));
          })];
      } else {
        list = SHAPES.map(([k, name, w, hh]) => {
          const icon = fsv('svg', { viewBox: '-2 -2 ' + (w * CELL + 4) + ' ' + (hh * CELL + 4), class: 'fe-icon' }, shapeBody({ shape: k, w, h: hh, rot: 0, label: k === 'text' ? '文字' : '' }));
          return h('button', { type: 'button', class: 'fe-pi', onclick: () => addShape(k) }, icon, h('span', { class: 'fe-pn', text: name }));
        });
      }
      pal.replaceChildren(tabsEl, h('div', { class: 'fe-list' }, list));
    };
    const drawSide = () => { drawSel(); drawPal(); };
    const draw = () => { drawBar(); drawSide(); map.replaceChildren(canvas()); };
    draw();
  }

  // ---------- 右側の入力欄（新規予約・変更・詳細） ----------
  let P = null; // { step: 'form'|'confirm'|'detail', r, f }
  $('#pn-close').addEventListener('click', () => closePanel());
  function closePanel(silent) {
    P = null;
    $('#panel').hidden = true;
    if (!silent && S.view === 'ledger') renderDayViews();
  }
  function timeOptions(sel) {
    const st = S.boot.settings, out = [];
    const a = Math.max(0, Math.floor(toMin(st.open) / 60) * 60 - 120), b = Math.min(30 * 60 - 15, Math.ceil(toMin(st.close) / 60) * 60 + 180);
    for (let m = a; m <= b; m += 15) out.push(toTime(m));
    if (sel && !out.includes(sel)) out.push(sel), out.sort();
    return out;
  }
  function blankForm(p) {
    const st = S.boot.settings;
    const start = p.time || (S.date === S.today ? toTime(Math.max(toMin(st.open), Math.ceil((new Date().getHours() * 60 + new Date().getMinutes()) / 15) * 15)) : '18:00');
    return {
      date: p.date || S.date, start, end: toTime(Math.min(toMin(start) + C.slotAt(st, p.date || S.date, start).stay, 30 * 60 - 15)), timeLimit: false, resetMin: C.slotAt(st, p.date || S.date, start).reset,
      adultsMin: '', adults: '', kidsMin: 0, kids: 0, tableIds: p.tableIds || [],
      phone: '', phone2: '', lastKana: '', firstKana: '', lastName: '', firstName: '', company: '',
      courses: [{ courseId: '', count: '' }], memo: '', tags: [], free: '', source: '電話', staff: '', customer: null, hits: [],
    };
  }
  function formFrom(r) {
    const c = r.customer || {};
    return {
      date: r.date, start: r.time, end: toTime(toMin(r.time) + r.stayMin), timeLimit: r.timeLimit, resetMin: r.resetMin || 0,
      adultsMin: r.adultsMin, adults: r.adults, kidsMin: r.kidsMin, kids: r.kids, tableIds: [...r.tableIds],
      phone: c.phone || '', phone2: c.phone2 || '', lastKana: c.lastKana || '', firstKana: c.firstKana || '', lastName: c.lastName || '', firstName: c.firstName || '', company: c.company || '',
      courses: r.courses.length ? r.courses.map((x) => ({ ...x })) : [{ courseId: '', count: '' }], memo: r.memo, tags: [...r.tags], free: r.free || '', source: r.channel || r.source || '', staff: r.staff || '',
      customer: r.customer || null, hits: [],
    };
  }
  function openForm(r, preset) {
    if (S.view !== 'ledger') show('ledger');
    P = { step: 'form', r: r || null, f: r ? formFrom(r) : blankForm(preset || {}) };
    if (P.f.date !== S.date) { S.date = P.f.date; loadDay().catch(fail); }
    $('#panel').hidden = false;
    renderPanel();
    S.lmode = 'time';
    renderDayViews();
  }
  function openReservation(r) {
    if (S.view !== 'ledger') { S.date = r.date; show('ledger'); }
    else if (r.date !== S.date) { S.date = r.date; loadDay().catch(fail); }
    P = { step: 'detail', r, f: null };
    $('#panel').hidden = false;
    renderPanel();
    if (S.lmode === 'time') renderTime();
  }

  function renderPanel() {
    if (!P) return;
    const body = $('#pn-body'), foot = $('#pn-foot');
    body.replaceChildren(); foot.replaceChildren();
    $('#pn-title').textContent = jpDate(P.f ? P.f.date : P.r.date);
    if (P.step === 'detail') return panelDetail(body, foot);
    if (P.step === 'confirm') return panelConfirm(body, foot);
    return panelForm(body, foot);
  }

  // キーボードの「次へ」で次の欄へ移る（キーボードを閉じずに続けて入力できる）
  function nextOnEnter(box) {
    const fields = () => $$('input:not([type=checkbox]):not([type=hidden]), textarea', box).filter((x) => !x.disabled && x.offsetParent !== null);
    for (const el of $$('input', box)) {
      if (el.type === 'checkbox') continue;
      el.setAttribute('enterkeyhint', 'next');
      if (el.type === 'text') { el.setAttribute('lang', 'ja'); el.setAttribute('autocapitalize', 'off'); }
    }
    if (box.dataset.nextOnEnter) return; // 何度作り直しても、押した時の動きは1つだけ
    box.dataset.nextOnEnter = '1';
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.target.tagName !== 'INPUT' || e.target.type === 'checkbox') return;
      const list = fields(), i = list.indexOf(e.target);
      if (i < 0) return;
      e.preventDefault();
      if (list[i + 1]) list[i + 1].focus(); else e.target.blur();
    });
  }
  function fld(label, ...kids) { return h('div', { class: 'fld' }, label ? h('span', { class: 'fl', text: label }) : null, ...kids); }
  function panelForm(body, foot) {
    const f = P.f;
    const bind = (k, el, num) => { el.value = f[k] == null ? '' : f[k]; el.addEventListener('input', () => { f[k] = num ? (el.value === '' ? '' : +el.value) : el.value; }); return el; };
    const sel = (k, opts, onch) => { const el = h('select', null, opts.map(([v, t]) => h('option', { value: v, text: t }))); el.value = f[k]; el.addEventListener('change', () => { f[k] = el.value; if (onch) onch(); }); return el; };
    const reTime = () => { renderTime(); renderPanel(); };
    const startSel = sel('start', timeOptions(f.start).map((t) => [t, t]), () => {
      const slot = C.slotAt(S.boot.settings, f.date, f.start);
      // 新しい予約は、ランチ・ディナーの滞在時間とリセットタイムに合わせる（手で変えた後は変えない）
      if (!P.r && !f.endTouched) f.end = toTime(Math.min(toMin(f.start) + slot.stay, 30 * 60 - 15));
      else if (toMin(f.end) <= toMin(f.start)) f.end = toTime(Math.min(toMin(f.start) + slot.stay, 30 * 60 - 15));
      if (!P.r && !f.resetTouched) f.resetMin = slot.reset;
      reTime();
    });
    const endSel = sel('end', timeOptions(f.end).map((t) => [t, t]), () => { f.endTouched = true; reTime(); });
    const tl = h('input', { type: 'checkbox', checked: f.timeLimit, onchange: (e) => { f.timeLimit = e.target.checked; } });
    const reset = sel('resetMin', [...new Set([0, 5, 10, 15, 20, 30, 45, 60, +f.resetMin || 0])].sort((a, b) => a - b).map((m) => [m, m + '分']), () => { f.resetTouched = true; reTime(); });
    reset.value = String(f.resetMin);
    // 人数を変えた時は、入力欄全体を作り直さない（作り直すと、次に押した欄のキーボードが閉じてしまう）
    const numEls = {};
    const num = (k, ph) => {
      const el = numEls[k] = bind(k, h('input', { type: 'number', min: 0, max: 300, inputmode: 'numeric', enterkeyhint: 'next', placeholder: ph || '' }), true);
      el.addEventListener('change', () => {
        if (k === 'adults' && (f.adultsMin === '' || f.adultsMin > f.adults)) { f.adultsMin = f.adults; numEls.adultsMin.value = f.adultsMin; }
        if (k === 'kids' && (f.kidsMin === '' || f.kidsMin > f.kids)) { f.kidsMin = f.kids; numEls.kidsMin.value = f.kidsMin; }
        renderTime(); drawTables();
      });
      return el;
    };
    const tblSec = h('div');
    const drawTables = () => {
      const n = (+f.adults || 0) + (+f.kids || 0);
      tblSec.replaceChildren(fld('テーブル', f.tableIds.length ? h('div', { text: (f.tableIds.map((id) => { const t = S.boot.tables.find((x) => x.id === id); return t ? smokeIcon(t) + ' ' + t.name : ''; }).join(', ')) })
        : h('div', { class: 'red', text: '席を選択してください（左の表で、テーブルの枠を押します）' }),
        wide() ? null : tablePicker(),
        h('button', { class: 'addlink', text: '空いているテーブルを自動で選ぶ', onclick: autoPick }), n ? null : h('div', { class: 'red', text: '人数を入れると、定員に合うテーブルが分かります' })));
    };
    drawTables();
    body.append(h('div', { class: 'pn-sec', text: P.r ? '予約の変更' : '基本情報' }),
      fld('時間', h('div', { class: 'pair' }, startSel, h('span', { text: '-' }), endSel), h('label', { class: 'chk' }, tl, '時間制限あり')),
      fld('リセットタイム', reset),
      h('hr', { class: 'thin' }),
      fld('大人', h('div', { class: 'pair' }, num('adultsMin', '最小'), h('span', { text: '-' }), num('adults', '最大'))),
      fld('お子様', h('div', { class: 'pair' }, num('kidsMin'), h('span', { text: '-' }), num('kids')), h('span', { class: 'hint', text: '(お席が必要なお子様)' })),
      h('hr', { class: 'thin' }),
      tblSec);
    // 携帯番号・お名前
    const ph1 = bind('phone', h('input', { type: 'tel', inputmode: 'tel', placeholder: '携帯番号1 (ウォークインは0000)' }));
    ph1.addEventListener('input', () => { if (String(f.phone).replace(/\D/g, '').length >= 4 && !f.customer) findCust(f.phone); });
    const ph2 = bind('phone2', h('input', { type: 'tel', inputmode: 'tel', placeholder: '携帯番号2' }));
    const nameMissing = !String(f.phone).replace(/\D/g, '') && !f.lastName && !f.firstName && !f.lastKana && !f.firstKana && !f.customer;
    body.append(h('hr', { class: 'thin' }),
      fld('携帯番号', h('div', { class: 'with-btn' }, ph1, h('button', { class: 'circle-btn', text: '⌕', 'aria-label': '電話番号で探す', onclick: () => findCust(f.phone) })), h('div', { class: 'with-btn' }, ph2, h('span'))),
      fld('お名前', h('div', { class: 'with-btn' }, h('div', { class: 'two' }, bind('lastKana', h('input', { placeholder: 'せい' })), bind('firstKana', h('input', { placeholder: 'めい' }))),
        h('button', { class: 'circle-btn', text: '⌕', 'aria-label': 'お名前で探す', onclick: () => findCust((f.lastKana + f.firstKana) || (f.lastName + f.firstName)) })),
        h('div', { class: 'two' }, bind('lastName', h('input', { placeholder: '姓' })), bind('firstName', h('input', { placeholder: '名' })))),
      h('div', { class: 'hits', id: 'pn-hits' }),
      nameMissing ? h('div', { class: 'red', text: '携帯番号かお名前を入力してください' }) : ''); // append に null を渡すと「null」と出るので空の文字にする
    renderHits();
    // 詳細情報
    const courseRows = h('div');
    f.courses.forEach((x, i) => {
      const cs = h('select', null, h('option', { value: '', text: '' }), S.boot.courses.map((k) => h('option', { value: k.id, text: k.name + (k.price ? '（' + yen(k.price) + '）' : '') })));
      cs.value = x.courseId; cs.addEventListener('change', () => { x.courseId = cs.value; });
      const cn = h('input', { type: 'number', min: 0, max: 300, value: x.count, placeholder: '', oninput: (e) => { x.count = e.target.value === '' ? '' : +e.target.value; } });
      courseRows.append(h('div', { class: 'with-btn', style: 'grid-template-columns:1fr 64px auto;margin-bottom:6px' }, cs, cn, h('span', { text: '名' })));
    });
    const tagBox = h('div', { class: 'chips' }, S.boot.resTags.map((g) => h('button', { type: 'button', class: f.tags.includes(g) ? 'on' : '', text: g, onclick: () => { f.tags = f.tags.includes(g) ? f.tags.filter((x) => x !== g) : [...f.tags, g]; renderPanel(); } })));
    body.append(h('hr', { class: 'thin' }), h('div', { class: 'pn-sec', text: '詳細情報' }),
      fld('会社名', bind('company', h('input'))),
      fld('コース', courseRows, S.boot.courses.length ? h('button', { class: 'addlink', text: '⊕ コースを追加', onclick: () => { f.courses.push({ courseId: '', count: '' }); renderPanel(); } }) : h('div', { class: 'hint', text: 'コースは「設定」で登録します' })),
      fld('メモ', bind('memo', h('textarea', { rows: 3 }))),
      fld('予約タグ', tagBox),
      S.boot.free.options.length ? fld(S.boot.free.label, sel('free', [['', ''], ...S.boot.free.options.map((o) => [o, o])])) : null,
      fld('予約経路', sel('source', [['', ''], ...[...new Set([...S.boot.sources, ...(S.boot.channels || []), f.source].filter(Boolean))].map((s) => [s, s])])));
    nextOnEnter(body);
    // 下のボタン
    foot.append(h('div', { class: 'err', id: 'pn-err' }), h('div', { class: 'row2' }, h('button', { class: 'primary-line', text: '予約内容を確認', onclick: toConfirm })));
  }
  // 狭い画面（iPhone・縦のiPad）では入力欄が表を隠すので、入力欄の中でテーブルを選べるようにする
  function tablePicker() {
    const f = P.f, st = toMin(f.start), en = toMin(f.end), n = (+f.adults || 0) + (+f.kids || 0);
    return h('div', { class: 'tchips' }, S.boot.tables.map((t) => {
      const on = f.tableIds.includes(t.id);
      const busy = S.day.some((r) => ACTIVE.has(r.status) && r.id !== (P.r && P.r.id) && r.tableIds.includes(t.id) && st < toMin(r.time) + r.stayMin + (r.resetMin || 0) && toMin(r.time) < en + (+f.resetMin || 0));
      const unfit = n && (n > t.cap || n < (t.min || 1));
      return h('button', { type: 'button', class: (on ? 'on' : '') + (busy ? ' busy' : '') + (unfit ? ' unfit' : ''), title: busy ? 'この時間は別の予約があります' : '',
        text: t.name + ' ' + capText(t), onclick: () => { f.tableIds = on ? f.tableIds.filter((x) => x !== t.id) : [...f.tableIds, t.id]; renderPanel(); renderTime(); } });
    }));
  }
  async function autoPick() {
    const f = P.f, n = (+f.adults || 0) + (+f.kids || 0);
    if (!n) return toast('先に人数を入れてください', true);
    try {
      const a = await api('GET', '/availability?' + qs({ date: f.date, time: f.start, stayMin: toMin(f.end) - toMin(f.start), guests: n, exclude: P.r && P.r.id, resetMin: f.resetMin }));
      if (!a.suggest) return toast('人数に合う空きテーブルがありません', true);
      f.tableIds = [a.suggest]; renderTime(); renderPanel();
    } catch (e) { fail(e); }
  }
  let findTimer;
  function findCust(q) {
    clearTimeout(findTimer);
    findTimer = setTimeout(async () => {
      if (!P || !P.f) return;
      q = String(q || '').trim();
      if (q.replace(/\D/g, '') === C.WALKIN) { P.f.hits = []; renderHits(); return; }
      P.f.hits = q.length >= 2 ? (await api('GET', '/customers?limit=5&q=' + encodeURIComponent(q))).customers : [];
      renderHits();
    }, 200);
  }
  function renderHits() {
    const box = $('#pn-hits'); if (!box || !P || !P.f) return;
    const f = P.f; box.replaceChildren();
    if (String(f.phone).replace(/\D/g, '') === C.WALKIN) box.append(h('div', { class: 'hint', text: 'ウォークイン（お名前を入れなければ、お客様は登録しません）' }));
    if (f.customer) {
      box.append(custCard(f.customer, true, h('button', { text: '別の方にする', onclick: () => { f.customer = null; renderPanel(); } })));
      return;
    }
    for (const c of f.hits) {
      box.append(custCard(c, false, h('button', { class: 'blue', text: 'この方', onclick: () => { Object.assign(f, { customer: c, phone: c.phone, phone2: c.phone2, lastName: c.lastName, firstName: c.firstName, lastKana: c.lastKana, firstKana: c.firstKana, company: c.company }); f.hits = []; renderPanel(); } })));
    }
  }
  // トレタの「ご予約履歴」を、新しい順に「何回目・日時・店名・状態」で並べる
  // トレタの「ご予約履歴」の表。行を押すと、その日の予約の中身（人数・テーブル・コース・メモなど）を下に開く。
  // 中身は、トレタの予約を取り込んだ予約（この台帳の予約）から出す
  function toretaHistory(im, history, c) {
    const day = im.day || (im.at || '').slice(0, 10);
    const rows = im.hist.slice().reverse();
    const visited = rows.filter((e) => !e.x && e.d <= day).length;
    let n = im.visits; // いちばん新しい来店が「来店回数」回目。履歴が一部だけの時も、新しいほうから数える
    const used = new Set();
    const findRes = (e) => {
      const same = (history || []).filter((r) => r.date === e.d && !used.has(r.id));
      const r = same.find((x) => e.t && x.time === e.t) || same[0] || null;
      if (r) used.add(r.id);
      return r;
    };
    const detail = (e, r, st) => {
      if (!r) {
        return h('div', { class: 'th-detail' },
          h('div', { text: dShort(e.d + (e.t ? ' ' + e.t : '')) + '　' + (e.s || im.shop || '') + '　' + st }),
          h('p', { class: 'hint', text: 'この日の予約の中身（人数・テーブル・コース・メモなど）は、まだ台帳に入っていません。トレタの予約のExcelを「過去の予約も取り込む」に印を付けて取り込むと、ここに出ます。' }));
      }
      const line = (label, v) => (v ? h('div', { class: 'th-l' }, h('span', { class: 'muted', text: label }), h('span', { text: v })) : null);
      return h('div', { class: 'th-detail' },
        line('日時', dShort(r.date + ' ' + r.time) + '〜' + toTime(toMin(r.time) + r.stayMin)),
        line('人数', guestsText(r)),
        line('テーブル', tableNames(r.tableIds) || 'ウェイティング（席なし）'),
        line('コース', courseList(r, (n, k) => n + (k ? ' ×' + k : '')).join('、')),
        line('予約経路', r.channel || r.source),
        line('予約タグ', r.tags.join('・')),
        line('担当者', r.staff),
        line('状態', STATUS[r.status] || st),
        r.memo ? h('div', { class: 'th-l' }, h('span', { class: 'muted', text: 'メモ' }), h('span', { class: 'th-memo', text: r.memo })) : null,
        h('div', { class: 'actions' }, h('button', { type: 'button', text: 'この予約を開く', onclick: () => openReservation({ ...r, customer: c, flags: r.flags || [] }) })));
    };
    const out = rows.flatMap((e) => {
      let no = '', st = 'ご来店', cls = '';
      if (e.x === 'cancel') { st = '取消'; cls = 'muted'; }
      else if (e.x === 'noshow') { st = 'No Show'; cls = 'err'; }
      else if (e.d > day) { st = '予定（取り込んだ時点）'; cls = 'muted'; }
      else { no = n + '回目'; n--; }
      const r = findRes(e);
      const more = h('tr', { class: 'th-more', hidden: true }, h('td', { colspan: 4 }));
      const row = h('tr', { class: 'click ' + cls, title: '押すと詳しく出ます', onclick: () => {
        if (more.hidden) more.firstChild.replaceChildren(detail(e, r, st));
        more.hidden = !more.hidden;
        row.classList.toggle('open', !more.hidden);
      } }, h('td', { text: no }), h('td', null, dShort(e.d + (e.t ? ' ' + e.t : '')), r ? h('span', { class: 'th-dot', title: '中身あり', text: ' ●' }) : ''), h('td', { text: e.s || im.shop || '' }), h('td', { text: st + ' ›' }));
      return [row, more];
    });
    return h('div', null,
      h('p', { text: 'ご予約履歴 ' + im.hist.length + '件（うちご来店 ' + visited + '件）' + (visited < im.visits ? '。履歴に載っていない古い来店が ' + (im.visits - visited) + '回あります' : '') }),
      h('p', { class: 'hint', text: '行を押すと、その日の人数・テーブル・コース・メモなどが出ます（●は中身が台帳に入っている日）。' }),
      h('div', { class: 'table-wrap', style: 'max-height:420px;overflow:auto' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['回目', 'ご来店日時', '店名', '状態'].map((x) => h('th', { text: x })))),
        h('tbody', null, out))));
  }
  // 電話の時にすぐ話せるよう、お客様の来店の様子をまとめて出す
  // 日付（時刻つきでもよい：「2025-06-14 18:00」）を短く出す。今年なら年を省く
  function dShort(d) {
    if (!d) return '';
    const day = d.slice(0, 10), t = d.slice(11, 16);
    return (day.slice(0, 4) === S.today.slice(0, 4) ? mdw(day) : day.slice(0, 4) + '年' + mdw(day)) + (t ? ' ' + t : '');
  }
  function custCard(c, linked, btn) {
    const nth = c.visits + 1;
    const line = (label, text, cls) => (text ? h('div', { class: 'cc-line' + (cls ? ' ' + cls : '') }, h('span', { class: 'cc-l', text: label }), h('span', { text })) : null);
    const rc = c.recent || [];
    const lastAt = rc[0] && rc[0].slice(0, 10) === c.last ? rc[0] : c.last; // 前回は時刻まで出す
    const recent = rc.filter((d) => d !== lastAt).slice(0, 3).map(dShort).join('・');
    const caution = c.tags.some((t) => t === '要注意');
    return h('div', { class: 'hit cc' + (linked ? ' linked' : '') },
      h('div', { class: 'cc-head' }, h('b', { class: 'cc-name', text: sama(c) }),
        isVip(c) ? h('span', { class: 'badge vip', text: 'VIP' }) : null, caution ? h('span', { class: 'badge warn', text: '要注意' }) : null,
        h('span', { class: 'cc-nth', text: c.visits ? '今回で' + nth + '回目のご来店' : 'はじめてのご来店' }), h('span', { class: 'sep' }), btn),
      !linked && c.phone ? line('電話', c.phone + (c.phone2 ? ' / ' + c.phone2 : '')) : null,
      line('前回', lastAt ? dShort(lastAt) : ''), line('その前', recent), line('初来店', c.first ? dShort(c.first) + (c.firstBefore ? 'より前' : '') : ''),
      line('次の予約', c.next ? dShort(c.next) : ''),
      line('アレルギー', c.allergy, 'err'), line('好き', c.likes), line('苦手', c.dislikes), line('記念日', [c.birthday ? '誕生日 ' + c.birthday : '', c.anniv, c.anniv2].filter(Boolean).join('・')),
      line('メモ', c.memo ? (c.memo.length > 80 ? c.memo.slice(0, 80) + '…' : c.memo) : ''),
      c.cancels || c.noshows ? line('注意', '予約取消 ' + c.cancels + '回・No Show ' + c.noshows + '回', 'err') : null);
  }
  // つないだお客様と違うお名前が入っているか（空だった欄を埋めただけの時は、変わったとみなさない）
  function nameChanged(f) {
    const c = f.customer; if (!c) return false;
    const j = (a, b) => C.normText((a || '') + (b || ''));
    const k1 = j(c.lastName, c.firstName), k2 = j(f.lastName, f.firstName), y1 = j(c.lastKana, c.firstKana), y2 = j(f.lastKana, f.firstKana);
    if (k1 && k2) return k1 !== k2;
    return !!(y1 && y2 && y1 !== y2);
  }
  function formBody() {
    const f = P.f;
    return {
      date: f.date, time: f.start, endTime: f.end, timeLimit: f.timeLimit, resetMin: +f.resetMin || 0,
      adults: f.adults === '' ? 0 : +f.adults, adultsMin: f.adultsMin === '' ? '' : +f.adultsMin, kids: +f.kids || 0, kidsMin: f.kidsMin === '' ? '' : +f.kidsMin,
      tableIds: f.tableIds, courses: f.courses.filter((x) => x.courseId), memo: f.memo, tags: f.tags, free: f.free, source: S.boot.sources.includes(f.source) ? f.source : '', channel: S.boot.sources.includes(f.source) ? '' : f.source, staff: f.staff,
      status: P.r ? P.r.status : 'booked',
      // 別の方に替わった時はつなぎ直す（前の方の登録は書き換えない）
      customerId: f.customer && !(nameChanged(f) && f.nameAs === 'other') ? f.customer.id : null,
      customer: { phone: f.phone, phone2: f.phone2, lastName: f.lastName, firstName: f.firstName, lastKana: f.lastKana, firstKana: f.firstKana, company: f.company },
    };
  }
  function toConfirm() {
    const f = P.f, err = $('#pn-err');
    const n = (+f.adults || 0) + (+f.kids || 0);
    if (!n) { err.textContent = '人数を入力してください'; return; }
    if (toMin(f.end) <= toMin(f.start)) { err.textContent = '時間を確かめてください（終わりが始まりより前です）'; return; }
    if (!String(f.phone).replace(/\D/g, '') && !f.lastName && !f.firstName && !f.lastKana && !f.firstKana && !f.customer) { err.textContent = '携帯番号かお名前を入力してください（ウォークインは0000）'; return; }
    P.step = 'confirm'; renderPanel(); renderTime();
  }
  function panelConfirm(body, foot) {
    const f = P.f, b = formBody();
    const renamed = nameChanged(f);
    const who = f.customer && !renamed ? sama(f.customer) : ([f.lastName, f.firstName].filter(Boolean).join(' ') || [f.lastKana, f.firstKana].filter(Boolean).join(' ') || (String(f.phone).replace(/\D/g, '') === C.WALKIN ? 'ウォークイン' : 'お名前なし')) + (f.lastName || f.firstName || f.lastKana || f.firstKana ? ' 様' : '');
    const ln = (ic, ...t) => h('div', { class: 'ln' }, h('i', { text: ic }), h('div', null, ...t));
    body.append(h('div', { class: 'dl' },
      ln('⏰', f.start + ' - ' + f.end + (f.timeLimit ? '（時間制限あり）' : '') + (+f.resetMin ? '　リセット' + f.resetMin + '分' : '')),
      ln('👤', guestsText({ guests: b.adults + b.kids, guestsMin: (b.adultsMin === '' ? b.adults : b.adultsMin) + (b.kidsMin === '' ? b.kids : b.kidsMin) }) + (b.kids ? '（お子様' + b.kids + '名）' : '')),
      ln('▢', tableNames(f.tableIds) || 'ウェイティング（テーブル未定）'),
      h('hr'), ln('☺', who), f.phone ? ln('☎', f.phone + (f.phone2 ? ' / ' + f.phone2 : '')) : null, f.company ? ln('🏢', f.company) : null,
      h('hr'), b.courses.length ? ln('🍽', b.courses.map((x) => courseName(x.courseId) + ' ' + (x.count === '' ? b.adults + b.kids : x.count) + '名').join(', ')) : null,
      f.tags.length ? ln('🏷', f.tags.join(', ')) : null, f.memo ? ln('📝', f.memo) : null, f.free ? ln('◇', S.boot.free.label + '：' + f.free) : null, f.source ? ln('☏', '予約経路：' + f.source) : null));
    const staffSel = h('select', null, h('option', { value: '', text: '(担当者を選んでください)' }), S.boot.staff.map((s) => h('option', { value: s, text: s })),
      f.staff && f.staff !== 'その他' && !S.boot.staff.includes(f.staff) ? h('option', { value: f.staff, text: f.staff }) : null, // 設定にない名前（トレタから取り込んだ担当者など）も、そのまま見せる
      h('option', { value: 'その他', text: 'その他' }));
    staffSel.value = f.staff || '';
    const ready = () => !!f.staff && (!renamed || !!f.nameAs);
    const ok = h('button', { class: 'blue', text: '確定', disabled: !ready(), onclick: confirmSave });
    staffSel.addEventListener('change', () => { f.staff = staffSel.value; ok.disabled = !ready(); });
    if (renamed) {
      const pick = (v, t, sub) => h('label', { class: 'chk' }, h('input', { type: 'radio', name: 'name-as', value: v, checked: f.nameAs === v, onchange: () => { f.nameAs = v; ok.disabled = !ready(); } }), h('span', null, t, h('div', { class: 'hint', text: sub })));
      const samePhone = C.normPhone(f.phone) && C.normPhone(f.phone) === C.normPhone(f.customer.phone);
      body.append(h('div', { class: 'name-as' }, h('b', { text: 'お名前が「' + sama(f.customer) + '」から変わっています。どちらですか？' }),
        pick('other', '別の方に替わった（幹事さんの交代など）', 'この予約だけを新しい方につなぎます。前の方の登録と過去の来店は、そのまま残ります。' + (samePhone ? '携帯番号が前の方と同じです。新しい方の番号が分かれば「戻る」で直してください。' : '')),
        pick('same', '同じ方のお名前を書き直しただけ', 'お客様の登録のお名前も直ります（過去の来店の表示も変わります）。')));
    }
    foot.append(fld('担当者', staffSel), S.boot.staff.length ? '' : h('p', { class: 'hint', text: '担当者の名前は「設定」の「お店・テーブル・コース」で足せます。' }), h('div', { class: 'row2' }, h('button', { class: 'primary-line', text: '戻る', onclick: () => { P.step = 'form'; renderPanel(); renderTime(); } }), ok));
  }
  async function confirmSave() {
    try {
      const body = formBody();
      const r = await saveChecked(body, P.r && P.r.id, { hoursCheck: true });
      if (!r) return;
      const saved = r.reservation;
      toast(P.r ? '予約を変更しました' : '予約を登録しました（#' + saved.no + '）');
      S.date = saved.date;
      P = { step: 'detail', r: saved, f: null };
      await loadDay();
      const fresh = S.day.find((x) => x.id === saved.id);
      if (fresh) P.r = fresh;
      renderPanel();
    } catch (e) { fail(e); }
  }
  function panelDetail(body, foot) {
    const r = P.r, c = r.customer;
    const ln = (ic, ...t) => h('div', { class: 'ln' }, h('i', { text: ic }), h('div', null, ...t));
    body.append(h('div', { class: 'dl' },
      h('div', { class: 'muted', text: '予約番号 #' + r.no }),
      ln('⏰', r.time + ' - ' + toTime(toMin(r.time) + r.stayMin) + (r.timeLimit ? '（時間制限あり）' : '')),
      ln('👤', guestsText(r) + (r.kids ? '（お子様' + (r.kidsMin !== r.kids ? r.kidsMin + '-' : '') + r.kids + '名）' : '')),
      ln('▢', r.tableIds.length ? r.tableIds.map((id) => { const t = S.boot.tables.find((x) => x.id === id); return t ? smokeIcon(t) + ' ' + t.name : ''; }).join(', ') : 'ウェイティング'),
      h('hr'), ln('☺', h('b', { text: sama(c) }), c ? h('span', { class: 'vbadge', text: c.visits }) : null, isVip(c) ? h('span', { class: 'badge vip', text: 'VIP' }) : null),
      c && c.phone ? ln('☎', c.phone + (c.phone2 ? ' / ' + c.phone2 : '')) : null, c && c.company ? ln('🏢', c.company) : null,
      c && c.allergy ? ln('⚠', h('span', { class: 'err', text: c.allergy })) : null,
      h('hr'), r.tags.length ? ln('🏷', r.tags.join(', ')) : null,
      courseList(r).length ? ln('🍽', courseList(r, (n, k) => n + ' ' + k + '名').join(', ')) : null,
      r.memo ? ln('📝', r.memo) : null, r.free ? ln('◇', S.boot.free.label + '：' + r.free) : null, r.source || r.channel ? ln('☏', '予約経路：' + (r.channel || r.source)) : null,
      r.staff ? ln('✎', '担当者：' + r.staff) : null,
      r.flags.length ? ln('!', r.flags.map((f) => h('span', { class: 'badge flag f2', text: f }))) : null));
    const stRow = h('div', { class: 'st-row' });
    for (const [s, label] of [['booked', '予約'], ['seated', '来店'], ['left', '退店'], ['cancel', '予約取消'], ['noshow', 'No Show']]) {
      stRow.append(h('button', { class: r.status === s ? 'on' : '', text: label, onclick: async () => {
        if (r.status === s) return;
        if ((s === 'cancel' || s === 'noshow') && !(await ask(label + 'にします', sama(c) + '\n' + r.time + ' ' + guestsText(r) + '\nこの予約を「' + label + '」にしてよろしいですか？'))) return;
        try { const x = await api('PUT', '/reservations/' + r.id + '/status', { status: s }); P.r = x.reservation; toast(label + 'にしました'); await loadDay(); P.r = S.day.find((y) => y.id === r.id) || x.reservation; renderPanel(); } catch (e) { fail(e); }
      } }));
    }
    body.append(stRow, historyBox(r));
    foot.append(h('div', { class: 'row2' },
      h('button', { class: 'danger', text: '削除', onclick: async () => {
        if (!(await ask('予約を削除します', '#' + r.no + ' ' + r.date + ' ' + r.time + ' の予約を削除します。元に戻せません。\nキャンセルの記録を残したい時は「予約取消」を押してください。', { ok: '削除する' }))) return;
        try { await api('DELETE', '/reservations/' + r.id); toast('削除しました'); closePanel(); loadDay().catch(fail); } catch (e) { fail(e); }
      } }),
      h('button', { class: 'primary-line', text: '変更', onclick: () => openForm(r) })));
  }

  // ---------- 予約を検索 ----------
  $('#s-go').addEventListener('click', () => doSearch().catch(fail));
  $('#s-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch().catch(fail); });
  async function renderSearch() { $('#s-q').focus(); if ($('#s-q').value) await doSearch(); }
  async function doSearch() {
    const q = $('#s-q').value.trim();
    const wrap = $('#s-wrap');
    if (!q) { wrap.hidden = true; return; }
    const r = await api('GET', '/search?q=' + encodeURIComponent(q));
    const t = $('#s-table'); t.replaceChildren();
    t.append(h('thead', null, h('tr', null, ['来店日時', 'ご予約者', '人数', 'テーブル', '予約タグ'].map((x) => h('th', { text: x })))));
    const tb = h('tbody');
    for (const x of r.reservations) tb.append(h('tr', { class: 'click', onclick: () => openReservation(x) },
      h('td', { text: jpDate(x.date).replace(/^\d+年/, (y) => y) + ' ' + x.time }), h('td', null, h('b', { class: 'who', text: sama(x.customer) }), x.status !== 'booked' ? h('span', { class: 'pill ' + x.status, text: STATUS[x.status] }) : null),
      h('td', { text: guestsText(x) }), h('td', { text: tableNames(x.tableIds) || 'ウェイティング' }), h('td', null, x.tags.map((g) => h('div', { class: 'badge tag', text: '🏷 ' + g })))));
    if (!r.reservations.length) tb.append(h('tr', null, h('td', { colspan: 5, class: 'muted', text: '見つかりませんでした' })));
    t.append(tb); wrap.hidden = false;
  }

  // ---------- 顧客台帳 ----------
  $$('#c-tabs button').forEach((b) => b.addEventListener('click', () => { S.cTab = b.dataset.tab; S.cEdit = null; renderCustomers().catch(fail); }));
  $('#c-go').addEventListener('click', () => renderCustomers().catch(fail));
  $('#c-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') renderCustomers().catch(fail); });
  let cqTimer;
  $('#c-q').addEventListener('input', () => { clearTimeout(cqTimer); cqTimer = setTimeout(() => renderCustomers().catch(fail), 300); });
  $$('#c-sort button').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.sort;
    S.cSort = k === 'kana' ? (S.cSort === 'kana' ? 'kanaDesc' : 'kana') : (S.cSort === 'visits' ? 'visitsAsc' : 'visits');
    renderCustomers().catch(fail);
  }));
  async function renderCustomers() {
    $$('#c-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.cTab && !S.cEdit));
    const formMode = S.cTab === 'new' || S.cTab === 'dups' || S.cEdit;
    $('#c-listbox').hidden = !!formMode; $('#c-form').hidden = !formMode;
    $('#c-vt').textContent = S.cEdit ? '顧客の詳細' : S.cTab === 'new' ? '新規顧客' : S.cTab === 'dups' ? '統合の候補' : '顧客台帳';
    if (S.cTab === 'dups' && !S.cEdit) return renderDups();
    if (formMode) return renderCustForm(S.cEdit);
    $$('#c-sort button').forEach((b) => b.classList.toggle('on', S.cSort.startsWith(b.dataset.sort)));
    const r = await api('GET', '/customers?' + qs({ limit: 1000, q: $('#c-q').value, sort: S.cSort, hidden: S.cTab === 'hidden' ? 1 : '' }));
    const t = $('#c-table'); t.replaceChildren();
    t.append(h('thead', null, h('tr', null, h('th', { text: 'お名前' }), h('th', { class: 'num', text: '来店回数' }), h('th', { text: '' }))));
    const tb = h('tbody');
    for (const c of r.customers) tb.append(h('tr', { class: 'click', onclick: () => { S.cEdit = c.id; renderCustomers().catch(fail); } },
      h('td', null, h('b', { text: c.name || c.kana || c.phone || 'お名前なし' }), c.kana && c.name ? h('span', { class: 'muted', text: '　' + c.kana }) : null, isVip(c) ? h('span', { class: 'badge vip', text: 'VIP' }) : null,
        c.tags.filter((x) => !/^vip$/i.test(x)).length ? h('div', { class: 'muted', text: c.tags.filter((x) => !/^vip$/i.test(x)).join('・') }) : null),
      h('td', { class: 'num', text: c.visits }), h('td', { class: 'num' }, h('span', { class: 'link', text: '詳細 ›' }))));
    if (!r.customers.length) tb.append(h('tr', null, h('td', { colspan: 3, class: 'muted', text: S.cTab === 'hidden' ? '非表示のお客様はいません' : r.all ? '見つかりません' : 'お客様はまだいません。予約を入れると自動で登録されます。' })));
    t.append(tb);
  }
  // ---------- お客様の統合 ----------
  const custLabel = (c) => (c.name || c.kana || c.phone || 'お名前なし') + '（No.' + c.no + '）';
  async function mergeFlow(keep, others) {
    const msg = custLabel(keep) + ' に、\n' + others.map((o) => '・' + custLabel(o) + '　来店 ' + o.visits + '回').join('\n')
      + '\nをまとめます。\n\n予約の記録と来店回数は引き継ぎます。お名前・電話・メモなどは、残す方の空いている欄に入れ、メモは書き足します。'
      + 'まとめた方の登録はなくなります。\nまとめる前の台帳は、念のため自動の控えに預け直します。';
    if (!(await ask('お客様を統合します', msg, { ok: '統合する' }))) return false;
    if (acct) { try { await acct.autoBackup(L.db, true); } catch (e) { /* つながっていない時は、この端末の今日の控えが残る */ } }
    const r = await api('POST', '/customers/merge', { keep: keep.id, ids: others.map((o) => o.id) });
    toast('統合しました（予約 ' + r.moved + '件を引き継ぎ）');
    return true;
  }
  async function notSameFlow(list) {
    if (!(await ask('別のお客様として残します', list.map((c) => '・' + custLabel(c)).join('\n') + '\nは別の方として、今後は統合の候補に出しません。', { ok: '別の方として残す' }))) return false;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) await api('POST', '/customers/notsame', { a: list[i].id, b: list[j].id });
    toast('別の方として残しました');
    return true;
  }
  const custLine = (c) => [c.kana && c.name ? c.kana : '', c.phone, c.phone2, '来店 ' + c.visits + '回', c.last ? '前回 ' + dShort(c.last) : '', c.next ? '次の予約 ' + dShort(c.next) : ''].filter(Boolean).join('　');
  // どこから来たお客様か（統合の候補で見分ける印）
  const ORIGIN_CLS = { 'トレタの顧客データ': 'org-t', '予約の取り込みで登録': 'org-r', 'この台帳で登録': 'org-l' };
  const originBadge = (c) => (c.origin ? h('span', { class: 'badge org ' + (ORIGIN_CLS[c.origin] || ''), text: c.origin }) : null);
  async function renderDups() {
    const box = $('#c-form'); box.replaceChildren(h('p', { class: 'muted', text: '探しています…' }));
    const r = await api('GET', '/customers/duplicates');
    box.replaceChildren(h('p', { class: 'hint', style: 'max-width:760px', text: '印の見方：「トレタの顧客データ」＝トレタの顧客のファイルから取り込んだ方（来店回数を持っています）。「予約の取り込みで登録」＝トレタの予約を取り込んだ時に、顧客IDや電話番号でつなげる方が見つからず新しく登録した方（来店0回のことが多いです）。「この台帳で登録」＝この台帳で予約・登録した方。' }),
      h('p', { class: 'hint', style: 'max-width:760px', text: '同じお客様が2人以上に分かれていそうな組です。「残す」方を1人選び、まとめる方に印を付けて「残す方に統合する」を押します。別の方なら「別の方として残す」を押すと、次からは出ません。' }));
    if (!r.groups.length) { box.append(h('p', { text: '統合の候補はありません。' })); return; }
    box.append(h('p', { text: '候補 ' + r.groups.length + '組' }));
    r.groups.forEach((g, gi) => {
      const best = g.customers.slice().sort((a, b) => b.visits - a.visits || a.no - b.no)[0];
      let keepId = best.id;
      const checks = new Map();
      const rows = g.customers.map((c) => {
        const radio = h('input', { type: 'radio', name: 'keep' + gi, checked: c.id === keepId, onchange: () => { keepId = c.id; for (const [id, cb] of checks) { cb.disabled = id === keepId; cb.checked = id !== keepId; } } });
        const cb = h('input', { type: 'checkbox', checked: c.id !== keepId, disabled: c.id === keepId });
        checks.set(c.id, cb);
        return h('tr', null, h('td', { style: 'white-space:nowrap' }, h('label', { class: 'chk' }, radio, '残す')), h('td', { style: 'white-space:nowrap' }, h('label', { class: 'chk' }, cb, 'まとめる')),
          h('td', null, h('b', { class: 'link', text: custLabel(c), onclick: () => { S.cEdit = c.id; renderCustomers().catch(fail); } }), ' ', originBadge(c), h('div', { class: 'muted', text: custLine(c) })));
      });
      box.append(h('div', { class: 'card', style: 'max-width:760px;margin-top:12px' },
        h('h3', { text: g.why }),
        h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' }, h('tbody', null, rows))),
        h('div', { class: 'actions' },
          h('button', { type: 'button', text: '別の方として残す', onclick: () => notSameFlow(g.customers).then((ok) => ok && renderDups()).catch(fail) }),
          h('span', { class: 'sep' }),
          h('button', { type: 'button', class: 'blue', text: '残す方に統合する', onclick: () => {
            const keep = g.customers.find((c) => c.id === keepId), others = g.customers.filter((c) => c.id !== keepId && checks.get(c.id).checked);
            if (!others.length) { fail(new Error('まとめる方に印を付けてください')); return; }
            mergeFlow(keep, others).then((ok) => ok && renderDups()).catch(fail);
          } }))));
    });
  }
  // お客様の詳細から、名前・ふりがな・電話番号でほかのお客様を探して、こちらに統合する
  function mergeSearchCard(c) {
    const q = h('input', { type: 'search', placeholder: 'お名前・ふりがな・電話番号で探す', 'aria-label': '統合するお客様を探す', autocomplete: 'off', class: 'ms-q' });
    const hidden = h('input', { type: 'checkbox' });
    const out = h('div', { class: 'ms-out' });
    let timer = null, seq = 0;
    const run = async () => {
      const text = q.value.trim(), my = ++seq;
      if (text.length < 1) { out.replaceChildren(); return; }
      const get = (hid) => api('GET', '/customers?' + qs({ limit: 30, q: text, sort: 'kana', hidden: hid ? 1 : '' }));
      const lists = await Promise.all([get(false), hidden.checked ? get(true) : Promise.resolve({ customers: [] })]);
      if (my !== seq) return; // 打っている途中の古い結果は使わない
      const list = [...lists[0].customers, ...lists[1].customers].filter((o) => o.id !== c.id);
      if (!list.length) { out.replaceChildren(h('p', { class: 'muted', text: '見つかりません' })); return; }
      out.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' }, h('tbody', null, list.slice(0, 30).map((o) => h('tr', null,
        h('td', null, h('b', { text: custLabel(o) }), o.hidden ? h('span', { class: 'badge', text: '非表示' }) : null, ' ', originBadge(o), h('div', { class: 'muted', text: custLine(o) })),
        h('td', { style: 'white-space:nowrap;text-align:right' },
          h('button', { type: 'button', class: 'blue', text: 'この方をこちらに統合', onclick: () => mergeFlow(c, [o]).then((ok) => ok && renderCustomers()).catch(fail) }))))))),
      list.length > 30 ? h('p', { class: 'muted', text: '多いので30人まで出しています。もっと詳しく入れてください。' }) : '');
    };
    const later = () => { clearTimeout(timer); timer = setTimeout(() => run().catch(fail), 250); };
    q.addEventListener('input', later);
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); run().catch(fail); } });
    hidden.addEventListener('change', later);
    return h('details', { class: 'card ms', style: 'max-width:760px;margin-bottom:12px' },
      h('summary', { text: 'ほかのお客様をこちらに統合する（名前で探す）' }),
      h('p', { class: 'hint', text: '同じ方が2人に分かれている時に使います。探して「この方をこちらに統合」を押すと、その方の予約の記録と来店回数を、いま開いている ' + custLabel(c) + ' にまとめます。' }),
      h('div', { class: 'ms-bar' }, q, h('label', { class: 'chk' }, hidden, '非表示のお客様も探す')),
      out);
  }
  async function renderCustForm(id) {
    const box = $('#c-form'); box.replaceChildren();
    let c = null, history = [], imported = null, similar = [], courseSum = [];
    if (id) { const r = await api('GET', '/customers/' + id); c = r.customer; history = r.history; imported = r.imported; similar = r.similar || []; courseSum = r.courseSummary || []; }
    const v = (k) => (c ? c[k] || '' : '');
    const inp = (k, ph, type) => h('input', { name: k, value: v(k), placeholder: ph || '', type: type || 'text' });
    let attrs = c ? [...c.tags] : [];
    const chipBox = h('div', { class: 'chips' });
    const drawChips = () => { chipBox.replaceChildren(...[...new Set([...S.boot.custAttrs, ...attrs])].map((g) => h('button', { type: 'button', class: attrs.includes(g) ? 'on' : '', text: g, onclick: () => { attrs = attrs.includes(g) ? attrs.filter((x) => x !== g) : [...attrs, g]; drawChips(); } }))); };
    drawChips();
    const row = (label, ...kids) => h('div', { class: 'cf' }, h('span', { class: 'fl', text: label }), h('div', { class: 'stack' }, ...kids));
    const form = h('form', { class: 'cform', autocomplete: 'off' },
      row('お名前', h('div', { class: 'two' }, inp('lastKana', 'せい'), inp('firstKana', 'めい')), h('div', { class: 'two' }, inp('lastName', '姓'), inp('firstName', '名'))),
      row('携帯番号', inp('phone', '', 'tel'), inp('phone2', '', 'tel')),
      row('会社名', inp('company')),
      row('メモ', h('textarea', { name: 'memo', rows: 5, value: v('memo') })),
      row('お客様属性', chipBox),
      row('アレルギー', inp('allergy')),
      row('誕生日', inp('birthday', '例：1980/5/3')),
      row('記念日', inp('anniv', '例：結婚記念日 6/1'), inp('anniv2', 'その他記念日')),
      row('好きなもの', inp('likes')), row('嫌いなもの', inp('dislikes')),
      row('関連のあるお客様', inp('related')),
      row('性別・喫煙・DM', h('div', { class: 'two' }, inp('gender', '性別'), inp('smoking', '喫煙')), inp('dm', 'DM（可・不可）')),
      row('領収書名', inp('receiptName')), row('部署名', inp('dept')), row('役職名', inp('title')),
      row('メールアドレス', inp('email', 'メールアドレス1', 'email'), inp('email2', 'メールアドレス2', 'email')),
      row('Twitter', inp('twitter')), row('Facebook', inp('facebook')),
      row('勤務先住所', inp('workZip', '郵便番号'), inp('workAddr', '住所')), row('会社電話番号', inp('workPhone', '', 'tel')),
      row('自宅住所', inp('homeZip', '郵便番号'), inp('homeAddr', '住所')),
      row('特徴', inp('feature')),
      row('', h('label', { class: 'chk' }, h('input', { type: 'checkbox', name: 'hidden', checked: !!(c && c.hidden) }), '非表示にする（ふだんの顧客一覧に出さない）')),
      h('p', { class: 'hint', text: '住所・メール・SNSは、必要な時だけ入れてください（持っている情報が少ないほど、漏れた時の被害が小さくなります）。' }),
      h('p', { class: 'err', id: 'cf-err' }),
      h('div', { class: 'actions' },
        c ? h('button', { type: 'button', class: 'danger', text: 'このお客様の情報を消す', onclick: async () => {
          if (!(await ask('お客様の情報を消します', sama(c) + 'の情報（お名前・電話・メモなど）を消します。元に戻せません。\n予約の記録は「お名前なし」として残ります。', { ok: '消す' }))) return;
          try { await api('DELETE', '/customers/' + c.id); toast('消しました'); S.cEdit = null; S.cTab = 'list'; renderCustomers().catch(fail); } catch (e) { fail(e); }
        } }) : null,
        h('span', { class: 'sep' }),
        h('button', { type: 'button', text: '戻る', onclick: () => { S.cEdit = null; if (S.cTab === 'new') S.cTab = 'list'; renderCustomers().catch(fail); } }),
        c ? h('button', { type: 'button', text: 'この方の予約を入れる', onclick: () => { openForm(null, { date: S.today }); Object.assign(P.f, { customer: c, phone: c.phone, phone2: c.phone2, lastName: c.lastName, firstName: c.firstName, lastKana: c.lastKana, firstKana: c.firstKana, company: c.company }); renderPanel(); } }) : null,
        h('button', { class: 'blue', text: c ? '保存' : '登録' })));
    nextOnEnter(form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form), body = { tags: attrs, hidden: fd.get('hidden') === 'on' };
      for (const k of ['lastKana', 'firstKana', 'lastName', 'firstName', 'phone', 'phone2', 'company', 'memo', 'allergy', 'anniv', 'receiptName', 'dept', 'title', 'email', 'email2', 'twitter', 'facebook', 'workZip', 'workAddr', 'homeZip', 'homeAddr', 'feature',
        'workPhone', 'birthday', 'anniv2', 'likes', 'dislikes', 'related', 'gender', 'smoking', 'dm']) body[k] = fd.get(k) || '';
      try {
        const r = await api(c ? 'PUT' : 'POST', '/customers' + (c ? '/' + c.id : ''), body);
        toast(c ? '保存しました' : '登録しました'); S.cEdit = r.customer.id; S.cTab = r.customer.hidden ? 'hidden' : 'list'; renderCustomers().catch(fail);
      } catch (err) { $('#cf-err').textContent = err.message; }
    });
    if (c && similar.length) {
      box.append(h('div', { class: 'card', style: 'max-width:760px;margin-bottom:12px;border-color:#f59e0b' },
        h('h3', { text: '同じお客様かもしれない方（' + similar.length + '人）' }),
        h('p', { class: 'hint', text: '同じ方なら「この方をこちらに統合」を押すと、予約の記録と来店回数をこちらにまとめます。' }),
        h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' }, h('tbody', null, similar.map((o) => h('tr', null,
          h('td', null, h('b', { class: 'link', text: custLabel(o), onclick: () => { S.cEdit = o.id; renderCustomers().catch(fail); } }), ' ', originBadge(o), h('div', { class: 'muted', text: o.why + '　' + custLine(o) })),
          h('td', { style: 'white-space:nowrap;text-align:right' },
            h('button', { type: 'button', text: '別の方', onclick: () => notSameFlow([c, o]).then((ok) => ok && renderCustomers()).catch(fail) }), ' ',
            h('button', { type: 'button', class: 'blue', text: 'この方をこちらに統合', onclick: () => mergeFlow(c, [o]).then((ok) => ok && renderCustomers()).catch(fail) })))))))));
    }
    if (c) box.append(mergeSearchCard(c));
    box.append(form);
    if (c) {
      box.append(h('div', { class: 'card', style: 'max-width:760px;margin-top:12px' }, h('h3', { text: '来店の履歴（来店 ' + c.visits + '回・予約取消 ' + c.cancels + '回・No Show ' + c.noshows + '回）' }),
        courseSum.length ? h('div', { class: 'cs-sum' }, h('span', { class: 'muted', text: '頼んだコース（来店した予約）' }),
          ...courseSum.map((x) => h('span', { class: 'cs-chip', title: '最後に頼んだ日 ' + x.last.replace(/-/g, '/'), text: x.name + ' ' + x.times + '回' + (x.people ? '（のべ' + x.people + '名）' : '') }))) : null,
        h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['来店日時', '人数', 'テーブル', 'コース', '状態'].map((x) => h('th', { text: x })))),
          h('tbody', null, history.length ? history.map((r) => h('tr', { class: 'click', onclick: () => openReservation({ ...r, customer: c, flags: r.flags || [] }) }, h('td', { text: mdw(r.date) + ' ' + r.time }), h('td', { text: guestsText(r) }), h('td', { text: tableNames(r.tableIds) || 'ウェイティング' }), h('td', { text: courseList(r, (n) => n).join(', ') }), h('td', null, h('span', { class: 'pill ' + r.status, text: STATUS[r.status] }))))
            : h('tr', null, h('td', { colspan: 5, class: 'muted', text: '予約の記録はまだありません' })))))));
      if (imported) {
        box.append(h('div', { class: 'card', style: 'max-width:760px;margin-top:12px' },
          h('h3', { text: 'トレタから取り込んだ記録（' + (imported.at ? new Date(imported.at).toLocaleDateString('ja-JP') : '') + ' 取り込み）' }),
          h('p', { text: '来店 ' + imported.visits + '回・キャンセル ' + imported.cancels + '回・No Show ' + imported.noshows + '回' + (imported.registeredAt ? '・トレタに登録 ' + imported.registeredAt.replace(/-/g, '/') : '') }),
          h('p', { class: 'hint', text: '上の「来店の履歴」の回数には、この回数も足してあります。取り消した予約と、取り込んだ日より先の予約は、来店に数えていません。'
            + (imported.tv != null ? '（トレタの「来店回数（来店予定を含む）」は ' + imported.tv + '回）' : '') }),
          imported.hist ? toretaHistory(imported, history, c) : imported.dates.length ? h('p', { text: '予約履歴の日付：' + imported.dates.slice().reverse().slice(0, 30).map((d) => d.replace(/-/g, '/')).join('、') + (imported.dates.length > 30 ? ' ほか' : '') }) : null,
          imported.raw ? h('details', null, h('summary', { text: 'トレタの「ご予約履歴」の原文を見る' }), h('div', { style: 'white-space:pre-wrap;font-size:12px;margin-top:6px', text: imported.raw })) : null));
      }
    }
  }

  // ---------- 分析 ----------
  $$('#a-tabs button').forEach((b) => b.addEventListener('click', () => { S.aTab = b.dataset.tab; renderAnalytics().catch(fail); }));
  function niceMax(v) { if (v <= 5) return 5; const p = Math.pow(10, Math.floor(Math.log10(v))); for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p; return v; }
  // 棒（組数）と線（人数）のグラフ。stacked＝積み上げ、percent＝100%積み上げ
  function chart(o) {
    const labels = o.labels, bars = o.series.filter((s) => s.type !== 'line'), lines = o.series.filter((s) => s.type === 'line');
    const many = labels.length > 12;
    const W = Math.max(560, labels.length * (many ? 26 : 60) + 90), H = o.height || 240, padL = 44, padR = lines.length ? 44 : 16, padT = 12, padB = many ? 58 : 30;
    const iw = W - padL - padR, ih = H - padT - padB;
    let maxL = 0;
    labels.forEach((_, i) => { const vals = bars.map((s) => s.values[i] || 0); maxL = Math.max(maxL, o.stacked ? vals.reduce((a, b) => a + b, 0) : Math.max(0, ...vals)); });
    maxL = o.percent ? 100 : niceMax(maxL);
    const maxR = niceMax(Math.max(0, ...lines.flatMap((s) => s.values)));
    const g = sv('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': o.title || 'グラフ' });
    for (let k = 0; k <= 5; k++) {
      const y = padT + ih - (ih * k) / 5;
      g.append(sv('line', { x1: padL, x2: W - padR, y1: y, y2: y, stroke: '#e5e7eb' }));
      g.append(sv('text', { x: padL - 6, y: y + 3, 'text-anchor': 'end', 'font-size': 10, fill: '#6b7280' }, (o.percent ? Math.round(maxL * k / 5) + '%' : Math.round((maxL * k / 5) * 10) / 10 + (o.unitL || '組'))));
      if (lines.length) g.append(sv('text', { x: W - padR + 6, y: y + 3, 'font-size': 10, fill: '#6b7280' }, Math.round((maxR * k / 5) * 10) / 10 + (o.unitR || '名')));
    }
    const band = iw / labels.length;
    labels.forEach((lab, i) => {
      const cx = padL + band * i + band / 2;
      let acc = 0;
      const sum = bars.reduce((a, s) => a + (s.values[i] || 0), 0);
      bars.forEach((s, j) => {
        let v = s.values[i] || 0;
        if (o.percent) v = sum ? (v / sum) * 100 : 0;
        const bw = o.stacked ? Math.min(30, band * 0.6) : Math.min(22, (band * 0.7) / bars.length);
        const x = o.stacked ? cx - bw / 2 : cx - (bw * bars.length) / 2 + bw * j;
        const bh = maxL ? (v / maxL) * ih : 0;
        const y = padT + ih - (o.stacked ? acc + bh : bh);
        if (bh > 0) g.append(sv('rect', { x, y, width: bw, height: bh, fill: s.color }));
        if (o.stacked) acc += bh;
      });
      const tx = sv('text', { x: cx, y: padT + ih + 14, 'font-size': 10, fill: '#4b5563', 'text-anchor': many ? 'end' : 'middle' }, lab);
      if (many) tx.setAttribute('transform', 'rotate(-45 ' + cx + ' ' + (padT + ih + 14) + ')');
      g.append(tx);
    });
    for (const s of lines) {
      const pts = s.values.map((v, i) => (padL + band * i + band / 2) + ',' + (padT + ih - (maxR ? (v / maxR) * ih : 0)));
      g.append(sv('polyline', { points: pts.join(' '), fill: 'none', stroke: s.color, 'stroke-width': 1.5 }));
      pts.forEach((p) => { const [x, y] = p.split(','); g.append(sv('circle', { cx: x, cy: y, r: 3, fill: s.color })); });
    }
    return h('div', { class: 'card' }, o.title ? h('h3', { text: o.title }) : null, h('div', { class: 'chart' }, g),
      h('div', { class: 'legend' }, o.series.map((s) => h('span', null, h('i', { style: 'background:' + s.color }), s.name))));
  }
  function pie(title, rows, key) {
    const total = rows.reduce((a, r) => a + r[key], 0);
    let acc = 0;
    const stops = rows.map((r, i) => { const a = acc; acc += total ? (r[key] / total) * 360 : 0; return COLORS[i % COLORS.length] + ' ' + a + 'deg ' + acc + 'deg'; });
    const p = total ? h('div', { class: 'pie', style: 'background:conic-gradient(' + stops.join(',') + ')' }) : h('div', { class: 'pie empty', text: 'データがありません' });
    return h('div', { class: 'card' }, h('h3', { text: title }), h('div', { class: 'pie-wrap' }, p,
      h('div', { class: 'legend' }, rows.map((r, i) => h('span', null, h('i', { style: 'background:' + COLORS[i % COLORS.length] }), r.name)))));
  }
  function table(head, rows, opt) {
    return h('div', { class: 'table-wrap' + (opt && opt.flat ? '' : ''), style: 'border:none' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, head.map((x, i) => h('th', { class: i && !(opt && opt.left) ? 'num' : '', text: x })))),
      h('tbody', null, rows.map((r) => h('tr', { class: r.total ? 'total' : '' }, r.cells.map((x, i) => h('td', { class: i && !(opt && opt.left) ? 'num' : '' }, x)))))));
  }
  // 分析で選べる年：予約のある最初の年（取り込んだ過去の予約も含む）から、来年まで
  function yearList() {
    const now = +S.today.slice(0, 4);
    let first = now - 2;
    for (const r of L.db.reservations) { const y = +r.date.slice(0, 4); if (y && y < first) first = y; }
    first = Math.max(first, 2000);
    const out = [];
    for (let y = first; y <= now + 1; y++) out.push(y);
    return out;
  }
  function ymSelects(ym, onApply, label) {
    const ysel = h('select', null, yearList().map((y) => h('option', { value: y, text: y })));
    const msel = h('select', null, Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1, text: i + 1 })));
    ysel.value = +ym.slice(0, 4); msel.value = +ym.slice(5, 7);
    return [label ? h('span', { text: label }) : null, ysel, h('span', { text: '年' }), msel, h('span', { text: '月' }), { ysel, msel, onApply }];
  }
  function applyBtn(fn) { return h('button', { class: 'blue', text: '適用', onclick: fn }); }
  const pct = (a, b) => (b ? (Math.round((a / b) * 1000) / 10).toFixed(1) : 'NaN') + '%';
  const now = () => h('div', { class: 'updated', text: '更新日時: ' + new Date().toLocaleString('ja-JP') });

  async function renderAnalytics() {
    $$('#a-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.aTab));
    const box = $('#a-body'); box.replaceChildren();
    const ap = S.ap, ymNow = S.today.slice(0, 7);
    const t = S.aTab;
    if (t === 'top') {
      const p = ap.top || (ap.top = { week: 0 });
      const r = await api('GET', '/analytics?' + qs({ kind: 'top', week: p.week, today: S.today }));
      const wl = ['先週', '今週', '来週'], ml = ['先月', '今月', '来月'];
      box.append(h('div', { class: 'cards2' },
        h('div', { class: 'card' }, table(['週の予約', '組数', '人数'], r.weeks.map((w, i) => ({ cells: [wl[i] + ' (' + mdw(w.from).replace(/\(.\)/, '') + ' - ' + mdw(w.to).replace(/\(.\)/, '') + ')', w.groups, w.guests] })))),
        h('div', { class: 'card' }, table(['月の予約', '組数', '人数'], r.months.map((m, i) => ({ cells: [ml[i] + ' (' + ymLabel(m.ym) + ')', m.groups, m.guests] }))))),
      chart({ title: '予約状況 (本日を中心とした前後7日分)', labels: r.days.map((d) => mdw(d.date).replace(/\(.\)/, '')), series: [{ name: '組数', color: '#8cc63f', values: r.days.map((d) => d.groups) }, { name: '人数', type: 'line', color: '#9ca3af', values: r.days.map((d) => d.guests) }] }));
      const wk = h('div', { class: 'opts' }, ['先週', '今週', '来週', '再来週'].map((l, i) => h('label', null, h('input', { type: 'radio', name: 'cw', checked: p.week === i - 1, onchange: () => { p.week = i - 1; renderAnalytics().catch(fail); } }), l)));
      const c = r.course;
      box.append(h('div', { class: 'card' }, h('h3', { text: 'コース注文状況', style: 'font-size:18px;font-weight:700' }), wk,
        table(['コース名', ...c.days.map((d) => mdw(d).replace(/\(.\)/, '')), '合計'], [
          ...c.rows.map((x) => ({ cells: [x.name + ' (' + yen(x.price) + ')', ...x.days, x.days.reduce((a, b) => a + b, 0)] })),
          { total: true, cells: ['合計', ...c.days.map((_, i) => c.rows.reduce((a, x) => a + x.days[i], 0)), c.rows.reduce((a, x) => a + x.days.reduce((p2, q2) => p2 + q2, 0), 0)] },
          { cells: ['(当日の予約人数)', ...c.dayGuests.map((g) => '(' + g + ')'), '(' + c.dayGuests.reduce((a, b) => a + b, 0) + ')'] }]),
        c.rows.length ? null : h('p', { class: 'hint', text: 'コースは「設定」で登録します' })), now());
      return;
    }
    if (t === 'counts') {
      const p = ap.counts || (ap.counts = { mode: 'day', basis: 'visit', year: +ymNow.slice(0, 4), month: +ymNow.slice(5, 7) });
      const r = await api('GET', '/analytics?' + qs({ kind: 'counts', ...p, today: S.today }));
      const radio = (name, val, label, key) => h('label', null, h('input', { type: 'radio', name, checked: p[key] === val, onchange: () => { p[key] = val; renderAnalytics().catch(fail); } }), label);
      const [ys] = [ymSelects(p.year + '-' + pad(p.month))];
      const ctl = ys.pop();
      box.append(h('div', { class: 'card' },
        h('div', { class: 'opts' }, h('span', { text: '集計の種類:' }), radio('cm', 'day', '日別', 'mode'), radio('cm', 'month', '月別', 'mode'), radio('cm', 'hour', '時間帯別', 'mode'), radio('cm', 'weekday', '曜日別', 'mode'), radio('cm', 'lead', '何日前に予約しているか', 'mode')),
        h('div', { class: 'opts' }, h('span', { text: '対象とする日時:' }), radio('cb', 'visit', '来店日時', 'basis'), radio('cb', 'accept', '受付日時', 'basis')),
        h('div', { class: 'opts' }, ...ys, applyBtn(() => { p.year = +ctl.ysel.value; p.month = +ctl.msel.value; renderAnalytics().catch(fail); }))),
      chart({ title: '予約数', labels: r.rows.map((x) => x.label), series: [{ name: '組数', color: '#8cc63f', values: r.rows.map((x) => x.groups) }, { name: '人数', type: 'line', color: '#9ca3af', values: r.rows.map((x) => x.guests) }] }),
      h('div', { class: 'card' }, table([p.mode === 'day' ? '日付' : p.mode === 'month' ? '月' : p.mode === 'hour' ? '時間帯' : p.mode === 'weekday' ? '曜日' : '何日前', '組数', '人数'], [...r.rows.map((x) => ({ cells: [x.label, x.groups, x.guests] })), { total: true, cells: ['合計', r.rows.reduce((a, x) => a + x.groups, 0), r.rows.reduce((a, x) => a + x.guests, 0)] }])), now());
      return;
    }
    if (t === 'sources' || t === 'cancels') {
      const p = ap[t] || (ap[t] = { from: C.ymAdd(ymNow, -5), to: ymNow });
      const r = await api('GET', '/analytics?' + qs({ kind: t, from: p.from, to: p.to, today: S.today, ...(t === 'sources' ? { view: p.view || 'channel' } : {}) }));
      const a = ymSelects(p.from), ac = a.pop(), b = ymSelects(p.to), bc = b.pop();
      box.append(h('div', { class: 'card' },
        t === 'sources' ? h('div', { class: 'opts' }, ...[['channel', '経路別（トレタと同じ）'], ['group', 'まとめ（電話・ウォークイン・ネット予約・LINE・その他）']].map(([v, label]) =>
          h('label', null, h('input', { type: 'radio', name: 'srcview', checked: (p.view || 'channel') === v, onchange: () => { p.view = v; renderAnalytics().catch(fail); } }), label))) : null,
        h('div', { class: 'opts' }, ...a, h('span', { text: '-' }), ...b, applyBtn(() => { p.from = ac.ysel.value + '-' + pad(ac.msel.value); p.to = bc.ysel.value + '-' + pad(bc.msel.value); renderAnalytics().catch(fail); }), h('span', { class: 'hint', text: '※最長13ヶ月まで期間指定が可能' }))));
      if (t === 'sources') {
        const srcs = r.sources;
        // 経路別のグラフは、トレタのグラフと同じ3つに分ける（「その他」は、電話・ウォークイン・かんたんネット予約のほか全部）
        const MAIN = ['電話', 'ウォークイン', 'かんたんネット予約'], rest = srcs.filter((s) => !MAIN.includes(s));
        const bars = r.view === 'group' ? srcs.map((s) => [s, [s]]) : [['電話/ウォークイン', ['電話', 'ウォークイン']], ['かんたんネット予約', ['かんたんネット予約']], ['その他', rest]];
        const graph = chart({ title: '予約経路', stacked: true, labels: r.rows.map((x) => ymLabel(x.ym)), series: bars.map(([name, keys], i) => ({ name, color: COLORS[i % COLORS.length], values: r.rows.map((x) => keys.reduce((n, k) => n + (x.by[k] ? x.by[k].groups : 0), 0)) })) });
        if (r.view !== 'group' && rest.length) graph.append(h('p', { class: 'hint', text: 'グラフの「その他」は、' + rest.join('・') + ' を足した数です（トレタのグラフと同じ分け方）' }));
        box.append(graph);
        const rows = [];
        const cell = (v, tot) => v + ' 組 (' + pct(v, tot) + ')';
        for (const x of r.rows) { rows.push({ cells: [ymLabel(x.ym), ...srcs.map((s) => cell(x.by[s].groups, x.total.groups)), x.total.groups + ' 組'] }); rows.push({ cells: ['', ...srcs.map((s) => x.by[s].guests + ' 名 (' + pct(x.by[s].guests, x.total.guests) + ')'), x.total.guests + ' 名'] }); }
        const tg = r.rows.reduce((q2, x) => q2 + x.total.groups, 0), tp = r.rows.reduce((q2, x) => q2 + x.total.guests, 0);
        rows.push({ total: true, cells: ['合計', ...srcs.map((s) => cell(r.rows.reduce((q2, x) => q2 + x.by[s].groups, 0), tg)), tg + ' 組'] });
        rows.push({ total: true, cells: ['', ...srcs.map((s) => r.rows.reduce((q2, x) => q2 + x.by[s].guests, 0) + ' 名 (' + pct(r.rows.reduce((q2, x) => q2 + x.by[s].guests, 0), tp) + ')'), tp + ' 名'] });
        box.append(h('div', { class: 'card' }, table(['日付', ...srcs, '合計'], rows)));
        // 「その他」「未入力」の列に入っている予約の中身（どこから来た予約か）
        if (r.other && r.other.length) box.append(h('div', { class: 'card' }, h('h3', { text: '「その他」' + (r.view === 'group' ? '' : '「未入力」') + 'の列に入っている予約' }),
          h('ul', null, r.other.map((x) => h('li', { text: '［' + x.col + '］' + x.label + '：' + x.months.map((m) => ymLabel(m.ym) + ' ' + m.groups + '組 ' + m.guests + '名').join('、') }))),
          h('p', { class: 'hint', text: '予約台帳で予約を開き、「予約経路」を正しい経路に直すと、その列に移ります。トレタのファイルの経路の書き方は、取り込み画面の「中身の例を見る」で確かめられます。' })));
        box.append(now());
      } else {
        box.append(chart({ title: 'キャンセル', stacked: true, labels: r.rows.map((x) => ymLabel(x.ym)), series: [{ name: '予約取消', color: '#e8562a', values: r.rows.map((x) => x.cancel.groups) }, { name: 'No Show', color: '#f08080', values: r.rows.map((x) => x.noshow.groups) }, { name: 'ウェブ取消', color: '#f9c0cb', values: r.rows.map((x) => x.web.groups) }, { name: 'キャンセル率', type: 'line', color: '#374151', values: r.rows.map((x) => (x.all.groups ? (x.total.groups / x.all.groups) * 100 : 0)) }], unitR: '%' }));
        const rows = [];
        const sum = (k, f2) => r.rows.reduce((q2, x) => q2 + x[k][f2], 0);
        for (const x of r.rows) {
          rows.push({ cells: [ymLabel(x.ym), x.cancel.groups + ' 組 (' + pct(x.cancel.groups, x.all.groups) + ')', x.noshow.groups + ' 組 (' + pct(x.noshow.groups, x.all.groups) + ')', '0 組 (' + pct(0, x.all.groups) + ')', x.total.groups + ' 組', pct(x.total.groups, x.all.groups)] });
          rows.push({ cells: ['', x.cancel.guests + ' 名 (' + pct(x.cancel.guests, x.all.guests) + ')', x.noshow.guests + ' 名 (' + pct(x.noshow.guests, x.all.guests) + ')', '0 名 (' + pct(0, x.all.guests) + ')', x.total.guests + ' 名', pct(x.total.guests, x.all.guests)] });
        }
        rows.push({ total: true, cells: ['合計', sum('cancel', 'groups') + ' 組 (' + pct(sum('cancel', 'groups'), sum('all', 'groups')) + ')', sum('noshow', 'groups') + ' 組 (' + pct(sum('noshow', 'groups'), sum('all', 'groups')) + ')', '0 組', sum('total', 'groups') + ' 組', pct(sum('total', 'groups'), sum('all', 'groups'))] });
        box.append(h('div', { class: 'card' }, table(['日付', '予約取消', 'No Show', 'ウェブ取消', '合計', 'キャンセル率'], rows)), now());
      }
      return;
    }
    if (t === 'visits') {
      const p = ap.visits || (ap.visits = { months: 6, pct: true });
      const r = await api('GET', '/analytics?' + qs({ kind: 'visits', months: p.months, today: S.today }));
      box.append(h('div', { class: 'card' },
        h('div', { class: 'opts' }, h('label', null, h('input', { type: 'radio', name: 'vm', checked: p.months === 6, onchange: () => { p.months = 6; } }), '6ヶ月'), h('label', null, h('input', { type: 'radio', name: 'vm', checked: p.months === 13, onchange: () => { p.months = 13; } }), '13ヶ月'), applyBtn(() => renderAnalytics().catch(fail))),
        h('div', { class: 'opts' }, h('label', null, h('input', { type: 'radio', name: 'vp', checked: p.pct, onchange: () => { p.pct = true; renderAnalytics().catch(fail); } }), '100%積み上げ縦棒'), h('label', null, h('input', { type: 'radio', name: 'vp', checked: !p.pct, onchange: () => { p.pct = false; renderAnalytics().catch(fail); } }), '積み上げ縦棒 (実数)'))),
      chart({ title: '来店回数', stacked: true, percent: p.pct, unitL: '組', labels: r.rows.map((x) => ymLabel(x.ym)), series: ['1回目', '2回目', '3回目', '4回目以上'].map((n, i) => ({ name: n, color: ['#fde9b0', '#f5c242', '#f59e0b', '#e8562a'][i], values: r.rows.map((x) => x.counts[i]) })) }),
      h('div', { class: 'card' }, table(['日付', '1回目', '2回目', '3回目', '4回目以上'], [...r.rows.map((x) => ({ cells: [ymLabel(x.ym), ...x.counts] })), { total: true, cells: ['合計', ...[0, 1, 2, 3].map((i) => r.rows.reduce((a, x) => a + x.counts[i], 0))] }])),
      h('p', { class: 'hint', text: '状態を「来店」「退店」にした予約を、お客様ごとに何回目の来店かで数えます。お名前のない予約は入りません。' }), now());
      return;
    }
    if (['staff', 'course', 'free', 'tags'].includes(t)) {
      const p = ap[t] || (ap[t] = { ym: ymNow });
      const r = await api('GET', '/analytics?' + qs({ kind: t, ym: p.ym, today: S.today }));
      const a = ymSelects(p.ym), ac = a.pop();
      const title = { staff: '担当者', course: 'コース', free: S.boot.free.label, tags: '予約タグ' }[t];
      box.append(h('div', { class: 'card' }, h('div', { class: 'opts' }, ...a, applyBtn(() => { p.ym = ac.ysel.value + '-' + pad(ac.msel.value); renderAnalytics().catch(fail); }))));
      const key = t === 'course' ? 'guests' : 'groups';
      box.append(pie(title, r.rows, key));
      if (t === 'course') box.append(h('div', { class: 'card' }, table(['#', '名前', '人数', '金額'], [...r.rows.map((x, i) => ({ cells: [i + 1, x.name, x.guests, yen(x.amount)] })), { total: true, cells: ['', '合計', r.rows.reduce((q2, x) => q2 + x.guests, 0), yen(r.rows.reduce((q2, x) => q2 + x.amount, 0))] }], { left: true })));
      else if (t === 'free') box.append(h('div', { class: 'card' }, table(['#', '名前', '組数', '人数'], r.rows.map((x, i) => ({ cells: [i + 1, x.name, x.groups, x.guests] })), { left: true }), S.boot.free.options.length ? null : h('p', { class: 'hint', text: '自由設定欄の選択肢は「設定」で決めます' })));
      else box.append(h('div', { class: 'card' }, table(['#', '名前', '組数'], r.rows.map((x, i) => ({ cells: [i + 1, x.name, x.groups] })), { left: true }),
        t === 'staff' && r.rows.some((x) => x.name.startsWith('担当者なし')) ? h('p', { class: 'hint', text: '「担当者なし」は、担当者の名前が入っていない予約です。「トレタから取り込み」の分は、担当者の列を読めなかった前の取り込みで入った予約か、トレタのファイルでも空の予約です。同じファイルをもう一度取り込むと、ファイルに名前がある分は入ります。' }) : null));
      box.append(now());
      return;
    }
    if (t === 'params') {
      const a = ymSelects(ymNow); a.pop();
      box.append(h('div', { class: 'card' }, h('div', { class: 'opts' }, h('span', { text: '対象とする日時:' }), h('label', null, h('input', { type: 'radio', checked: true }), '来店日時'), h('label', null, h('input', { type: 'radio' }), '受付日時')), h('div', { class: 'opts' }, ...a, applyBtn(() => {}))),
        pie('カスタムパラメーター', [], 'groups'),
        h('div', { class: 'card' }, table(['#', '名前', '組数', '人数'], [{ total: true, cells: ['', '合計', 0, 0] }], { left: true }),
          h('p', { class: 'hint', text: 'カスタムパラメーターは、ネット予約（ウェブ予約）がどこから来たかを数える機能です。ネット予約にはインターネット上の受け口が要るため、この台帳ではまだ使えません（手順書「インターネットの受け口が要る機能」を参照）。' })), now());
    }
  }

  // ---------- 印刷マネージャー ----------
  $$('#p-tabs button').forEach((b) => b.addEventListener('click', () => { S.pTab = b.dataset.tab; renderPrint().catch(fail); }));
  async function renderPrint() {
    $$('#p-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.pTab));
    const box = $('#p-form'); box.replaceChildren();
    const date = h('input', { type: 'date', value: S.printDate || S.date || S.today });
    const hours = Array.from({ length: 30 }, (_, i) => i);
    const from = h('select', null, hours.map((x) => h('option', { value: x, text: x + '時から' }))), to = h('select', null, hours.map((x) => h('option', { value: x + 1, text: (x + 1) + '時まで' })));
    from.value = Math.floor(toMin(S.boot.settings.lunchEnd) / 60); to.value = 24;
    const paper = h('select', null, ['A4・タテ', 'A4・ヨコ'].map((x) => h('option', { value: x, text: x })));
    const ck = (label, on) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: on !== false, 'data-k': label }), label);
    const checks = S.pTab === 'list'
      ? ['本日の情報', 'ご予約者様名の表示は漢字を優先', 'VIP/要注意マーク', '会社名', '来店回数', '電話番号', 'お客様属性', 'コースとお客様のアレルギー情報', '予約タグ', '自由設定欄', '予約メモ', '受付情報', '書き込み用の空白行', 'コースの集計ページ']
      : ['本日の情報', 'ご予約者様名の表示は漢字を優先', '来店回数', '予約タグ'];
    box.append(h('p', { text: '印刷したい日時、用紙レイアウト、表示オプションを選択し「印刷用PDFを出力」ボタンを押してください。（印刷の画面で「PDFとして保存」も選べます）' }),
      h('div', { class: 'row' }, h('select', { disabled: true }, h('option', { text: S.boot.settings.storeName || 'この店舗' })), date),
      h('div', { class: 'row' }, from, to, paper),
      h('div', { class: 'checks' }, checks.map((x) => ck(x))),
      h('div', null, h('button', { class: 'primary', text: '印刷用PDFを出力', onclick: async () => {
        const opt = {}; $$('input[data-k]', box).forEach((c) => { opt[c.dataset.k] = c.checked; });
        try { await buildPrint(date.value, +from.value, +to.value, paper.value, opt); window.print(); } catch (e) { fail(e); }
      } })));
  }
  async function buildPrint(date, fromH, toH, paper, opt) {
    const r = await api('GET', '/reservations?from=' + date + '&to=' + date);
    const list = r.reservations.filter((x) => ACTIVE.has(x.status) && toMin(x.time) >= fromH * 60 && toMin(x.time) < toH * 60);
    const area = $('#print-area'); area.replaceChildren();
    const nm = (c) => (c ? (opt['ご予約者様名の表示は漢字を優先'] ? c.name || c.kana : c.kana || c.name) || c.phone : 'お名前なし');
    const head = h('div', null, h('h1', { text: (S.boot.settings.storeName || 'OMOTENASI予約') + '　' + jpDate(date) + '　' + fromH + '時〜' + toH + '時（' + list.length + '組 ' + list.reduce((a, x) => a + x.guests, 0) + '名）' }),
      opt['本日の情報'] && r.info ? h('p', { text: '本日の情報：' + r.info }) : null);
    const sheet = h('div', { class: 'pg' }, head);
    if (S.pTab === 'list') {
      const cols = ['時間', 'ご予約者', '人数', 'テーブル'];
      if (opt['来店回数']) cols.push('来店'); if (opt['電話番号']) cols.push('電話'); if (opt['会社名']) cols.push('会社名'); if (opt['お客様属性']) cols.push('お客様属性');
      if (opt['コースとお客様のアレルギー情報']) cols.push('コース・アレルギー'); if (opt['予約タグ']) cols.push('予約タグ'); if (opt['自由設定欄']) cols.push(S.boot.free.label); if (opt['予約メモ']) cols.push('メモ'); if (opt['受付情報']) cols.push('受付');
      const rows = list.map((x) => {
        const c = x.customer, cells = [x.time + '-' + toTime(toMin(x.time) + x.stayMin), (opt['VIP/要注意マーク'] && c && c.tags.some((t) => /^(vip|要注意)$/i.test(t)) ? '★' : '') + nm(c) + ' 様', guestsText(x), tableNames(x.tableIds) || '未定'];
        if (opt['来店回数']) cells.push(c ? c.visits : ''); if (opt['電話番号']) cells.push(c ? c.phone : ''); if (opt['会社名']) cells.push(c ? c.company : ''); if (opt['お客様属性']) cells.push(c ? c.tags.join('・') : '');
        if (opt['コースとお客様のアレルギー情報']) cells.push(courseList(x).join(', ') + (c && c.allergy ? ' ⚠' + c.allergy : '')); if (opt['予約タグ']) cells.push(x.tags.join('・'));
        if (opt['自由設定欄']) cells.push(x.free); if (opt['予約メモ']) cells.push(x.memo); if (opt['受付情報']) cells.push(stamp(x.createdAt) + (x.staff ? ' ' + x.staff : ''));
        return cells;
      });
      if (opt['書き込み用の空白行']) for (let i = 0; i < 5; i++) rows.push(cols.map(() => ' '));
      sheet.append(h('table', null, h('thead', null, h('tr', null, cols.map((x) => h('th', { text: x })))), h('tbody', null, rows.map((cells) => h('tr', null, cells.map((x) => h('td', { text: x })))))));
      area.append(sheet);
      if (opt['コースの集計ページ']) {
        const sum = new Map();
        for (const x of list) for (const k of x.courses) sum.set(k.courseId, (sum.get(k.courseId) || 0) + k.count);
        area.append(h('div', { class: 'pg' }, h('h1', { text: 'コースの集計　' + jpDate(date) }), h('table', null, h('thead', null, h('tr', null, h('th', { text: 'コース' }), h('th', { text: '人数' }))),
          h('tbody', null, sum.size ? [...sum].map(([id, n]) => h('tr', null, h('td', { text: courseName(id) }), h('td', { text: n }))) : h('tr', null, h('td', { colspan: 2, text: 'コースの予約はありません' }))))));
      }
    } else {
      const hrs = []; for (let x = fromH; x < toH; x++) hrs.push(x);
      const tableEl = h('table', null, h('thead', null, h('tr', null, h('th', { text: 'テーブル' }), hrs.map((x) => h('th', { colspan: 2, text: x + ':00' })))));
      const tb = h('tbody');
      for (const t of S.boot.tables) {
        const tr = h('tr', null, h('td', { text: t.name + '（' + capText(t) + '）' }));
        const mine = list.filter((x) => x.tableIds.includes(t.id)).sort((a, b) => a.time.localeCompare(b.time));
        let slot = fromH * 2;
        for (const x of mine) {
          const st = Math.max(fromH * 2, Math.floor(toMin(x.time) / 30)), en = Math.min(toH * 2, Math.ceil((toMin(x.time) + x.stayMin) / 30));
          if (st < slot || en <= st) continue;
          for (; slot < st; slot++) tr.append(h('td'));
          tr.append(h('td', { colspan: en - st, style: 'background:#ddd', text: x.time + ' ' + nm(x.customer) + ' 様 ' + guestsText(x) + (opt['来店回数'] && x.customer ? '(' + x.customer.visits + ')' : '') + (opt['予約タグ'] && x.tags.length ? ' ' + x.tags.join('・') : '') }));
          slot = en;
        }
        for (; slot < toH * 2; slot++) tr.append(h('td'));
        tb.append(tr);
      }
      tableEl.append(tb); sheet.append(tableEl); area.append(sheet);
    }
    let pg = document.getElementById('page-size');
    if (pg) pg.remove();
    // 用紙の向き（CSPでstyle要素を足せないため、印刷の向きは印刷の画面で選んでもらう）
    if (paper === 'A4・ヨコ') toast('印刷の画面で「横」を選んでください');
    L._log('印刷', date); persist().catch(() => {});
  }

  // ---------- CSVダウンロード ----------
  // トレタなどの顧客CSVを取り込む（ファイルはこの端末の中だけで読む。外へは送らない）
  // トレタのCSVの取り込み（顧客・予約）。kind で中身を切り替える
  const IMPORTS = {
    customers: {
      title: 'トレタの顧客データを取り込む', noun: 'お客様', fields: () => C.IMPORT_FIELDS, guess: (hd) => C.guessImportMap(hd),
      need: ['lastName', 'firstName', 'lastKana', 'firstKana', 'phone'], needMsg: 'お名前か電話番号の列を、どこかに当てはめてください',
      intro: 'トレタの管理画面で書き出した「顧客」のCSVかExcel（.xlsx）のファイルを選んでください。ファイルはこの端末の中だけで読み、外には送りません。取り込んだあと、CSVのファイルは消してください。',
      rule: '同じお客様（トレタの顧客ID、または同じ電話番号でお名前が合う方）は、1人にまとめます。CSVの空の欄で、今入っている情報は消しません。取り込む前の台帳は、念のため自動の控えに預け直します。',
      run: (body, m) => L.importCustomers(body, m),
      done: (r) => '取り込みました：新しく ' + r.added + '件・まとめた（更新） ' + r.updated + '件・飛ばした ' + r.skipped + '件',
    },
    reservations: {
      title: 'トレタの予約データを取り込む', noun: '予約', fields: () => C.RES_IMPORT_FIELDS, guess: (hd) => C.guessResMap(hd),
      need: ['start'], needMsg: '「予約時間」の列を、「予約の日時」に当てはめてください',
      intro: 'トレタの管理画面で書き出した「予約」のExcel（.xlsx）かCSVのファイルを選んでください。先に「トレタの顧客データを取り込む」と、設定のテーブル（トレタと同じ名前）を済ませておくと、お客様とテーブルがそのままつながります。ファイルはこの端末の中だけで読み、外には送りません。取り込んだあと、CSVのファイルは消してください。',
      rule: 'ファイルは何個でもまとめて選べます（1日ずつ・1か月ずつ書き出したものを一度に）。「過去の予約も取り込む」に印を付けると、過去の予約を来店・キャンセルの記録として入れます（トレタから取り込んだお客様の来店回数は二重に数えません）。印がない時は今日から先の予約だけを入れ、キャンセル・No Show・ご来店済みは入れません。同じ予約ID（トレタ）は、もう一度取り込んでも1件のままです。テーブルは名前でつなぎ、合わない時はウェイティングに入れます。取り込む前の台帳は、念のため自動の控えに預け直します。',
      run: (body, m, o) => L.importReservations(body, m, o),
      pastOption: true,
      // 中身の例として出してよい列（お客様の情報が入らない列だけ）
      sample: ['start', 'end', 'cancel', 'visit', 'source', 'sourceKey', 'webRef', 'tables', 'courses'],
      done: (r) => '取り込みました：新しく ' + (r.added || 0) + '件・入れ替え ' + (r.updated || 0) + '件' + (r.first ? '（' + r.first.replace(/-/g, '/') + ' 〜 ' + r.last.replace(/-/g, '/') + ' の予約）' : '')
        + (r.pastVisits || r.pastCancels ? '。そのうち過去の来店 ' + (r.pastVisits || 0) + '件・過去のキャンセル／No Show ' + (r.pastCancels || 0) + '件' : '')
        + '。取り込まなかった予約：過去 ' + (r.past || 0) + '件・キャンセル／No Show ' + (r.cancelled || 0) + '件・ご来店済み ' + (r.visited || 0) + '件・読めなかった ' + (r.skipped || 0) + '件'
        + (r.noTable ? '。テーブルが決まっていない予約 ' + r.noTable + '件（ウェイティング）' : '') + (r.noStaff ? '。担当者が空の予約 ' + r.noStaff + '件（そのうちネット予約 ' + r.noStaffWeb + '件）' : '') + (r.overlaps ? '。テーブルが重なる予約 ' + r.overlaps + '件（予約台帳の！で確かめてください）' : ''),
    },
  };
  // Excel（.xlsx）の圧縮を戻す（ブラウザの機能を使う。外へは送らない）
  async function inflateRaw(u8) {
    if (typeof DecompressionStream === 'undefined') throw new Error('この端末のブラウザではExcelのファイルが読めません。iPad・iPhoneを新しくするか、トレタで「CSV」で書き出してください');
    const out = await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    return new Uint8Array(out);
  }
  // CSV・Excel のどちらでも、表（行の並び）にして返す
  async function readTable(file) {
    if (file.size > 30 * 1024 * 1024) throw new Error('ファイルが大きすぎます（30MBまで）');
    const buf = await file.arrayBuffer(), u8 = new Uint8Array(buf);
    if (u8[0] === 0x50 && u8[1] === 0x4b) return C.readXlsx(u8, inflateRaw);
    if (u8[0] === 0xd0 && u8[1] === 0xcf) throw new Error('古い形のExcel（.xls）は読めません。トレタで「.xlsx」か「CSV」で書き出すか、Numbers・Excelで「.xlsx」か「CSV」に保存し直してください');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { text = new TextDecoder('shift_jis').decode(buf); }
    return C.parseCsv(text);
  }
  function importSection(kind) {
    const K = IMPORTS[kind || 'customers'];
    // ファイルは何個でもまとめて選べる（トレタで1日ずつ・1か月ずつ書き出したファイルを一度に入れる）
    const fileIn = h('input', { type: 'file', multiple: true, accept: '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const area = h('div');
    const go = (fn) => async () => { try { await fn(); } catch (e) { fail(e); } };
    const norm = (x) => String(x || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    fileIn.addEventListener('change', async () => {
      area.replaceChildren();
      const list = [...(fileIn.files || [])];
      if (!list.length) return;
      try {
        area.replaceChildren(h('p', { class: 'muted', text: list.length + '個のファイルを読んでいます…' }));
        const files = [], bad = [];
        for (const f of list) {
          try {
            const rows = await readTable(f);
            // 見出しの行を探す（上に題名などの行があっても読めるように、最初の10行から列の名前が合う行を選ぶ）
            let hi = -1;
            for (let i = 0; i < Math.min(rows.length, 10); i++) {
              const n = K.fields().filter(([, , test]) => rows[i].some((x) => test(norm(x)))).length;
              if (n >= 3) { hi = i; break; }
            }
            if (hi < 0) hi = 0;
            const header = rows[hi] || [], body = rows.slice(hi + 1).filter((r) => r.some((x) => String(x || '').trim()));
            files.push({ name: f.name, header, body });
          } catch (e) { bad.push(f.name + '：' + e.message); }
        }
        const total = files.reduce((n, f) => n + f.body.length, 0);
        if (!total) throw new Error(K.noun + 'の行が見つかりません（見出しの行の下に' + K.noun + 'が並んだ、CSVかExcel（.xlsx）のファイルを選んでください）' + (bad.length ? '\n' + bad.join('\n') : ''));
        // 列の当てはめは最初のファイルで決め、見出しが同じファイルには同じ当てはめを使う（違うファイルは自動で当てはめる）
        const first = files.find((f) => f.body.length) || files[0];
        const map = K.guess(first.header);
        const opts = [['', '（入れない）'], ...K.fields().map(([k, label]) => [k, label])];
        const sels = first.header.map((name, j) => {
          const s0 = h('select', { 'aria-label': name + 'を入れる所' }, opts.map(([k, label]) => h('option', { value: k, text: label })));
          s0.value = map[j] || '';
          return s0;
        });
        const sameHead = (f) => f.header.length === first.header.length && f.header.every((x, j) => norm(x) === norm(first.header[j]));
        const mapOf = (f, m) => (sameHead(f) ? m : K.guess(f.header));
        const used = map.filter(Boolean).length;
        // うまく取り込めない時に確かめられるよう、お客様の情報が入らない列の中身を少しだけ見せる
        let pastCount = 0;
        const sampleBox = K.sample ? (() => {
          const lines = [];
          for (const k of K.sample) {
            const vals = [];
            for (const f of files) { const j = mapOf(f, map).indexOf(k); if (j >= 0) for (const r of f.body) vals.push(String(r[j] == null ? '' : r[j]).trim()); }
            if (!vals.length) continue;
            const uniq = [...new Set(vals.filter(Boolean))];
            const label = (K.fields().find(([x]) => x === k) || [, k])[1];
            lines.push(label + '：' + (uniq.slice(0, 5).map((x) => '「' + x.slice(0, 30) + '」').join(' ') || '（全部空）') + (uniq.length > 5 ? ' ほか' + (uniq.length - 5) + '種類' : '') + (vals.some((x) => !x) ? '・空 ' + vals.filter((x) => !x).length + '件' : ''));
          }
          const ds = [];
          for (const f of files) { const j = mapOf(f, map).indexOf('start'); if (j >= 0) for (const r of f.body) { const x = C.dateTimeIn(r[j]); if (x) ds.push(x.d); } }
          ds.sort();
          pastCount = ds.filter((x) => x < S.today).length;
          lines.unshift('予約の日付：' + (ds.length ? ds[0].replace(/-/g, '/') + ' 〜 ' + ds[ds.length - 1].replace(/-/g, '/') + '（読めた日付 ' + ds.length + '件・そのうち過去 ' + pastCount + '件・今日から先 ' + (ds.length - pastCount) + '件）' : '読めた日付がありません'));
          return h('details', null, h('summary', { text: '中身の例を見る（うまく取り込めない時に。お客様の情報は出しません）' }), h('ul', null, lines.map((x) => h('li', { text: x }))));
        })() : null;
        // 過去の予約も入れるか（予約の取り込みだけ）
        const pastCb = K.pastOption ? h('input', { type: 'checkbox', checked: pastCount > 0 }) : null;
        area.replaceChildren(...[
          h('p', { text: (files.length > 1 ? 'ファイル ' + files.length + '個' : '「' + first.name + '」') + '：' + K.noun + ' ' + total + '件・列 ' + first.header.length + '個（そのうち ' + used + '個を自動で当てはめました）' }),
          bad.length ? h('p', { class: 'err', text: '読めなかったファイル：' + bad.join('、') }) : null,
          h('details', { open: used < 10 }, h('summary', { text: '列の当てはめを確かめる・直す' }),
            h('div', { class: 'table-wrap', style: 'max-height:360px' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', { text: '列の名前' }), h('th', { text: '台帳の項目' }))),
              h('tbody', null, first.header.map((name, j) => h('tr', null, h('td', { text: name || '（見出しなし）' }), h('td', null, sels[j]))))))),
          sampleBox,
          pastCb ? h('label', { class: 'chk', style: 'margin:8px 0;display:flex;gap:6px;align-items:flex-start' }, pastCb,
            h('span', { text: '過去の予約も取り込む（来店・キャンセルの記録として入れます。トレタから取り込んだお客様の来店回数は、二重に数えません）' })) : null,
          h('p', { class: 'hint', text: K.rule }),
          h('div', { class: 'actions' }, h('button', { class: 'primary', text: files.length > 1 ? 'この' + files.length + '個のファイルを取り込む' : 'このファイルを取り込む', onclick: go(async () => {
            const m = sels.map((s0) => s0.value);
            if (!m.some((k) => K.need.includes(k))) throw new Error(K.needMsg);
            const past = !!(pastCb && pastCb.checked);
            if (!(await ask(K.noun + 'を取り込みます', total + '件の' + K.noun + 'を取り込みます' + (past ? '（過去の予約も入れます）' : '') + '。\n取り込んだ内容は、ほかの端末にも届きます。', { ok: '取り込む' }))) return;
            if (acct) { try { await acct.autoBackup(L.db, true); } catch (e) { /* つながっていない時は、この端末の今日の控えが残る */ } }
            area.replaceChildren(h('p', { class: 'muted', text: '取り込んでいます…（件数が多いと少し時間がかかります）' }));
            await new Promise((r) => setTimeout(r, 50));
            const sum = { problems: [] };
            for (const f of files) {
              if (!f.body.length) continue;
              const r = K.run(f.body, mapOf(f, m), { past });
              for (const [k, v] of Object.entries(r)) {
                if (k === 'problems') sum.problems.push(...v.map((x) => (files.length > 1 ? f.name + '：' : '') + x));
                else if (k === 'first') { if (v && (!sum.first || v < sum.first)) sum.first = v; }
                else if (k === 'last') { if (v && (!sum.last || v > sum.last)) sum.last = v; }
                else if (typeof v === 'number') sum[k] = (sum[k] || 0) + v;
              }
            }
            await persist();
            S.boot = await api('GET', '/bootstrap'); // 予約の入力欄で選べる経路（Googleで予約など）を新しくする
            fileIn.value = '';
            area.replaceChildren(...[h('p', { text: K.done(sum) }),
              sum.problems.length ? h('details', null, h('summary', { text: '確かめてほしい行（' + sum.problems.length + '件）' }), h('ul', null, sum.problems.slice(0, 200).map((x) => h('li', { text: x })))) : null].filter(Boolean));
            toast('取り込みました');
          }) }))].filter(Boolean));
      } catch (e) { area.replaceChildren(h('p', { class: 'err', style: 'white-space:pre-wrap', text: e.message })); }
    });
    return h('div', { class: 'csv-sec' }, h('h3', { text: K.title }),
      h('p', { class: 'hint', text: K.intro }),
      h('div', { class: 'opts' }, fileIn), area);
  }

  async function renderCsv() {
    const box = $('#csv-body'); box.replaceChildren();
    const y = h('select', null, [-1, 0, 1].map((n) => { const v = +S.today.slice(0, 4) + n; return h('option', { value: v, text: v }); }));
    const m = h('select', null, Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1, text: i + 1 })));
    const d = h('select', null, Array.from({ length: 31 }, (_, i) => h('option', { value: i + 1, text: i + 1 })));
    y.value = +S.today.slice(0, 4); m.value = +S.today.slice(5, 7); d.value = +S.today.slice(8, 10);
    const dl = async (from, to, name) => {
      try {
        if (!(await ask('CSVを書き出します', 'このファイルには、お客様のお名前・電話番号が入ります。\nこの端末やお店のパソコンの中だけで使い、メールやAIなど外のサービスには送らないでください。', { ok: '書き出す' }))) return;
        const csv = L.reservationsCsv(from, to); await persist();
        const r = await shareOrDownload(name, new Blob([csv], { type: 'text/csv' }));
        if (r !== 'aborted') toast('書き出しました');
      } catch (e) { fail(e); }
    };
    const months = [];
    for (let i = -11; i <= 3; i++) months.push(C.ymAdd(S.today.slice(0, 7), i));
    const lastUpd = (ym) => { const xs = L.db.reservations.filter((r) => r.date.startsWith(ym)).map((r) => r.updatedAt).sort(); return xs.length ? new Date(xs[xs.length - 1]).toLocaleString('ja-JP') : '—'; };
    box.append(h('div', { class: 'csv-sec' }, h('h3', { text: '店舗、日別を指定してダウンロード' }),
      h('div', { class: 'opts' }, h('select', { disabled: true }, h('option', { text: S.boot.settings.storeName || 'この店舗' })), y, h('span', { text: '年' }), m, h('span', { text: '月' }), d, h('span', { text: '日' }),
        h('button', { class: 'primary', text: 'ダウンロード', onclick: () => { const s = y.value + '-' + pad(m.value) + '-' + pad(d.value); if (!C.isDate(s)) return toast('日付が正しくありません', true); dl(s, s, '予約_' + s + '.csv'); } }))),
    h('div', { class: 'csv-sec' }, h('h3', { text: '月別データをダウンロード' }),
      h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, ['ファイル名', '更新日', ''].map((x) => h('th', { text: x })))),
        h('tbody', null, months.reverse().map((ym) => h('tr', null, h('td', { text: ym.replace('-', '_') + '.csv' }), h('td', { text: lastUpd(ym) }),
          h('td', null, h('button', { class: 'primary', text: 'ダウンロード', onclick: () => dl(ym + '-01', C.addDays(C.ymAdd(ym, 1) + '-01', -1), ym.replace('-', '_') + '.csv') })))))))),
    importSection('customers'),
    importSection('reservations'),
    h('div', { class: 'csv-sec' }, h('h3', { text: 'レジ連携用CSV（お名前・電話番号は入りません）' }), h('p', { class: 'hint', text: 'レジ（POS）のデータと突き合わせて、お客様ごとの注文の傾向を分析する時に使います。' }),
      (() => { const a = h('input', { type: 'date', value: S.today.slice(0, 8) + '01' }), b = h('input', { type: 'date', value: S.today }); return h('div', { class: 'opts' }, a, h('span', { text: '〜' }), b, h('button', { text: '書き出す', onclick: async () => { try { const csv = L.posLinkCsv(a.value, b.value); await persist(); const r = await shareOrDownload('レジ連携用_' + a.value + '_' + b.value + '.csv', new Blob([csv], { type: 'text/csv' })); if (r !== 'aborted') toast('書き出しました'); } catch (e) { fail(e); } } })); })()));
  }

  // ---------- ウェブ予約ウィジェット（インターネット上の受け口が要るため、まだ使えない） ----------
  async function renderWidget() {
    $('#widget-body').replaceChildren(h('div', { class: 'csv-sec' },
      h('p', { text: 'お店のホームページやGoogleマップに「ウェブ予約」の窓口を置く機能です。' }),
      h('p', { text: 'お客様のスマホから予約を受けるには、インターネット上に受け口（予約を受け取って、iPadへ暗号化して届ける場所）が必要です。この台帳はお客様の情報をiPadの外に置かない作りのため、受け口を用意するまで、この機能は使えません。' }),
      h('p', { class: 'hint', text: '受け口の作り方・守り方・費用・手順は、手順書「インターネットの受け口が要る機能」（予約台帳のフォルダの「2026-11-25_手順書_インターネットの受け口が要る機能.md」）にまとめています。' }),
      h('div', { class: 'pie empty', style: 'width:280px;height:200px;border-radius:6px', text: 'ウィジェットのプレビュー（準備中）' })));
  }

  // ---------- 設定 ----------
  // 営業時間：トレタの「基本情報 - 営業時間」と同じ並び（滞在時間・リセットタイム・通常営業・曜日ごと）＋休業日
  const minText = (m) => (m >= 60 ? Math.floor(m / 60) + '時間' + (m % 60 ? m % 60 + '分' : '') : m + '分');
  // 今日から1年分の祝日（設定画面で見せる）
  function nextHolidays() {
    const out = [], end = C.addDays(S.today, 365);
    for (let d = S.today; d <= end; d = C.addDays(d, 1)) {
      const n = C.holidayName(d);
      if (n) out.push(d.slice(5).replace('-', '/') + '（' + WD[parseDate(d).getDay()] + '）' + n);
    }
    return out;
  }
  function hoursPanel(st, save) {
    const H = JSON.parse(JSON.stringify(st.hours || C.defaultHours(st)));
    H.week = H.week || {}; H.closedDates = H.closedDates || [];
    const SL = [['lunch', 'ランチ'], ['dinner', 'ディナー']];
    const WK = [['1', '月曜日'], ['2', '火曜日'], ['3', '水曜日'], ['4', '木曜日'], ['5', '金曜日'], ['6', '土曜日'], ['0', '日曜日']];
    const timeIn = (v, on) => { const el = h('input', { type: 'time', value: v || '', step: 900, class: 'hm-time' }); el.addEventListener('input', () => on(el.value)); return el; };
    const minSel = (v, list, on) => {
      const all = [...new Set([...list, v])].sort((a, b) => a - b);
      const el = h('select', null, all.map((m) => h('option', { value: m, text: m === 0 ? 'なし' : minText(m) })));
      el.value = String(v); el.addEventListener('change', () => on(+el.value)); return el;
    };
    const STAY = [15, 30, 45, 60, 75, 90, 105, 120, 150, 180, 210, 240, 300, 360], RESET = [0, 5, 10, 15, 20, 30, 45, 60];
    const pair = (k, label, kid) => h('div', { class: 'hm-cell' }, h('span', { class: 'hm-l', text: label + '：' }), kid);
    const line = (title, hint, kids) => h('div', { class: 'hm-row' }, h('div', { class: 'hm-t' }, h('b', { text: title }), hint ? h('div', { class: 'hint', text: hint }) : null), h('div', { class: 'hm-v' }, kids));
    const body = h('div');
    const draw = () => {
      const normal = (k) => {
        const v = H[k];
        const on = h('input', { type: 'checkbox', checked: !!v.on, onchange: (e) => { v.on = e.target.checked; draw(); } });
        return h('div', { class: 'hm-cell' }, h('span', { class: 'hm-l', text: (k === 'lunch' ? 'ランチ' : 'ディナー') + '：' }),
          h('label', { class: 'chk' }, on, '営業する'), v.on ? h('span', null, timeIn(v.open, (x) => { v.open = x; }), '〜', timeIn(v.close, (x) => { v.close = x; })) : h('span', { class: 'muted', text: 'お休み' }));
      };
      const wdCell = (wd, k) => {
        const w = H.week[wd] || (H.week[wd] = {});
        // 祝日・祝前日の欄は、何も決めていなければ「曜日のとおり」
        const special = wd === 'hol' || wd === 'prehol';
        const m = w[k] || { mode: special ? 'weekday' : 'normal' };
        const label = k === 'lunch' ? 'ランチ' : 'ディナー';
        if (!H[k].on) return pair(k, label, h('span', { class: 'muted', text: 'お休み' }));
        const modes = [['normal', '通常営業'], ['off', 'お休み'], ['custom', '時間を変える']];
        if (special) modes.unshift(['weekday', '曜日のとおり']);
        const sel = h('select', null, modes.map(([v, t]) => h('option', { value: v, text: t })));
        sel.value = m.mode;
        sel.addEventListener('change', () => {
          if (sel.value === (special ? 'weekday' : 'normal')) delete w[k];
          else if (sel.value === 'normal') w[k] = { mode: 'normal' };
          else if (sel.value === 'off') w[k] = { mode: 'off' };
          else w[k] = { mode: 'custom', open: H[k].open, close: H[k].close };
          draw();
        });
        return pair(k, label, h('span', null, sel, m.mode === 'custom' ? h('span', null, ' ', timeIn(m.open, (x) => { m.open = x; }), '〜', timeIn(m.close, (x) => { m.close = x; })) : null));
      };
      const dateIn = h('input', { type: 'date' });
      const closed = H.closedDates.slice().sort();
      body.replaceChildren(
        line('滞在時間', '1予約あたりのお客様の滞在時間。新しい予約の終わりの時刻に使います', SL.map(([k, l]) => pair(k, l, minSel(H[k].stay, STAY, (x) => { H[k].stay = x; })))),
        line('リセットタイム', '1予約あたりの片付け・準備の時間。新しい予約に入ります', SL.map(([k, l]) => pair(k, l, minSel(H[k].reset || 0, RESET, (x) => { H[k].reset = x; })))),
        line('通常営業', '営業時間をランチ／ディナーごとに決めます。曜日ごとにも変えられます', SL.map(([k]) => normal(k))),
        ...WK.map(([wd, name]) => line(name, null, SL.map(([k]) => wdCell(wd, k)))),
        line('祝日', '「曜日のとおり」なら、その日の曜日の営業になります。振替休日も祝日に入ります', SL.map(([k]) => wdCell('hol', k))),
        line('祝前日', '祝日の前の日。「曜日のとおり」なら、その日の曜日の営業になります', SL.map(([k]) => wdCell('prehol', k))),
        line('休業日', '年末年始・臨時休業などの日。その日は全部お休みになります', [
          h('div', { class: 'hm-chips' }, closed.length ? closed.map((d) => h('button', { type: 'button', class: 'hm-chip', text: d.replace(/-/g, '/') + '（' + WD[parseDate(d).getDay()] + '） ×', title: '外す', onclick: () => { H.closedDates = H.closedDates.filter((x) => x !== d); draw(); } })) : h('span', { class: 'muted', text: 'ありません' })),
          h('div', { class: 'hm-cell' }, dateIn, h('button', { type: 'button', text: '休業日を足す', onclick: () => { if (dateIn.value && !H.closedDates.includes(dateIn.value)) { H.closedDates.push(dateIn.value); draw(); } } }))]),
        line('これからの祝日', 'この台帳が自動で祝日と分かる日です（今日から1年分）', h('div', { class: 'hm-chips' }, nextHolidays().map((x) => h('span', { class: 'hm-chip hol', text: x })))));
    };
    draw();
    return h('div', { class: 'panel-box' }, h('h3', { text: '営業時間' }),
      h('p', { class: 'hint', text: 'ここで決めた時間の外の予約や、お休みの日の予約には「営業時間外」「休業日」の印が付きます。滞在時間とリセットタイムは、新しい予約を入れる時の初めの値になります（予約ごとに変えられます）。' }),
      body,
      h('div', { class: 'actions' }, h('span', { class: 'sep' }), h('button', { class: 'primary', type: 'button', text: '営業時間を保存', onclick: () => save({ hours: H }, '営業時間を保存しました') })));
  }
  async function renderSettings() {
    S.boot = await api('GET', '/bootstrap');
    const st = S.boot.settings, box = $('#set-body'); box.replaceChildren();
    const inp = (name, val, type, extra) => h('input', { name, value: val, type: type || 'text', ...(extra || {}) });
    const lab = (t, el) => h('label', null, t, el);
    const save = async (body, msg) => { try { S.boot = await api('PUT', '/settings', body); $('#store-name').textContent = S.boot.settings.storeName || 'OMOTENASI予約'; toast(msg || '保存しました'); renderSettings().catch(fail); } catch (err) { fail(err); } };

    const sform = h('form', { class: 'panel-box' }, h('h3', { text: 'お店' }),
      h('div', { class: 'row' }, lab('お店の名前（画面の左上に出ます）', inp('storeName', st.storeName))),
      h('div', { class: 'row' },
        lab('操作がない時に自動でロック（分）', inp('autoLockMin', st.autoLockMin, 'number', { min: 1, max: 1440 })),
        lab('お客様情報の保管年数（最後の予約から）', inp('retentionYears', st.retentionYears, 'number', { min: 1, max: 20 }))),
      h('div', { class: 'actions' }, h('span', { class: 'sep' }), h('button', { class: 'primary', text: '保存' })));
    sform.addEventListener('submit', (e) => {
      e.preventDefault(); const f = sform.elements, s = {};
      s.storeName = f.storeName.value; ['autoLockMin', 'retentionYears'].forEach((k) => { s[k] = +f[k].value; });
      save({ settings: s });
    });

    const hPanel = hoursPanel(st, save);
    const floors = S.boot.floors || [];
    const fPanel = h('div', { class: 'panel-box' }, h('h3', { text: 'フロア図（お店を上から見た図）' }),
      h('p', { class: 'hint', text: 'テーブル・壁・カウンター・トイレなどを、方眼の上に自由に置けます。予約台帳の「フロア図」で、使っている席と次の予約が図の上に出ます。' }),
      h('p', { text: floors.length ? floors.map((f) => f.name + '（' + f.items.filter((x) => x.kind === 'table').length + 'テーブル）').join('・') : 'まだ作っていません' }),
      h('div', { class: 'actions' }, h('span', { class: 'sep' }), h('button', { class: 'primary', type: 'button', text: floors.length ? 'フロア図を編集' : 'フロア図を作る', onclick: () => openFloorEditor().catch(fail) })));

    const tRows = h('tbody');
    const addTRow = (t) => tRows.append(h('tr', { 'data-id': t.id || '' },
      h('td', null, h('input', { value: t.name, 'data-k': 'name', 'aria-label': 'テーブルの名前' })),
      h('td', { class: 'small' }, h('input', { value: t.min || 1, type: 'number', min: 1, max: 200, 'data-k': 'min', 'aria-label': '最小人数' })),
      h('td', { class: 'small' }, h('input', { value: t.cap, type: 'number', min: 1, max: 200, 'data-k': 'cap', 'aria-label': '最大人数' })),
      h('td', null, h('input', { value: t.area, 'data-k': 'area', 'aria-label': 'エリア' })),
      h('td', null, (() => { const s = h('select', { 'data-k': 'smoke', 'aria-label': '喫煙' }, ['禁煙', '喫煙', ''].map((x) => h('option', { value: x, text: x || '—' }))); s.value = t.smoke || ''; return s; })()),
      h('td', { class: 'small' }, h('input', { value: t.pos, 'data-k': 'pos', 'aria-label': 'レジの席番号' })),
      h('td', null, h('button', { type: 'button', text: '↑', onclick: (e) => { const tr = e.target.closest('tr'); if (tr.previousElementSibling) tr.parentNode.insertBefore(tr, tr.previousElementSibling); } }), h('button', { type: 'button', text: '外す', onclick: (e) => e.target.closest('tr').remove() }))));
    S.boot.tables.forEach(addTRow);
    const tPanel = h('div', { class: 'panel-box' }, h('h3', { text: 'テーブル（予約台帳の上から順に並びます）' }),
      h('p', { class: 'hint', text: '定員は「最小-最大」の人数です。人数が最小より少ないと「席過剰」、最大より多いと「席不足」の印が付きます。「レジの席番号」は、レジのデータとつなぐ時に使います。外したテーブルの予約はウェイティングに移ります。' }),
      h('div', { class: 'table-wrap' }, h('table', { class: 'tbl edit-table' }, h('thead', null, h('tr', null, ['名前', '最小', '最大', 'エリア', '喫煙', 'レジの席番号', ''].map((x) => h('th', { text: x })))), tRows)),
      h('div', { class: 'actions' }, h('button', { type: 'button', text: '＋ テーブルを足す', onclick: () => addTRow({ name: '', min: 1, cap: 4, area: '', pos: '', smoke: '禁煙' }) }), h('span', { class: 'sep' }),
        h('button', { class: 'primary', type: 'button', text: 'テーブルを保存', onclick: () => save({ tables: $$('tr', tRows).map((tr) => ({ id: tr.dataset.id, name: $('[data-k=name]', tr).value, min: +$('[data-k=min]', tr).value, cap: +$('[data-k=cap]', tr).value, area: $('[data-k=area]', tr).value, smoke: $('[data-k=smoke]', tr).value, pos: $('[data-k=pos]', tr).value })) }, 'テーブルを保存しました') })));

    const kRows = h('tbody');
    const addKRow = (c) => kRows.append(h('tr', { 'data-id': c.id || '' },
      h('td', null, h('input', { value: c.name, 'data-k': 'name', 'aria-label': 'コース名' })), h('td', { class: 'small' }, h('input', { value: c.price, type: 'number', min: 0, 'data-k': 'price', 'aria-label': '金額' })),
      h('td', null, h('button', { type: 'button', text: '外す', onclick: (e) => e.target.closest('tr').remove() }))));
    S.boot.courses.forEach(addKRow);
    const kPanel = h('div', { class: 'panel-box' }, h('h3', { text: 'コース' }),
      h('div', { class: 'table-wrap' }, h('table', { class: 'tbl edit-table' }, h('thead', null, h('tr', null, ['コース名（レジの商品名と同じにすると、あとでつなぎやすい）', '金額（1人）', ''].map((x) => h('th', { text: x })))), kRows)),
      h('div', { class: 'actions' }, h('button', { type: 'button', text: '＋ コースを足す', onclick: () => addKRow({ name: '', price: 0 }) }), h('span', { class: 'sep' }),
        h('button', { class: 'primary', type: 'button', text: 'コースを保存', onclick: () => save({ courses: $$('tr', kRows).map((tr) => ({ id: tr.dataset.id, name: $('[data-k=name]', tr).value, price: +$('[data-k=price]', tr).value || 0 })) }, 'コースを保存しました') })));

    // 担当者・予約タグ・お客様属性：テーブルやコースと同じく、1行ずつ足して・外して・並べ替える
    const listBox = (title, key, hint, cur, maxLen) => {
      const rows = h('tbody');
      const addRow = (val, focus) => {
        const input = h('input', { value: val, maxlength: maxLen, 'data-k': 'name', 'aria-label': title + 'の名前' });
        rows.append(h('tr', null, h('td', null, input),
          h('td', { class: 'btns' }, h('button', { type: 'button', text: '↑', 'aria-label': '上へ', onclick: (e) => { const tr = e.target.closest('tr'); if (tr.previousElementSibling) tr.parentNode.insertBefore(tr, tr.previousElementSibling); } }),
            h('button', { type: 'button', text: '外す', onclick: (e) => e.target.closest('tr').remove() }))));
        if (focus) input.focus();
      };
      cur.forEach((x) => addRow(x));
      const collect = () => $$('[data-k=name]', rows).map((x) => x.value.trim()).filter(Boolean);
      return h('div', { class: 'panel-box' }, h('h3', { text: title }), h('p', { class: 'hint', text: hint + '。上から順に選択肢として並びます。' }),
        h('div', { class: 'table-wrap' }, h('table', { class: 'tbl edit-table' }, h('thead', null, h('tr', null, h('th', { text: '名前' }), h('th'))), rows)),
        h('div', { class: 'actions' }, h('button', { type: 'button', text: '＋ ' + title + 'を足す', onclick: () => addRow('', true) }), h('span', { class: 'sep' }),
          h('button', { class: 'primary', type: 'button', text: title + 'を保存', onclick: () => {
            const list = collect(), dup = list.filter((x, i) => list.indexOf(x) !== i);
            if (dup.length) { toast('「' + dup[0] + '」が2つあります。どちらかを外してください', true); return; }
            save({ [key]: list }, title + 'を保存しました');
          } })));
    };
    const fLabel = h('input', { value: S.boot.free.label }), fOpts = h('textarea', { rows: 4, value: S.boot.free.options.join('\n') });
    const freeBox = h('div', { class: 'panel-box' }, h('h3', { text: '自由設定欄' }), h('p', { class: 'hint', text: '予約ごとに選べる項目を、お店で自由に決められます（例：「来店のきっかけ」→ 紹介／チラシ／Instagram）。選択肢を空にすると、予約の入力欄に出ません。' }),
      h('div', { class: 'row' }, h('label', null, '項目の名前', fLabel), h('label', null, '選択肢（1行に1つ）', fOpts)),
      h('div', { class: 'actions' }, h('span', { class: 'sep' }), h('button', { class: 'primary', type: 'button', text: '保存', onclick: () => save({ free: { label: fLabel.value, options: fOpts.value.split('\n').map((x) => x.trim()).filter(Boolean) } }) })));
    box.append(sform, hPanel, tPanel, fPanel, kPanel,
      listBox('担当者', 'staff', '予約を確定する時に選ぶスタッフの名前', S.boot.staff, 30),
      listBox('予約タグ', 'resTags', '予約に付ける印（例：ケーキ用意、お誕生日）', S.boot.resTags, 20),
      listBox('お客様属性', 'custAttrs', 'お客様に付ける印（例：VIP、要注意、常連さま）', S.boot.custAttrs, 20), freeBox);
  }

  // ---------- 安全・バックアップ（アカウントの形） ----------
  async function renderSecurityAccount() {
    const box = $('#sec-body'); box.replaceChildren();
    const pw = (ph) => h('input', { type: 'password', autocomplete: 'off', placeholder: ph || '' });
    const lab = (t, el) => h('label', null, t, el);
    const panel = (title, ...kids) => h('div', { class: 'panel-box' }, h('h3', { text: title }), ...kids);
    const run = (fn) => async () => { try { touch(); await fn(); } catch (e) { fail(e.code === 'offline' ? new Error('インターネットにつながっている時にお試しください') : e); } };

    const n = acct.pending.length;
    const info = panel('アカウントと保存場所',
      h('dl', { class: 'kvs' },
        h('dt', { text: 'ID（メールアドレス）' }), h('dd', { text: acct.email }),
        h('dt', { text: '保存場所' }), h('dd', { text: 'この端末の中と、インターネット上の置き場所（Cloudflare）。どちらも暗号化したままで、置き場所の会社にも作った人にも読めません。' }),
        h('dt', { text: '受け口とそろえた時刻' }), h('dd', { text: SY.at ? new Date(SY.at).toLocaleString('ja-JP') : 'まだです' }),
        h('dt', { text: 'まだ送れていない変更' }), h('dd', { text: n ? n + '件（インターネットにつながると自動で送ります）' : 'ありません' })),
      h('div', { class: 'actions' }, h('button', { type: 'button', text: '今すぐそろえる', onclick: run(async () => { await syncNow(); toast(SY.err ? 'そろえられませんでした' : 'そろえました', !!SY.err); renderSecurityAccount().catch(fail); }) })));

    // 指紋・顔で開く（この端末だけ）
    const bioPanel = panel('指紋・顔で開く（この端末だけ）', h('p', { class: 'hint', text: '確かめています…' }));
    (async () => {
      const [ok, st] = await Promise.all([acct.bioAvailable(), acct.bioState()]);
      const kids = [h('h3', { text: '指紋・顔で開く（この端末だけ）' })];
      const note = h('p', { class: 'hint', text: 'ロックを開く時に、パスワードの代わりに指紋や顔で開けます。安全のため、' + A.BIO_DAYS + '日に1回はパスワードを求めます。パスワードを変えた時・この端末からログアウトした時・端末の一覧から外した時は、自動で切れます。指紋や顔が合わない時は端末の暗証番号でも開けるため、端末の暗証番号をスタッフと共有している端末ではオンにしないでください。' });
      if (st.on) {
        kids.push(h('dl', { class: 'kvs' },
          h('dt', { text: '今の状態' }), h('dd', { text: 'オン（' + new Date(st.since).toLocaleDateString('ja-JP') + 'から）' }),
          h('dt', { text: '次にパスワードが要る日' }), h('dd', { text: st.expired ? '今（次に開く時はパスワードで）' : new Date(st.until).toLocaleDateString('ja-JP') + 'ごろ（それまでにパスワードで開くと、そこから' + A.BIO_DAYS + '日のびます）' })),
        note,
        h('div', { class: 'actions' }, h('span', { class: 'sep' }), h('button', { type: 'button', text: 'オフにする', onclick: run(async () => {
          await acct.disableBio(); L._log('指紋・顔で開くをオフ'); await persist();
          toast('オフにしました。端末の「パスワード」の設定に残った鍵（OMOTENASI予約）は、そこから消せます');
          renderSecurityAccount().catch(fail);
        }) })));
      } else if (!ok) {
        kids.push(h('p', { class: 'hint', text: 'この端末（このブラウザ）では使えません。新しめのiPhone・iPad・Mac・Androidで、指紋や顔の確認をオンにしていると使えます。' }));
      } else {
        const bp = pw('今のパスワード');
        kids.push(note, h('p', { class: 'hint', text: 'オンにすると、端末が「パスキーを保存しますか」と聞いてきます。「続ける」や「保存」を押し、指紋か顔で確かめてください。' }),
          h('div', { class: 'row' }, lab('今のパスワード（確かめのため）', bp)),
          h('div', { class: 'actions' }, h('span', { class: 'sep' }), h('button', { class: 'primary', type: 'button', text: '次へ', onclick: run(async () => {
            if (!bp.value) throw new Error('今のパスワードを入れてください');
            const prep = await acct.prepareBio(bp.value); bp.value = '';
            const err = h('p', { class: 'err', role: 'alert' });
            bioPanel.replaceChildren(h('h3', { text: '指紋・顔で開く（この端末だけ）' }),
              h('p', { class: 'hint', text: 'パスワードを確かめました。下のボタンを押し、端末の「パスキーを保存しますか」で「続ける」や「保存」を押して、指紋か顔で確かめてください。' }),
              err, h('div', { class: 'actions' }, bioButton(prep, '指紋・顔で確かめる', err, async () => {
                L._log('指紋・顔で開くをオン'); await persist();
                toast('オンにしました。次からは、ロックの画面で「指紋・顔で開く」を押してください');
                renderSecurityAccount().catch(fail);
              }), h('button', { type: 'button', text: 'やめる', onclick: () => { prep.dkExt = null; renderSecurityAccount().catch(fail); } })));
          }) })));
      }
      bioPanel.replaceChildren(...kids);
    })().catch((e) => { bioPanel.replaceChildren(h('h3', { text: '指紋・顔で開く（この端末だけ）' }), h('p', { class: 'hint', text: e.message })); });

    const o = pw(), n1 = pw(), n2 = pw();
    const pwPanel = panel('パスワードを変える',
      h('div', { class: 'row' }, lab('今のパスワード', o), lab('新しいパスワード（' + A.MIN_PASS + '文字以上）', n1), lab('もう一度', n2)),
      h('p', { class: 'hint', text: '変えると、ほかの端末は新しいパスワードで開き直しになります。インターネットにつながっている時だけ変えられます。' }),
      h('div', { class: 'actions' }, h('span', { class: 'sep' }), h('button', { class: 'primary', type: 'button', text: '変える', onclick: run(async () => {
        if (n1.value !== n2.value) throw new Error('確認用のパスワードが一致しません');
        await acct.changePassword(o.value, n1.value);
        L._log('パスワードを変更'); await persist();
        o.value = n1.value = n2.value = '';
        toast('パスワードを変えました。ほかの端末では新しいパスワードで開き直してください（指紋・顔で開く設定は、オンにし直してください）');
        renderSecurityAccount().catch(fail);
      }) })));

    const rp = pw('今のパスワード'), rcOut = h('div');
    const slotSel = h('select', { 'aria-label': 'どちらの復旧コード' }, h('option', { value: '1', text: '1つ目（お店で保管）' }), h('option', { value: '2', text: '2つ目（信頼できる人に預けた）' }));
    const rcPanel = panel('復旧コードを作り直す',
      h('p', { class: 'hint', text: '復旧コードは2つあり、どちらか1つあれば戻せます。なくした時や、だれかに見られたかもしれない時は、その1つを作り直します。作り直すと、その前の復旧コードは使えなくなります（もう1つはそのまま使えます）。' }),
      h('div', { class: 'row' }, lab('作り直す復旧コード', slotSel), lab('今のパスワード', rp)), rcOut,
      h('div', { class: 'actions' }, h('span', { class: 'sep' }), h('button', { type: 'button', text: '作り直す', onclick: run(async () => {
        const slot = +slotSel.value;
        if (!(await ask('復旧コードを作り直します', (slot === 2 ? '2つ目（信頼できる人に預けた）' : '1つ目（お店で保管）') + 'の復旧コードを作り直します。前のものは使えなくなるので、古い紙は細かく破って捨ててください。', { ok: '作り直す' }))) return;
        const { recoveryCode } = await acct.newRecoveryCode(rp.value, slot);
        rp.value = '';
        L._log('復旧コード' + slot + 'を作り直し'); await persist();
        rcOut.replaceChildren(h('p', { class: 'rc-code', text: recoveryCode }),
          h('button', { type: 'button', text: '🖨 緊急キットを印刷する', onclick: () => printKit(acct.email, { [slot]: recoveryCode }) }),
          h('p', { class: 'warn-box', text: '印刷するか紙に書き写して、安全な場所に保管してください。この画面を閉じると、二度と出ません。' }));
      }) })));

    const devBox = h('div', { class: 'hint', text: '読み込んでいます…' });
    const devPanel = panel('ログインしている端末', devBox,
      h('p', { class: 'hint', text: 'なくした端末や、もう使わない端末は「外す」を押してください。その端末では台帳が開けなくなります（その端末の中の台帳は暗号化されたままです）。' }));
    acct.devices().then((list) => {
      devBox.replaceChildren(h('table', { class: 'tbl' }, h('tbody', null, list.map((d) => h('tr', null,
        h('td', { text: d.name + (d.current ? '（この端末）' : '') }), h('td', { class: 'muted', text: '最後に使った日 ' + new Date(d.lastSeen).toLocaleDateString('ja-JP') }),
        h('td', null, d.current ? null : h('button', { type: 'button', class: 'danger', text: '外す', onclick: run(async () => {
          if (!(await ask('端末を外します', '「' + d.name + '」では、台帳が開けなくなります。', { ok: '外す' }))) return;
          await acct.removeDevice(d.id); L._log('端末を外す'); await persist(); toast('外しました'); renderSecurityAccount().catch(fail);
        }) })))))));
    }).catch((e) => { devBox.textContent = e.code === 'offline' ? 'インターネットにつながっている時に表示します' : e.message; });

    const snaps = await acct.snapshots();
    const last = L.db.lastBackupAt;
    // 控えの指定：'s:日付'＝受け口の自動の控え、'l:日付'＝この端末の控え
    const loadPick = (v) => (v.startsWith('s:') ? acct.loadServerBackup(v.slice(2)) : acct.loadSnapshot(v.slice(2)));
    const pickName = (v) => (v.startsWith('s:') ? '自動の控え（' : 'この端末の控え（') + v.slice(2) + '）';
    const doExport = async (pick) => {
      try {
        const text = pick ? await acct.exportBackup(await loadPick(pick)) : await acct.exportBackup(L.db);
        const r = await shareOrDownload('OMOTENASI予約_' + (pick ? pick.slice(2) : C.localDate()) + '.yoyaku', new Blob([text], { type: 'application/octet-stream' }));
        if (r === 'aborted') return;
        if (!pick) { L.db.lastBackupAt = new Date().toISOString(); L._log('バックアップを書き出し'); await persist(); }
        toast('書き出しました。iPadの外（Macや外付け）にも置いてください');
        renderSecurityAccount().catch(fail);
      } catch (err) { fail(err); }
    };
    const restorePick = run(async () => {
      const v = pickSel.value;
      if (!v) throw new Error('戻す控えを選んでください');
      if (!(await ask('控えから戻します', '今の台帳を「' + pickName(v) + '」の中身で置き換えます。ほかの端末の台帳も置き換わります。\n今の台帳は、念のため今日の自動の控えとして預け直してから置き換えます。', { ok: '戻す' }))) return;
      const db = await loadPick(v);
      try { await acct.autoBackup(L.db, true); } catch (e) { /* つながっていない時は、この端末の今日の控えが残る */ }
      L = new C.Ledger(db); L._log('控えから戻す', v.slice(2)); await persist();
      toast('戻しました'); await enter();
    });
    const localGroup = h('optgroup', { label: 'この端末の控え' }, snaps.map((d) => h('option', { value: 'l:' + d, text: d })));
    const serverGroup = h('optgroup', { label: '自動の控え（インターネット上）' });
    const pickSel = h('select', { 'aria-label': '控えの日付' }, serverGroup, localGroup);
    const autoInfo = h('dd', { text: '読み込み中…' });
    acct.serverBackups().then((list) => {
      serverGroup.replaceChildren(...list.map((x) => h('option', { value: 's:' + x.day, text: x.day })));
      if (list.length) pickSel.value = 's:' + list[0].day;
      autoInfo.textContent = list.length ? list.length + '日分（いちばん新しいのは ' + list[0].day + '）' : 'まだありません（インターネットにつながっている時に1日1回預けます）';
    }).catch((e) => { serverGroup.remove(); autoInfo.textContent = e.code === 'offline' ? 'インターネットにつながっている時に表示します' : e.message; });
    const fileIn = h('input', { type: 'file', accept: '.yoyaku,application/octet-stream,application/json,text/plain' });
    const passIn = pw('そのバックアップを書き出した時のパスワード（前の形なら合言葉）');
    const bPanel = panel('バックアップ',
      h('dl', { class: 'kvs' },
        h('dt', { text: '自動の控え（インターネット上）' }), autoInfo,
        h('dt', { text: 'この端末の控え' }), h('dd', { text: snaps.length ? snaps.length + '日分' : 'まだありません' }),
        h('dt', { text: '最後に書き出したファイル' }), h('dd', { text: last ? new Date(last).toLocaleString('ja-JP') : 'まだありません' })),
      h('p', { class: 'hint', text: '台帳まるごとの控えを、1日1回自動で取っています（暗号化したまま。インターネット上とこの端末の両方）。毎日の控えを60日分、それより前は月ごとに1つを12か月分残します。まちがえて消した時などは、下の「控えから戻す」で戻せます。' }),
      h('div', { class: 'actions' }, h('span', { class: 'muted', text: '控えから戻す・書き出す：' }), pickSel,
        h('button', { type: 'button', text: 'この控えを書き出す', onclick: () => doExport(pickSel.value || null) }),
        h('button', { type: 'button', class: 'danger', text: 'この控えに戻す', onclick: restorePick })),
      h('p', { class: 'hint', text: '念のため、月に1回は「バックアップを書き出す」でファイルにして、「ファイル」アプリやAirDropでiPadの外（Macなど）にも置いてください。ファイルは暗号化されたままで、書き出した時のパスワードがなければ読めません。' }),
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'button', text: 'バックアップを書き出す', onclick: () => doExport(null) })),
      h('details', { style: 'margin-top:10px' }, h('summary', { text: 'バックアップから戻す' }),
        h('p', { class: 'hint', text: '今の台帳を、バックアップの中身で置き換えます。置き換えた内容は、ほかの端末にも届きます。前の形（合言葉）のバックアップも戻せます。' }),
        h('div', { class: 'row' }, fileIn, passIn),
        h('div', { class: 'actions' }, h('span', { class: 'sep' }), h('button', { class: 'danger', type: 'button', text: '戻す', onclick: run(async () => {
          const f = fileIn.files && fileIn.files[0];
          if (!f) throw new Error('バックアップのファイルを選んでください');
          if (!(await ask('バックアップから戻します', '今の台帳を「' + f.name + '」の中身で置き換えます。ほかの端末の台帳も置き換わります。', { ok: '戻す' }))) return;
          const text = await f.text();
          let db = await A.openBackup(text, passIn.value);
          if (!db) db = await new V.Vault(V.memoryStorage()).importText(text, passIn.value); // 前の形（合言葉）のバックアップ
          // 置き換えた違いが、ふつうの変更として受け口に送られる
          L = new C.Ledger(db); L._log('バックアップから戻す'); await persist(); // base は前の台帳のまま → 違いがすべて変更になる
          toast('戻しました'); await enter();
        }) }))));

    const lg = await api('GET', '/log');
    const lPanel = h('details', { class: 'panel-box' }, h('summary', { text: '操作の記録（だれが何をしたかの目安。お客様の名前は記録しません）' }),
      h('div', { class: 'table-wrap', style: 'max-height:300px;margin-top:8px' }, h('table', { class: 'tbl' }, h('tbody', null, lg.log.map((x) => h('tr', null, h('td', { text: new Date(x.t).toLocaleString('ja-JP') }), h('td', { text: x.act }), h('td', { text: x.ref })))))));
    const lockPanel = panel('ロック・ログアウト',
      h('p', { class: 'hint', text: '席を離れる時は「ロックする」。この端末をもう使わない時は「この端末からログアウト」（この端末の中の台帳を消します。置き場所の台帳は残ります）。' }),
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'button', text: 'ロックする', onclick: () => lockNow('ロック') }), h('span', { class: 'sep' }),
        h('button', { class: 'danger', type: 'button', text: 'この端末からログアウト', onclick: run(async () => {
          await saving.catch(() => {}); await syncNow().catch(() => {});
          if (await gateLogout()) { L = null; base = null; clearInterval(SY.every); clearTimeout(SY.timer); showSync(); }
        }) })));
    box.append(info, bioPanel, pwPanel, rcPanel, devPanel, bPanel, lPanel, lockPanel);
  }

  async function renderSecurity() {
    if (acct) return renderSecurityAccount();
    const box = $('#sec-body'); box.replaceChildren();
    const inp = (name, type) => h('input', { name, type: type || 'password', autocomplete: 'off' });
    const lab = (t, el) => h('label', null, t, el);
    const pform = h('form', { class: 'panel-box', autocomplete: 'off' }, h('h3', { text: '合言葉を変える' }),
      h('div', { class: 'row' }, lab('今の合言葉', inp('oldPass')), lab('新しい合言葉（8文字以上）', inp('newPass')), lab('もう一度', inp('newPass2'))),
      h('div', { class: 'actions' }, h('span', { class: 'sep' }), h('button', { class: 'primary', text: '変える' })));
    pform.addEventListener('submit', async (e) => {
      e.preventDefault(); const f = pform.elements;
      try {
        if (f.newPass.value !== f.newPass2.value) throw new Error('確認用の合言葉が一致しません');
        touch(); L._log('合言葉を変更'); await saving.catch(() => {});
        await vault.changePass(f.oldPass.value, f.newPass.value, L.db);
        pform.reset(); toast('合言葉を変えました。新しい合言葉を紙に控え、バックアップも書き出し直してください');
      } catch (err) { fail(err); }
    });
    const lg = await api('GET', '/log');
    const snaps = await vault.snapshots();
    const last = L.db.lastBackupAt;
    const doExport = async (snap) => {
      try {
        const text = await vault.exportText(snap);
        const r = await shareOrDownload('OMOTENASI予約_' + (snap || C.localDate()) + '.yoyaku', new Blob([text], { type: 'application/octet-stream' }));
        if (r === 'aborted') return;
        if (!snap) { L.db.lastBackupAt = new Date().toISOString(); L._log('バックアップを書き出し'); await persist(); }
        toast('書き出しました。iPadの外（Macや外付け）にも置いてください');
        renderSecurity().catch(fail);
      } catch (err) { fail(err); }
    };
    const snapSel = h('select', { 'aria-label': '控えの日付' }, snaps.map((d) => h('option', { value: d, text: d })));
    const fileIn = h('input', { type: 'file', accept: '.yoyaku,application/octet-stream,application/json,text/plain' });
    const passIn = h('input', { type: 'password', placeholder: 'そのバックアップを作った時の合言葉', autocomplete: 'off' });
    const bPanel = h('div', { class: 'panel-box' }, h('h3', { text: '保存場所とバックアップ' }),
      h('dl', { class: 'kvs' },
        h('dt', { text: '保存場所' }), h('dd', { text: 'このiPad（このブラウザ）の中。暗号化して保存しています。' }),
        h('dt', { text: '勝手に消されない設定' }), h('dd', { text: S.persisted ? 'オン' : 'オフ（ホーム画面に追加したアイコンから開くと、オンになりやすくなります）' }),
        h('dt', { text: '最後のバックアップ' }), h('dd', { text: last ? new Date(last).toLocaleString('ja-JP') : 'まだありません' }),
        h('dt', { text: '毎日の控え' }), h('dd', { text: snaps.length ? snaps.length + '日分（14日分を残します）' : 'まだありません（明日以降の最初の保存で作られます）' })),
      h('p', { class: 'hint', text: 'iPadが壊れた・なくした・ブラウザのデータを消した時に備えて、週に1回はバックアップを書き出し、「ファイル」アプリやAirDropでiPadの外に置いてください。ファイルは暗号化されたままで、合言葉がなければ読めません。' }),
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'button', text: 'バックアップを書き出す', onclick: () => doExport(null) }),
        snaps.length ? snapSel : null, snaps.length ? h('button', { type: 'button', text: 'この日の控えを書き出す', onclick: () => doExport(snapSel.value) }) : null),
      h('details', { style: 'margin-top:10px' }, h('summary', { text: 'バックアップから戻す' }),
        h('p', { class: 'hint', text: '今の台帳は、その日の控えに残してから置き換えます。戻したあとは、そのバックアップを作った時の合言葉で開きます。' }),
        h('div', { class: 'row' }, fileIn, passIn),
        h('div', { class: 'actions' }, h('span', { class: 'sep' }), h('button', { class: 'danger', type: 'button', text: '戻す', onclick: async () => {
          try {
            const f = fileIn.files && fileIn.files[0];
            if (!f) throw new Error('バックアップのファイルを選んでください');
            if (!(await ask('バックアップから戻します', '今の台帳を「' + f.name + '」の中身で置き換えます。\n今の台帳は今日の控えに残ります。', { ok: '戻す' }))) return;
            const db = await vault.importText(await f.text(), passIn.value);
            L = new C.Ledger(db); L._log('バックアップから戻す'); await persist();
            toast('戻しました'); await enter();
          } catch (err) { fail(err); }
        } }))));
    const lPanel = h('details', { class: 'panel-box' }, h('summary', { text: '操作の記録（だれが何をしたかの目安。お客様の名前は記録しません）' }),
      h('div', { class: 'table-wrap', style: 'max-height:300px;margin-top:8px' }, h('table', { class: 'tbl' }, h('tbody', null, lg.log.map((x) => h('tr', null, h('td', { text: new Date(x.t).toLocaleString('ja-JP') }), h('td', { text: x.act }), h('td', { text: x.ref })))))));
    box.append(pform, bPanel, lPanel, h('div', { class: 'panel-box' }, h('h3', { text: 'ロック' }), h('p', { class: 'hint', text: '席を離れる時は、ロックしてください。開くには合言葉が要ります。' }), h('button', { class: 'primary', text: 'ロックする', onclick: () => lockNow('ロック') })));
  }

  start().catch((e) => { document.body.textContent = 'OMOTENASI予約を開けませんでした。（' + e.message + '）'; });
})();
