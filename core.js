'use strict';
// 予約台帳の決まり（予約・お客様・受付履歴・分析・CSV）。
// 保存や暗号化はしない（vault.js の役目）。iPadのブラウザでも、試験用のNodeでも同じものが動く。
(function (root) {
  const STATUSES = ['booked', 'seated', 'left', 'cancel', 'noshow'];
  const STATUS_NAME = { booked: '予約', seated: '来店中', left: '退店', cancel: '予約取消', noshow: 'No Show' }; // 変更履歴に残す時の名前
  const GONE = '（消去済み）'; // お客様の情報を消した後、変更履歴に残す文字
  const ACTIVE = new Set(['booked', 'seated', 'left']);
  const VISITED = new Set(['seated', 'left']);
  const SOURCES = ['電話', 'ウォークイン', 'ネット予約', 'LINE', 'その他'];
  const OLD_SOURCE = { 店頭: 'ウォークイン', 飛び込み: 'ウォークイン', ネット: 'ネット予約' };
  // 予約経路の名前（トレタの「かんたんネット予約」「Googleで予約」など）を、5つのまとめ（SOURCES）のどれかに当てはめる
  function chanGroup(x) {
    const t = String(x || '').normalize('NFKC');
    if (!t.trim()) return '電話';
    if (SOURCES.includes(t.trim())) return t.trim();
    if (/電話|tel|phone/i.test(t)) return '電話';
    if (/walk|ウォーク|飛び込み|店頭|来店/i.test(t)) return 'ウォークイン';
    if (/line/i.test(t)) return 'LINE';
    if (/web|ネット|yahoo|paypay|食べログ|tabelog|ぐるなび|gnavi|一休|ikyu|hot\s*pepper|ホットペッパー|google|retty|ozmall|オズモール|instagram|予約サイト/i.test(t)) return 'ネット予約';
    return 'その他';
  }
  // 分析の表で、経路を並べる順番（トレタの表と同じ順。ほかの名前はこの後ろに多い順）
  const CHANNEL_ORDER = ['ウォークイン', '電話', 'かんたんネット予約', 'Google検索', 'ネット予約', 'Googleで予約', 'PayPayグルメ:Yahoo'];
  const chanOf = (r) => r.channel || r.source || '未入力'; // 経路が空の予約は「その他」と分けて「未入力」に
  const DEFAULT_RES_TAGS = ['席指定', 'ケーキ用意', 'お子様連れ', 'ご接待', 'お誕生日', 'お祝い', 'VIP', '常連様'];
  const DEFAULT_CUST_ATTRS = ['VIP', '要注意', 'アレルギー', '無断キャンセルあり', '常連さま', '高単価', '低単価', 'スタッフ知人', '同業者', '取引先', '著名人', 'ワイン好き', '左利き'];
  // お客様の項目（名前・電話以外）と長さの上限
  const CUST_TEXT = { phone2: 30, company: 60, receiptName: 60, dept: 60, title: 60, email: 100, email2: 100, twitter: 100, facebook: 100, workZip: 10, workAddr: 200, homeZip: 10, homeAddr: 200, feature: 200, anniv: 60, allergy: 200, memo: 1000,
    workPhone: 30, birthday: 30, anniv2: 100, likes: 200, dislikes: 200, related: 200, gender: 10, smoking: 10, dm: 10 };
  const KEEP_LOG = 3000;
  const WALKIN = '0000';

  function bad(msg, status) { return Object.assign(new Error(msg), { status: status || 400 }); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function localDate(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function isDate(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(s + 'T00:00:00');
    return !isNaN(d) && localDate(d) === s;
  }
  function isTime(s) { return typeof s === 'string' && /^\d{2}:\d{2}$/.test(s) && +s.slice(0, 2) <= 29 && +s.slice(3) <= 59; }
  function toMin(t) { return +t.slice(0, 2) * 60 + +t.slice(3); }
  function toTime(m) { return pad(Math.floor(m / 60)) + ':' + pad(m % 60); }
  function str(v, max) { return (v == null ? '' : String(v)).normalize('NFC').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max || 200); }
  function int(v, lo, hi, name) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) throw bad(name + 'の値が正しくありません');
    return n;
  }
  function normPhone(s) { return str(s, 40).normalize('NFKC').replace(/\D/g, ''); }
  // 検索用：全角半角・ひらがなカタカナ・空白の違いを無視する
  function normText(s) {
    return str(s, 200).normalize('NFKC').toLowerCase().replace(/\s+/g, '')
      .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  }
  function newId(prefix) {
    const b = new Uint8Array(8);
    root.crypto.getRandomValues(b);
    return prefix + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  }
  function addDays(s, n) { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return localDate(d); }
  function ymOf(s) { return s.slice(0, 7); }
  function ymAdd(ym, n) { const d = new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1); return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
  function ymRange(from, to) {
    if (!/^\d{4}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}$/.test(to || '') || from > to) throw bad('期間が正しくありません');
    const out = [];
    for (let m = from; m <= to; m = ymAdd(m, 1)) { out.push(m); if (out.length > 13) throw bad('期間は最長13か月までです'); }
    return out;
  }
  function monday(s) { const d = new Date(s + 'T00:00:00'); return addDays(s, -((d.getDay() + 6) % 7)); }
  function acceptDate(r) { return localDate(new Date(r.createdAt)); }
  function splitName(full) {
    const parts = str(full, 60).split(/[\s　]+/).filter(Boolean);
    return [parts[0] || '', parts.slice(1).join(' ')];
  }

  // ---------- CSV を読む（" で囲んだ中の , や改行もそのまま） ----------
  function parseCsv(text) {
    const s = String(text || '').replace(/^﻿/, '');
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) {
        if (ch === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { row.push(f); f = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += ch;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows.filter((r) => r.some((x) => String(x).trim() !== ''));
  }

  // ---------- トレタの顧客CSV ----------
  // 列の見出しから、台帳のどの項目に入れるかを決める（本人が見せてくれたトレタの見出し：2026-11-28）
  const IMPORT_FIELDS = [
    ['toretaId', '顧客ID（トレタ）', (n) => n.includes('顧客id')],
    ['lastKana', 'せい', (n) => /^姓\((かな|カナ|ふりがな|フリガナ)/.test(n)],
    ['firstKana', 'めい', (n) => /^名\((かな|カナ|ふりがな|フリガナ)/.test(n)],
    ['lastName', '姓', (n) => n === '姓'],
    ['firstName', '名', (n) => n === '名'],
    ['visits', '来店回数', (n) => n.startsWith('来店回数')],
    ['cancels', 'キャンセル数', (n) => n.startsWith('キャンセル')],
    ['noshows', 'No Showの数', (n) => n.includes('noshow')],
    ['phone', '携帯番号1', (n) => n === '電話番号1' || n === '電話番号'],
    ['phone2', '携帯番号2', (n) => n === '電話番号2'],
    ['email', 'メールアドレス1', (n) => n === 'メールアドレス1' || n === 'メールアドレス'],
    ['email2', 'メールアドレス2', (n) => n === 'メールアドレス2'],
    ['twitter', 'Twitter', (n) => n.startsWith('twitter')],
    ['facebook', 'Facebook', (n) => n.startsWith('facebook')],
    ['vip', 'VIP（1ならVIP）', (n) => n.startsWith('vip')],
    ['caution', '要注意（1なら要注意）', (n) => n.startsWith('要注意')],
    ['gender', '性別', (n) => n.startsWith('性別')],
    ['smoking', '喫煙', (n) => n.startsWith('喫煙')],
    ['dm', 'DM可否', (n) => n.startsWith('dm')],
    ['tags', 'お客様属性', (n) => n.startsWith('お客様属性')],
    ['workZip', '会社の郵便番号', (n) => n.startsWith('会社郵便番号')],
    ['workAddr', '会社住所', (n) => n.startsWith('会社住所')],
    ['workPhone', '会社電話番号', (n) => n.startsWith('会社電話番号')],
    ['homeZip', '自宅の郵便番号', (n) => n === '郵便番号' || n === '自宅郵便番号'],
    ['homeAddr', '自宅住所', (n) => n.startsWith('自宅住所') || n === '住所'],
    ['receiptName', '領収書名', (n) => n.startsWith('領収書')],
    ['company', '会社名', (n) => n === '会社名'],
    ['dept', '部署名', (n) => n.startsWith('部署')],
    ['title', '役職名', (n) => n.startsWith('役職')],
    ['birthday', '誕生日', (n) => n.startsWith('誕生日')],
    ['anniv2', 'その他記念日', (n) => n.startsWith('その他記念日')],
    ['anniv', '記念日', (n) => n === '記念日'],
    ['feature', '特徴', (n) => n.startsWith('特徴')],
    ['allergy', 'アレルギー', (n) => n.startsWith('アレルギー')],
    ['likes', '好きなもの', (n) => n.startsWith('好きな')],
    ['dislikes', '嫌いなもの', (n) => n.startsWith('嫌いな')],
    ['memo', 'メモ', (n) => n === 'メモ'],
    ['related', '関連のあるお客様', (n) => n.startsWith('関連')],
    ['history', 'ご予約履歴', (n) => n.includes('予約履歴')],
    ['registeredAt', '登録日時', (n) => n.startsWith('登録日')],
  ];
  // トレタの見出しの並び（見出しが読めない時に、列の順番で当てる）
  const TORETA_ORDER = ['toretaId', 'lastName', 'firstName', 'lastKana', 'firstKana', 'visits', 'cancels', 'phone', 'phone2', 'email', 'email2', 'twitter', 'facebook', 'vip', 'caution', 'gender', 'smoking', 'dm', 'tags',
    'homeZip', 'homeAddr', 'receiptName', 'company', 'workZip', 'workAddr', 'dept', 'title', 'workPhone', 'birthday', 'anniv', 'anniv2', 'feature', 'allergy', 'likes', 'dislikes', 'memo', 'related', 'history', 'registeredAt', '', 'noshows'];
  function guessImportMap(header) {
    const used = new Set();
    const map = header.map((h0) => {
      const n = String(h0 || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
      const hit = IMPORT_FIELDS.find(([k, , test]) => !used.has(k) && test(n));
      if (!hit) return '';
      used.add(hit[0]); return hit[0];
    });
    if (used.size < 5 && header.length === TORETA_ORDER.length) return [...TORETA_ORDER];
    return map;
  }
  // ---------- Excel（.xlsx）を読む ----------
  // トレタの予約は Excel で書き出される（本人：2026-11-29）。ファイルはこの端末の中だけで読み、外へ送らない。
  // .xlsx は ZIP の中に XML が入った形。inflateRaw（圧縮を戻す関数）は、ブラウザと試験で別のものを渡す
  function unxml(x) {
    return String(x || '').replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e) => {
      const k = e.toLowerCase();
      if (k === 'lt') return '<'; if (k === 'gt') return '>'; if (k === 'amp') return '&'; if (k === 'quot') return '"'; if (k === 'apos') return "'";
      const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }).replace(/_x([0-9A-Fa-f]{4})_/g, (m, hx) => String.fromCharCode(parseInt(hx, 16)));
  }
  function xattrs(tag) { const o = {}; for (const m of String(tag).matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) o[m[1].replace(/^.*:/, (x) => (m[1] === 'r:id' ? 'r:' : ''))] = unxml(m[2]); return o; }
  // セルの文字（ふりがな＝rPh は入れない）
  function xtext(x) { return [...String(x || '').replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unxml(t[1])).join(''); }
  const XLSX_DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
  async function readXlsx(buf, inflateRaw) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const notX = () => bad('Excelのファイルが読めません（壊れているか、.xlsx の形ではありません）');
    if (u8.length < 22) throw notX();
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw notX();
    const count = dv.getUint16(eocd + 10, true);
    let ptr = dv.getUint32(eocd + 16, true);
    const files = new Map(), dec = new TextDecoder('utf-8');
    for (let k = 0; k < count && ptr + 46 <= u8.length; k++) {
      if (dv.getUint32(ptr, true) !== 0x02014b50) break;
      const method = dv.getUint16(ptr + 10, true), csize = dv.getUint32(ptr + 20, true), usize = dv.getUint32(ptr + 24, true);
      const nlen = dv.getUint16(ptr + 28, true), xlen = dv.getUint16(ptr + 30, true), clen = dv.getUint16(ptr + 32, true), off = dv.getUint32(ptr + 42, true);
      files.set(dec.decode(u8.subarray(ptr + 46, ptr + 46 + nlen)), { method, csize, usize, off });
      ptr += 46 + nlen + xlen + clen;
    }
    let total = 0;
    const read = async (name) => {
      const f = files.get(name.replace(/^\//, ''));
      if (!f) return null;
      total += f.usize;
      if (total > 200 * 1024 * 1024) throw bad('Excelのファイルが大きすぎます');
      const lnl = dv.getUint16(f.off + 26, true), lxl = dv.getUint16(f.off + 28, true);
      const start = f.off + 30 + lnl + lxl, data = u8.subarray(start, start + f.csize);
      let out;
      if (f.method === 0) out = data;
      else if (f.method === 8) out = await inflateRaw(data);
      else throw bad('Excelのファイルの圧縮の形が読めません');
      return dec.decode(out);
    };
    // どのシートを読むか：ブックの最初のシート
    const wb = (await read('xl/workbook.xml')) || '';
    const date1904 = /\bdate1904\s*=\s*"(1|true)"/.test(wb);
    let sheetPath = '';
    const first = /<sheet\b[^>]*>/.exec(wb);
    const rels = (await read('xl/_rels/workbook.xml.rels')) || '';
    if (first) {
      const rid = xattrs(first[0])['r:id'];
      for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
        const a = xattrs(m[0]);
        if (a.Id === rid && a.Target) { sheetPath = a.Target.startsWith('/') ? a.Target.slice(1) : 'xl/' + a.Target.replace(/^\.\//, ''); break; }
      }
    }
    if (!sheetPath || !files.has(sheetPath)) sheetPath = [...files.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.replace(/\D/g, ''), 10) - parseInt(b.replace(/\D/g, ''), 10))[0];
    if (!sheetPath) throw notX();
    // 共有の文字
    const ss = [];
    const sx = await read('xl/sharedStrings.xml');
    if (sx) for (const m of sx.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) ss.push(xtext(m[1] || ''));
    // 日付の書式のセルを見分ける
    const stx = (await read('xl/styles.xml')) || '';
    const fmts = new Map();
    for (const m of stx.matchAll(/<numFmt\b[^>]*>/g)) { const a = xattrs(m[0]); fmts.set(+a.numFmtId, a.formatCode || ''); }
    const xfs = [];
    const cx = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stx);
    if (cx) for (const m of cx[1].matchAll(/<xf\b[^>]*>/g)) xfs.push(+(xattrs(m[0]).numFmtId || 0));
    const isDateStyle = (si) => {
      const id = xfs[si];
      if (id == null) return false;
      if (XLSX_DATE_IDS.has(id)) return true;
      const code = fmts.get(id);
      if (!code) return false;
      const c = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
      return /[ymdhs]|年|月|日|時|分/i.test(c) && !/^general$/i.test(c);
    };
    const pad2 = (n) => String(n).padStart(2, '0');
    const fromSerial = (v) => {
      let x = v + (date1904 ? 1462 : 0);
      x = Math.round(x * 1440) / 1440;
      const ms = Math.round((x - 25569) * 86400000), d = new Date(ms);
      const hm = pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
      if (x < 1) return hm;
      const ymd = d.getUTCFullYear() + '/' + pad2(d.getUTCMonth() + 1) + '/' + pad2(d.getUTCDate());
      return x % 1 === 0 ? ymd : ymd + ' ' + hm;
    };
    const colIdx = (ref) => { const m = /^([A-Z]+)/.exec(ref || ''); if (!m) return -1; let n = 0; for (const ch of m[1]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    const sh = await read(sheetPath);
    const rows = [];
    let rnext = 0;
    for (const rm of sh.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const ra = xattrs(rm[1]);
      const ri = ra.r ? +ra.r - 1 : rnext;
      rnext = ri + 1;
      if (ri > 100000) break;
      const row = [];
      let cnext = 0;
      for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const a = xattrs(cm[1]), inner = cm[2] || '';
        let ci = colIdx(a.r); if (ci < 0) ci = cnext;
        cnext = ci + 1;
        if (ci > 500) continue;
        const vm = /<v>([\s\S]*?)<\/v>/.exec(inner), v = vm ? vm[1] : '';
        let val = '';
        if (a.t === 's') val = ss[+v] || '';
        else if (a.t === 'inlineStr') val = xtext((/<is>([\s\S]*?)<\/is>/.exec(inner) || [])[1]);
        else if (a.t === 'b') val = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : '';
        else if (a.t === 'str' || a.t === 'e' || a.t === 'd') val = unxml(v);
        else if (v !== '') {
          const num = +v;
          if (!Number.isFinite(num)) val = unxml(v);
          else if (a.s != null && isDateStyle(+a.s)) val = fromSerial(num);
          else val = Number.isInteger(num) ? String(num) : String(+num.toPrecision(15));
        }
        while (row.length < ci) row.push('');
        row[ci] = val;
      }
      while (rows.length < ri) rows.push([]);
      rows[ri] = row;
    }
    while (rows.length && !rows[rows.length - 1].some((x) => String(x).trim())) rows.pop();
    const width = Math.max(0, ...rows.map((r) => r.length));
    return rows.map((r) => { const o = r.slice(); while (o.length < width) o.push(''); return o; });
  }
  // Excel で数として入った電話番号は、先頭の0が消えていることがある（例：9012345678）。日本の番号の形なら0を戻す
  function fixPhone(x) { const t = String(x == null ? '' : x).normalize('NFKC').trim(); return /^[1-9]\d{8,9}$/.test(t) ? '0' + t : t; }

  // ---------- トレタの予約CSV ----------
  // 本人が見せてくれたトレタの予約CSVの見出し（2026-11-29）に合わせる
  const RES_IMPORT_FIELDS = [
    ['toretaResId', '予約ID（トレタ）', (n) => n === '予約id'],
    ['shopName', '店舗名', (n) => n === '店舗名'],
    ['shopId', '店舗ID', (n) => n === '店舗id'],
    ['start', '予約の日時', (n) => n === '予約時間' || n === '予約日時' || n === '来店日時'],
    ['lastKana', 'せい', (n) => /^姓\((かな|カナ|ふりがな|フリガナ)/.test(n)],
    ['firstKana', 'めい', (n) => /^名\((かな|カナ|ふりがな|フリガナ)/.test(n)],
    ['lastName', '姓', (n) => n === '姓'],
    ['firstName', '名', (n) => n === '名'],
    ['company', '会社名', (n) => n === '会社名'],
    ['guestsMin', '人数（最小）', (n) => n.startsWith('人数(最小')],
    ['guests', '人数（最大）', (n) => n.startsWith('人数(最大') || n === '人数'],
    ['phone', '携帯番号1', (n) => n === '電話番号1' || n === '電話番号'],
    ['phone2', '携帯番号2', (n) => n === '電話番号2'],
    ['email', 'メールアドレス1', (n) => n === 'メールアドレス1' || n === 'メールアドレス'],
    ['email2', 'メールアドレス2', (n) => n === 'メールアドレス2'],
    ['tables', 'テーブル', (n) => n === 'テーブル'],
    ['tags', '予約タグ', (n) => n === 'タグ' || n === '予約タグ'],
    ['opt1', 'オプション項目1（メモへ）', (n) => n === 'オプション項目1'],
    ['opt2', 'オプション項目2（メモへ）', (n) => n === 'オプション項目2'],
    ['memo', 'メモ', (n) => n === 'メモ'],
    ['receivedAt', '受付時間', (n) => n === '受付時間' || n === '受付日時'],
    ['latestAt', '最新受付時間', (n) => n === '最新受付時間'],
    ['staff', '担当者', (n) => n === '担当者' || n === '担当者名' || n === '担当スタッフ'],
    ['cancel', 'キャンセル', (n) => n === 'キャンセル'],
    ['cancelReason', 'キャンセル理由', (n) => n === 'キャンセル理由'],
    ['cancelNote', 'キャンセル備考', (n) => n === 'キャンセル備考'],
    ['webRef', 'Web予約リンク元', (n) => n.startsWith('web予約リンク元')],
    ['source', '予約経路', (n) => n.startsWith('経路(') || n === '経路'],
    ['courses', 'コース', (n) => n === 'コース'],
    ['courseTotal', 'コース金額合計', (n) => n.startsWith('コース金額')],
    ['amount', 'ご利用金額', (n) => n.startsWith('ご利用金額')],
    ['resName', 'ご予約名', (n) => n === 'ご予約名'],
    ['adultsMin', '大人（最小）', (n) => n.startsWith('大人(最小')],
    ['adults', '大人（最大）', (n) => n.startsWith('大人(最大')],
    ['kidsMin', 'お子様（最小）', (n) => n.startsWith('お子様(最小')],
    ['kids', 'お子様（最大）', (n) => n.startsWith('お子様(最大')],
    ['sourceKey', '経路キー', (n) => n === '経路キー'],
    ['end', '予約終了（退店）時間', (n) => n.startsWith('予約終了')],
    ['custIds', '顧客IDリスト', (n) => n.startsWith('顧客id')],
    ['visit', '来店ステータス', (n) => n.startsWith('来店ステータス')],
  ];
  const TORETA_RES_ORDER = RES_IMPORT_FIELDS.map(([k]) => k);
  function guessMapBy(header, fields, order) {
    const used = new Set();
    const map = header.map((h0) => {
      const n = String(h0 || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
      const hit = fields.find(([k, , test]) => !used.has(k) && test(n));
      if (!hit) return '';
      used.add(hit[0]); return hit[0];
    });
    if (used.size < 5 && header.filter((x) => String(x || '').trim()).length === order.length) return header.map((x, i) => order[i] || '');
    return map;
  }
  // 分析の担当者で、担当者が空の予約をどこから来たかで分けて出す時の名前
  const NO_STAFF = { web: '担当者なし（ネット予約）', toreta: '担当者なし（トレタから取り込み）', own: '担当者なし（この台帳で登録）' };
  function guessResMap(header) { return guessMapBy(header, RES_IMPORT_FIELDS, TORETA_RES_ORDER); }
  // 「2026/12/05 18:00」などから日付と時刻を取り出す
  function dateTimeIn(text) {
    const raw = String(text == null ? '' : text).normalize('NFKC').trim();
    // Excel の日付が数のまま入っている時（例：46360.770833）
    if (/^\d{5}(\.\d+)?$/.test(raw)) {
      const x = Math.round(+raw * 1440) / 1440, dt = new Date(Math.round((x - 25569) * 86400000));
      const d0 = dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate());
      return isDate(d0) ? { d: d0, t: x % 1 ? pad(dt.getUTCHours()) + ':' + pad(dt.getUTCMinutes()) : '' } : null;
    }
    // 「2026/12/04 18:30」「2026-12-04T18:30:00+09:00」「2026年12月4日(金) 18時30分」など
    const m = /(\d{4})\s*[\/\-.年]\s*(\d{1,2})\s*[\/\-.月]\s*(\d{1,2})日?(?:\s*(?:\([^)]{1,3}\))?\s*T?\s*(\d{1,2})\s*[:時]\s*(\d{2}))?/.exec(raw);
    if (!m) return null;
    const d = m[1] + '-' + pad(+m[2]) + '-' + pad(+m[3]);
    if (!isDate(d)) return null;
    return { d, t: m[4] != null && +m[4] < 30 && +m[5] < 60 ? pad(+m[4]) + ':' + m[5] : '' };
  }

  // 「ご予約履歴」の中の日付（2024/5/3・2024-05-03・2024年5月3日）を取り出す
  function datesIn(text) {
    const out = new Set();
    const re = /(\d{4})\s*[\/\-.年]\s*(\d{1,2})\s*[\/\-.月]\s*(\d{1,2})/g;
    let m;
    const s = String(text || '').normalize('NFKC');
    while ((m = re.exec(s))) { const d = m[1] + '-' + pad(+m[2]) + '-' + pad(+m[3]); if (isDate(d)) out.add(d); }
    return [...out].sort();
  }
  // 「ご予約履歴」を1件ずつに分ける。トレタは「2025/06/14 18:00 店名」のように
  // 日時・店名が並び、取り消した予約は後ろに「cancel」が付く（本人が見せてくれたCSV：2026-11-29）
  // 返す形：[{ d: '2025-06-14', t: '18:00', s: '店名', x: ''|'cancel'|'noshow' }]（古い順）
  function historyIn(text) {
    const s = String(text || '').normalize('NFKC');
    const re = /(\d{4})\s*[\/\-.年]\s*(\d{1,2})\s*[\/\-.月]\s*(\d{1,2})日?(?:\s*(?:\([^)]{1,3}\))?\s*(\d{1,2})\s*[:時]\s*(\d{2})分?)?/g;
    const hits = [];
    let m;
    while ((m = re.exec(s))) hits.push({ m, end: re.lastIndex });
    const seen = new Map();
    hits.forEach(({ m, end }, i) => {
      const d = m[1] + '-' + pad(+m[2]) + '-' + pad(+m[3]);
      if (!isDate(d)) return;
      const t = m[4] != null && +m[4] < 30 && +m[5] < 60 ? pad(+m[4]) + ':' + m[5] : '';
      let rest = s.slice(end, i + 1 < hits.length ? hits[i + 1].m.index : s.length);
      let x = '';
      if (/no[\s_-]*show|ノーショー|無断/i.test(rest)) x = 'noshow';
      else if (/cancel|キャンセル|取消|取り消し/i.test(rest)) x = 'cancel';
      rest = rest.replace(/no[\s_-]*show|ノーショー|無断(キャンセル)?|cancel(l?ed)?|キャンセル|取り?消し?/gi, ' ');
      const shop = rest.replace(/[\s,;|｜、]+/g, ' ').trim().slice(0, 40);
      const key = d + ' ' + t;
      const old = seen.get(key);
      // 同じ日時が2回出たら、来店のほうを残す
      if (!old || (old.x && !x)) seen.set(key, { d, t, s: shop, x });
    });
    return [...seen.values()].sort((a, b) => (a.d + a.t).localeCompare(b.d + b.t));
  }
  // トレタから取り込んだ記録。統合したお客様は、トレタの顧客ごとの記録を並べて持つ（c.imps）
  function impsOf(c) { return c.imps || (c.imp ? [c.imp] : []); }
  function setImps(c, list) {
    if (list.length > 1) { c.imps = list; delete c.imp; } else if (list.length === 1) { c.imp = list[0]; delete c.imps; } else { delete c.imp; delete c.imps; }
  }
  // 画面に出すため、いくつかの取り込みの記録を1つにまとめる
  function combineImps(list) {
    if (!list.length) return null;
    if (list.length === 1) return list[0];
    const hist = new Map(), shops = new Map();
    for (const im of list) {
      const hs = im.hist || (im.dates || []).map((d) => ({ d, t: '' }));
      for (const e of hs) {
        const shop = e.s || (im.hist ? im.shop : '') || '';
        const k = e.d + ' ' + e.t;
        if (!hist.has(k) || (hist.get(k).x && !e.x)) hist.set(k, { d: e.d, t: e.t, s: shop, x: e.x || '' });
      }
    }
    for (const e of hist.values()) if (e.s) shops.set(e.s, (shops.get(e.s) || 0) + 1);
    const top = [...shops.entries()].sort((a, b) => b[1] - a[1])[0];
    const shop = top ? top[0] : '';
    const sum = (k) => list.reduce((n, im) => n + (im[k] || 0), 0);
    const maxOf = (k) => list.map((im) => im[k] || '').sort().pop();
    const regs = list.map((im) => im.registeredAt).filter(Boolean).sort();
    return {
      src: 'toreta', id: list.map((im) => im.id).filter(Boolean).join('・'),
      visits: sum('visits'), cancels: sum('cancels'), noshows: sum('noshows'), tv: list.every((im) => im.tv == null) ? null : sum('tv'), shop,
      hist: [...hist.values()].sort((a, b) => (a.d + a.t).localeCompare(b.d + b.t)).map((e) => { const o = { d: e.d, t: e.t }; if (e.s && e.s !== shop) o.s = e.s; if (e.x) o.x = e.x; return o; }),
      dates: [...new Set(list.flatMap((im) => im.dates || []))].sort(), raw: list.map((im) => im.raw).filter(Boolean).join('\n'),
      registeredAt: regs[0] || '', at: maxOf('at'), day: maxOf('day'), parts: list.length,
    };
  }

  // ---------- 営業時間（ランチ・ディナー・曜日ごと・休業日） ----------
  // 本人が見せてくれたトレタの「基本情報 - 営業時間」に合わせる（2026-11-29）：
  // 滞在時間・リセットタイム・通常営業の時間はランチ／ディナーごと。曜日ごとに「通常営業・お休み・時間を変える」。休業日は日付で決める
  const SLOTS = [['lunch', 'ランチ'], ['dinner', 'ディナー']];
  const WEEK_KEYS = ['1', '2', '3', '4', '5', '6', '0']; // 月〜日（0は日曜日）
  const SPECIAL_KEYS = ['hol', 'prehol']; // 祝日・祝前日（入っていなければ「曜日のとおり」）
  function defaultHours(st) {
    st = st || {};
    const le = isTime(st.lunchEnd) ? st.lunchEnd : '17:00';
    const open = isTime(st.open) ? st.open : '11:00', close = isTime(st.close) ? st.close : '23:00';
    const lunchClose = toMin(le) < toMin('15:00') ? le : '15:00';
    return {
      lunch: { on: toMin(open) < toMin(lunchClose), open, close: lunchClose, stay: 60, reset: 0 },
      dinner: { on: toMin(le) < toMin(close), open: le, close, stay: st.defaultStayMin || 120, reset: 0 },
      week: {}, closedDates: [],
    };
  }
  function weekday(date) { return String(new Date(date + 'T00:00:00Z').getUTCDay()); }

  // ---------- 日本の祝日（2000年〜2099年。インターネットを使わずに計算する） ----------
  // 振替休日（日曜の祝日の次の平日）と国民の休日（祝日にはさまれた日）も入れる。
  // 2019年の即位の日、2020・2021年のオリンピックでの移動も入れている。法律が変わったらここを直す
  const HOL_CACHE = new Map();
  function nthMonday(y, m, n) {
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return 1 + ((8 - first) % 7) + (n - 1) * 7;
  }
  function holidaysOf(y) {
    if (HOL_CACHE.has(y)) return HOL_CACHE.get(y);
    const map = new Map();
    if (y < 2000 || y > 2099) { HOL_CACHE.set(y, map); return map; }
    const pad = (n) => String(n).padStart(2, '0');
    const put = (m, d, name) => map.set(y + '-' + pad(m) + '-' + pad(d), name);
    const shunbun = Math.floor(20.8431 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
    const shubun = Math.floor(23.2488 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
    put(1, 1, '元日');
    put(1, nthMonday(y, 1, 2), '成人の日');
    put(2, 11, '建国記念の日');
    if (y >= 2020) put(2, 23, '天皇誕生日');
    put(3, shunbun, '春分の日');
    put(4, 29, y >= 2007 ? '昭和の日' : 'みどりの日');
    put(5, 3, '憲法記念日');
    if (y >= 2007) put(5, 4, 'みどりの日');
    put(5, 5, 'こどもの日');
    if (y === 2020) put(7, 23, '海の日');
    else if (y === 2021) put(7, 22, '海の日');
    else put(7, y >= 2003 ? nthMonday(y, 7, 3) : 20, '海の日');
    if (y === 2020) put(8, 10, '山の日');
    else if (y === 2021) put(8, 8, '山の日');
    else if (y >= 2016) put(8, 11, '山の日');
    put(9, y >= 2003 ? nthMonday(y, 9, 3) : 15, '敬老の日');
    put(9, shubun, '秋分の日');
    const sports = y >= 2020 ? 'スポーツの日' : '体育の日';
    if (y === 2020) put(7, 24, sports);
    else if (y === 2021) put(7, 23, sports);
    else put(10, nthMonday(y, 10, 2), sports);
    put(11, 3, '文化の日');
    put(11, 23, '勤労感謝の日');
    if (y <= 2018) put(12, 23, '天皇誕生日');
    if (y === 2019) { put(5, 1, '天皇の即位の日'); put(10, 22, '即位礼正殿の儀の行われる日'); }
    // 国民の休日：前の日と次の日が祝日の平日（日曜でない日）
    const days = [...map.keys()].sort();
    for (const d of days) {
      const mid = addDays(d, 1), next = addDays(d, 2);
      if (map.has(next) && !map.has(mid) && weekday(mid) !== '0') map.set(mid, '休日');
    }
    // 振替休日：日曜の祝日のあと、いちばん近い祝日でない日（2007年からは連休の後ろへずれる）
    for (const d of [...map.keys()].sort()) {
      if (weekday(d) !== '0') continue;
      let x = addDays(d, 1);
      if (y >= 2007) while (map.has(x)) x = addDays(x, 1);
      if (!map.has(x) && x.slice(0, 4) === String(y)) map.set(x, '振替休日');
    }
    HOL_CACHE.set(y, map);
    return map;
  }
  // 祝日なら名前、ちがえば空
  function holidayName(date) {
    if (!isDate(date)) return '';
    return holidaysOf(+date.slice(0, 4)).get(date) || '';
  }
  // 祝日は 'hol'、次の日が祝日（祝前日）は 'prehol'、どちらでもなければ空
  function dayKind(date) {
    if (holidayName(date)) return 'hol';
    if (holidayName(addDays(date, 1))) return 'prehol';
    return '';
  }

  // その日の営業の枠（ランチ・ディナー）。休業日・お休みの枠は入らない。
  // 祝日・祝前日は、その欄が「曜日のとおり」でなければ、曜日よりその欄を使う
  function hoursFor(st, date) {
    const H = (st && st.hours) || defaultHours(st);
    if ((H.closedDates || []).includes(date)) return [];
    const w = (H.week || {})[weekday(date)] || {};
    const kind = dayKind(date);
    const sp = (kind && (H.week || {})[kind]) || {};
    const out = [];
    for (const [k, label] of SLOTS) {
      const base = H[k];
      if (!base || !base.on) continue;
      const m = sp[k] || w[k] || { mode: 'normal' };
      if (m.mode === 'off') continue;
      const custom = m.mode === 'custom' && isTime(m.open) && isTime(m.close);
      out.push({ key: k, label, open: custom ? m.open : base.open, close: custom ? m.close : base.close, stay: base.stay, reset: base.reset || 0 });
    }
    return out;
  }
  // 予約の時刻がランチ・ディナーのどちらか（滞在時間・リセットタイムの初めの値に使う）
  function slotAt(st, date, time) {
    const H = (st && st.hours) || defaultHours(st);
    const t = toMin(time);
    const today = hoursFor(st, date).find((x) => t >= toMin(x.open) && t < toMin(x.close));
    const key = today ? today.key : (H.dinner && H.dinner.on && t >= toMin(H.dinner.open)) || !(H.lunch && H.lunch.on) ? 'dinner' : 'lunch';
    const base = H[key] || {};
    return { key, label: key === 'lunch' ? 'ランチ' : 'ディナー', stay: base.stay || st.defaultStayMin || 120, reset: base.reset || 0 };
  }
  function hoursText(st, date) {
    const hs = hoursFor(st, date);
    return hs.length ? hs.map((x) => x.label + ' ' + x.open + '〜' + x.close).join('・') : '休業日';
  }

  function emptyDb() {
    return {
      v: 2,
      seq: { customer: 0, reservation: 0 },
      settings: { storeName: '', open: '11:00', close: '23:00', defaultStayMin: 120, lunchEnd: '17:30', autoLockMin: 10, retentionYears: 3 },
      // 最初のテーブルは仮のもの。設定画面でお店のテーブルに直す。
      tables: [
        { id: newId('t_'), name: 'C1', min: 1, cap: 2, area: 'カウンター', pos: '', smoke: '禁煙' },
        { id: newId('t_'), name: 'C2', min: 1, cap: 2, area: 'カウンター', pos: '', smoke: '禁煙' },
        { id: newId('t_'), name: 'T1', min: 2, cap: 4, area: 'ホール', pos: '', smoke: '禁煙' },
        { id: newId('t_'), name: 'T2', min: 2, cap: 4, area: 'ホール', pos: '', smoke: '禁煙' },
        { id: newId('t_'), name: 'T3', min: 3, cap: 6, area: 'ホール', pos: '', smoke: '禁煙' },
        { id: newId('t_'), name: '個室1', min: 4, cap: 8, area: '個室', pos: '', smoke: '禁煙' },
      ],
      courses: [], customers: [], reservations: [], log: [],
      staff: [], resTags: DEFAULT_RES_TAGS.slice(), custAttrs: DEFAULT_CUST_ATTRS.slice(),
      free: { label: '自由設定欄', options: [] }, dayInfo: {},
    };
  }

  // ---------- フロア図（お店を上から見た図） ----------
  // 1マス＝画面で20の大きさ。位置と大きさはマスの数で持つ。
  // テーブル（kind:'table'）はテーブルの設定とつなぎ、図形（kind:'shape'）は壁・カウンター・トイレなどの飾り
  const FLOOR_SHAPES = ['rect', 'rectO', 'arch', 'archO', 'circle', 'tri', 'square', 'toilet', 'text'];
  const FLOOR_MAX = { floors: 10, items: 400, w: 120, h: 120 };
  // テーブルの初めの大きさ（定員から決める。あとで自由に変えられる）
  function tableSize(cap) {
    cap = +cap || 2;
    if (cap <= 2) return { w: 3, h: 3 };
    if (cap <= 4) return { w: 4, h: 3 };
    if (cap <= 6) return { w: 5, h: 3 };
    if (cap <= 8) return { w: 6, h: 3 };
    return { w: 8, h: 3 };
  }

  function strList(v, maxItems, maxLen, name) {
    if (!Array.isArray(v) || v.length > maxItems) throw bad(name + 'が正しくありません');
    return [...new Set(v.map((x) => str(x, maxLen)).filter(Boolean))];
  }

  class Ledger {
    constructor(db) {
      this.db = db; this._stats = null;
      this._migrate();
    }
    // 前の版で作った台帳にも、新しく足した項目を用意する
    _migrate() {
      const d = this.db;
      d.seq = d.seq || {};
      if (!Array.isArray(d.staff)) d.staff = [];
      if (!Array.isArray(d.resTags)) d.resTags = DEFAULT_RES_TAGS.slice();
      if (!Array.isArray(d.custAttrs)) d.custAttrs = DEFAULT_CUST_ATTRS.slice();
      if (!d.free) d.free = { label: '自由設定欄', options: [] };
      if (!d.dayInfo) d.dayInfo = {};
      if (!Array.isArray(d.floors)) d.floors = [];
      if (d.settings && !d.settings.hours) d.settings.hours = defaultHours(d.settings);
      for (const t of d.tables) { if (t.min == null) t.min = 1; if (t.smoke == null) t.smoke = ''; }
      if (d.seq.reservation == null) {
        d.seq.reservation = 0;
        for (const r of [...d.reservations].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))) r.no = ++d.seq.reservation;
      }
      for (const r of d.reservations) {
        if (OLD_SOURCE[r.source]) r.source = OLD_SOURCE[r.source];
        if (r.channel == null) {
          // 前の版は、トレタの経路の名前を予約のメモに「経路：〜」で残していた。名前を経路に戻し、メモからその行を外す
          r.channel = '';
          const m = r.src === 'toreta' && typeof r.memo === 'string' ? /(?:^|\n)経路：([^\n]*)$/.exec(r.memo) : null;
          if (m) {
            const name = str(m[1].normalize('NFKC').trim(), 40);
            if (name && chanGroup(name) === (r.source || 'その他')) {
              r.memo = r.memo.slice(0, m.index);
              if (!SOURCES.includes(name)) r.channel = name;
            }
          }
        }
        if (r.kids == null) r.kids = 0;
        if (r.adults == null) r.adults = r.guests - r.kids;
        if (r.adultsMin == null) r.adultsMin = r.adults;
        if (r.kidsMin == null) r.kidsMin = r.kids;
        if (r.guestsMin == null) r.guestsMin = r.adultsMin + r.kidsMin;
        if (!Array.isArray(r.courses)) r.courses = r.courseId ? [{ courseId: r.courseId, count: r.guests }] : [];
        if (!Array.isArray(r.tags)) r.tags = [];
        if (r.staff == null) r.staff = '';
        if (r.resetMin == null) r.resetMin = 0;
        if (r.timeLimit == null) r.timeLimit = false;
        if (r.free == null) r.free = '';
        if (!Array.isArray(r.history)) r.history = [{ t: r.createdAt, type: 'new', staff: r.staff || '' }];
      }
      for (const c of d.customers) {
        if (c.lastName == null) { const [l, f] = splitName(c.name); c.lastName = l; c.firstName = f; }
        if (c.lastKana == null) { const [l, f] = splitName(c.kana); c.lastKana = l; c.firstKana = f; }
      }
      d.v = 2;
    }
    changed() { this._stats = null; }

    _log(act, ref) {
      this.db.log.push({ t: new Date().toISOString(), act, ref: ref || '' });
      if (this.db.log.length > KEEP_LOG) this.db.log.splice(0, this.db.log.length - KEEP_LOG);
    }
    log(limit) { return this.db.log.slice(-(limit || 200)).reverse(); }

    // ---------- 設定 ----------
    // 営業時間の設定を確かめて形をそろえる。あわせて、前からある開店・閉店・昼と夜の境目・ふつうの滞在時間もそろえる
    _hoursIn(x) {
      const H = { week: {}, closedDates: [] };
      for (const [k, label] of SLOTS) {
        const v = x[k] || {};
        const on = !!v.on, open = str(v.open, 5), close = str(v.close, 5);
        if (!isTime(open) || !isTime(close)) throw bad(label + 'の営業時間が正しくありません');
        if (on && toMin(close) <= toMin(open)) throw bad(label + 'の終わりの時刻は、始まりより後にしてください');
        H[k] = { on, open, close, stay: int(v.stay, 15, 720, label + 'の滞在時間'), reset: int(v.reset || 0, 0, 180, label + 'のリセットタイム') };
      }
      if (!H.lunch.on && !H.dinner.on) throw bad('ランチかディナーのどちらかは営業にしてください');
      for (const wd of [...WEEK_KEYS, ...SPECIAL_KEYS]) {
        const w = (x.week || {})[wd];
        if (!w) continue;
        const special = SPECIAL_KEYS.includes(wd);
        const o = {};
        for (const [k, label] of SLOTS) {
          const m = w[k] || {};
          // 曜日の欄は「通常営業」なら残さない。祝日・祝前日の欄は「通常営業」も残す（残さないと「曜日のとおり」）
          const mode = ['normal', 'off', 'custom'].includes(m.mode) ? m.mode : special ? 'weekday' : 'normal';
          if (mode === 'custom') {
            const open = str(m.open, 5), close = str(m.close, 5);
            if (!isTime(open) || !isTime(close) || toMin(close) <= toMin(open)) throw bad((special ? (wd === 'hol' ? '祝日' : '祝前日') : '曜日ごと') + 'の' + label + 'の時間が正しくありません');
            o[k] = { mode, open, close };
          } else if (mode === 'off' || (special && mode === 'normal')) o[k] = { mode };
        }
        if (Object.keys(o).length) H.week[wd] = o;
      }
      const dates = Array.isArray(x.closedDates) ? x.closedDates : [];
      if (dates.length > 400) throw bad('休業日が多すぎます');
      H.closedDates = [...new Set(dates.map((v) => str(v, 10)))].filter(isDate).sort();
      const on = SLOTS.map(([k]) => H[k]).filter((v) => v.on);
      const opens = on.map((v) => v.open), closes = on.map((v) => v.close);
      for (const w of Object.values(H.week)) for (const m of Object.values(w)) if (m.mode === 'custom') { opens.push(m.open); closes.push(m.close); }
      return {
        hours: H,
        open: opens.sort((a, b) => toMin(a) - toMin(b))[0], close: closes.sort((a, b) => toMin(b) - toMin(a))[0],
        lunchEnd: H.dinner.on ? H.dinner.open : H.lunch.close,
        defaultStayMin: H.dinner.on ? H.dinner.stay : H.lunch.stay,
      };
    }

    // フロア図の設定を確かめて形をそろえる。知らないテーブルの置き場所は捨てる
    _floorsIn(list) {
      if (!Array.isArray(list) || list.length > FLOOR_MAX.floors) throw bad('フロアは' + FLOOR_MAX.floors + 'つまでです');
      const tableIds = new Set(this.db.tables.map((t) => t.id));
      const num = (v, lo, hi) => { const n = Math.round(+v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
      const names = new Set();
      return list.map((f, fi) => {
        const name = str(f && f.name, 20) || 'フロア' + (fi + 1);
        if (names.has(name)) throw bad('同じ名前のフロアがあります：' + name);
        names.add(name);
        const w = num(f.w, 10, FLOOR_MAX.w), hh = num(f.h, 10, FLOOR_MAX.h);
        const items = Array.isArray(f.items) ? f.items : [];
        if (items.length > FLOOR_MAX.items) throw bad('1つのフロアに置けるのは' + FLOOR_MAX.items + 'こまでです');
        const placed = new Set();
        const out = [];
        for (const it of items) {
          if (!it || typeof it !== 'object') continue;
          // 大きさを先に決め、図の外にはみ出さないように位置をそろえる
          const iw = num(it.w, 1, w), ih = num(it.h, 1, hh);
          const base = {
            id: /^[a-z0-9_]{1,40}$/i.test(it.id || '') ? it.id : newId('f_'),
            x: num(it.x, 0, w - iw), y: num(it.y, 0, hh - ih), w: iw, h: ih,
          };
          if (it.kind === 'table') {
            // 同じテーブルは1つのフロアに1回だけ
            if (!tableIds.has(it.tableId) || placed.has(it.tableId)) continue;
            placed.add(it.tableId);
            out.push({ ...base, kind: 'table', tableId: it.tableId, shape: it.shape === 'round' ? 'round' : 'rect' });
          } else if (it.kind === 'shape' && FLOOR_SHAPES.includes(it.shape)) {
            out.push({ ...base, kind: 'shape', shape: it.shape, rot: [0, 90, 180, 270].includes(+it.rot) ? +it.rot : 0, label: str(it.label, 20) });
          }
        }
        return { id: /^[a-z0-9_]{1,40}$/i.test((f && f.id) || '') ? f.id : newId('fl_'), name, w, h: hh, items: out };
      });
    }

    // 台帳にある経路の名前（まとめの5つ以外）を、トレタの表と同じ順に（ほかは多い順）
    _channels(list) {
      const n = new Map();
      for (const r of list) { const k = chanOf(r); n.set(k, (n.get(k) || 0) + 1); }
      const rank = (k) => { const i = CHANNEL_ORDER.indexOf(k); return i < 0 ? 1e6 - n.get(k) : i; };
      return [...n.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'ja'));
    }
    bootstrap() {
      const d = this.db;
      const channels = this._channels(d.reservations.filter((r) => r.channel));
      return { settings: d.settings, tables: d.tables, floors: d.floors || [], courses: d.courses, sources: SOURCES, channels, staff: d.staff, resTags: d.resTags, custAttrs: d.custAttrs, free: d.free, counts: { customers: d.customers.length, reservations: d.reservations.length } };
    }

    updateSettings(input) {
      const d = this.db;
      if (input.settings) {
        const s = input.settings, cur = d.settings;
        const open = s.open != null ? str(s.open, 5) : cur.open, close = s.close != null ? str(s.close, 5) : cur.close, lunchEnd = s.lunchEnd != null ? str(s.lunchEnd, 5) : cur.lunchEnd;
        if (!isTime(open) || !isTime(close) || toMin(close) <= toMin(open)) throw bad('開店・閉店の時刻が正しくありません');
        if (!isTime(lunchEnd)) throw bad('昼と夜の境目の時刻が正しくありません');
        d.settings = {
          storeName: str(s.storeName, 60), open, close, lunchEnd,
          defaultStayMin: s.defaultStayMin != null ? int(s.defaultStayMin, 15, 720, '滞在時間') : cur.defaultStayMin,
          autoLockMin: int(s.autoLockMin, 1, 1440, '自動ロック'),
          retentionYears: int(s.retentionYears, 1, 20, '保管年数'),
          hours: cur.hours,
        };
      }
      if (input.hours) d.settings = { ...d.settings, ...this._hoursIn(input.hours) };
      if (input.tables) {
        if (!Array.isArray(input.tables) || input.tables.length > 300) throw bad('テーブルの設定が正しくありません');
        const seen = new Set();
        d.tables = input.tables.map((t) => {
          const name = str(t.name, 30);
          if (!name) throw bad('テーブルの名前が空です');
          if (seen.has(name)) throw bad('同じ名前のテーブルがあります：' + name);
          seen.add(name);
          const old = d.tables.find((x) => x.id === t.id);
          const cap = int(t.cap, 1, 200, 'テーブルの人数');
          const min = int(t.min == null || t.min === '' ? 1 : t.min, 1, 200, 'テーブルの最小人数');
          if (min > cap) throw bad(name + 'の定員が正しくありません（最小が最大より大きい）');
          const smoke = ['禁煙', '喫煙', ''].includes(t.smoke) ? t.smoke : '';
          return { id: old ? old.id : newId('t_'), name, min, cap, area: str(t.area, 30), pos: str(t.pos, 30), smoke };
        });
        // 外したテーブルに入っていた予約はウェイティングにする
        const ids = new Set(d.tables.map((t) => t.id));
        for (const r of d.reservations) r.tableIds = r.tableIds.filter((t) => ids.has(t));
        // フロア図からも、外したテーブルを取る
        for (const f of d.floors || []) f.items = f.items.filter((it) => it.kind !== 'table' || ids.has(it.tableId));
      }
      if (input.floors) d.floors = this._floorsIn(input.floors);
      if (input.courses) {
        if (!Array.isArray(input.courses) || input.courses.length > 200) throw bad('コースの設定が正しくありません');
        d.courses = input.courses.map((c) => {
          const name = str(c.name, 60);
          if (!name) throw bad('コースの名前が空です');
          const old = d.courses.find((x) => x.id === c.id);
          return { id: old ? old.id : newId('k_'), name, price: int(c.price || 0, 0, 10000000, 'コースの金額') };
        });
      }
      if (input.staff) d.staff = strList(input.staff, 100, 30, '担当者');
      if (input.resTags) d.resTags = strList(input.resTags, 100, 20, '予約タグ');
      if (input.custAttrs) d.custAttrs = strList(input.custAttrs, 100, 20, 'お客様属性');
      if (input.free) d.free = { label: str(input.free.label, 20) || '自由設定欄', options: strList(input.free.options || [], 50, 30, '自由設定欄の選択肢') };
      this._log('設定を変更');
      this.changed();
      return this.bootstrap();
    }

    // 本日の情報（日ごとのお知らせ。スタッフ向けのメモ）
    setDayInfo(date, text) {
      if (!isDate(date)) throw bad('日付が正しくありません');
      const t = str(text, 1000);
      if (t) this.db.dayInfo[date] = t; else delete this.db.dayInfo[date];
      this._log('本日の情報を変更', date);
      return { date, info: t };
    }

    // ---------- お客様 ----------
    // トレタの来店回数に入っている予約の見分け方を、お客様ごとに作る。
    // トレタの「ご予約履歴」が全部そろっていれば、その日付の予約だけが入っている（統合した別のお客様の予約は入っていない）。
    // 履歴がない・足りない時は、取り込んだ日までのトレタの予約が全部入っているとみなす（前からの決まり）
    _impCover() {
      const out = new Map();
      for (const c of this.db.customers) for (const im of impsOf(c)) {
        const d0 = im.day || (im.at || '').slice(0, 10);
        if (!d0) continue;
        let cv = out.get(c.id);
        if (!cv) { cv = { all: '', days: new Map() }; out.set(c.id, cv); }
        const came = im.hist ? im.hist.filter((e) => !e.x) : null;
        if (im.hist && came.length >= (im.visits || 0)) {
          for (const e of im.hist) if (e.d && e.d <= d0 && (cv.days.get(e.d) || '') < d0) cv.days.set(e.d, d0);
        } else if (d0 > cv.all) cv.all = d0;
      }
      return out;
    }
    // 二重に数えない予約：トレタから取り込んだ過去の予約で、お客様のトレタの来店回数にもう入っているもの。
    // 統合の時に「どのトレタの回数にも入っていない」と分かった予約（keepCount）は、いつも数える
    _countedInImp(r, cover) {
      if (r.src !== 'toreta' || r.status === 'booked' || !r.customerId || r.keepCount) return false;
      const cv = cover.get(r.customerId);
      if (!cv) return false;
      if (cv.all && r.date <= cv.all) return true;
      return cv.days.has(r.date);
    }
    _custStats() {
      if (this._stats) return this._stats;
      const m = new Map(), impDays = this._impCover();
      for (const r of this.db.reservations) {
        if (!r.customerId) continue;
        let s = m.get(r.customerId);
        if (!s) { s = { visits: 0, cancels: 0, noshows: 0, last: '', next: '', lastAny: '', first: '', dates: [] }; m.set(r.customerId, s); }
        if (r.date > s.lastAny) s.lastAny = r.date;
        if (this._countedInImp(r, impDays)) continue;
        if (VISITED.has(r.status)) { s.visits++; s.dates.push(r.date + (r.time ? ' ' + r.time : '')); if (r.date > s.last) s.last = r.date; if (!s.first || r.date < s.first) s.first = r.date; }
        else if (r.status === 'cancel') s.cancels++;
        else if (r.status === 'noshow') s.noshows++;
        else if (r.status === 'booked' && (!s.next || r.date < s.next)) s.next = r.date;
      }
      // トレタから取り込んだ来店の記録を足す（取り込んだ時点までの回数と日付）
      for (const c of this.db.customers) for (const im of impsOf(c)) {
        let s = m.get(c.id);
        if (!s) { s = { visits: 0, cancels: 0, noshows: 0, last: '', next: '', lastAny: '', first: '', dates: [] }; m.set(c.id, s); }
        s.visits += im.visits || 0; s.cancels += im.cancels || 0; s.noshows += im.noshows || 0;
        // 来店した日時（取消・No Showを除く）。前の形の取り込み（日付だけ）も読めるようにする
        const seen = im.hist ? im.hist.filter((e) => !e.x).map((e) => (e.t ? e.d + ' ' + e.t : e.d)) : (im.dates || []);
        for (const dt of seen) {
          const d = dt.slice(0, 10);
          if (d > (im.day || (im.at || '').slice(0, 10))) continue; // 取り込んだ日より先の日付（その時の予定）は来店に数えない
          s.dates.push(dt);
          if (d > s.last) s.last = d;
          if (d > s.lastAny) s.lastAny = d;
          if (!s.first || d < s.first) s.first = d;
        }
        // 履歴に載っていない古い来店がある時は、初来店は「この日より前」としか言えない
        if ((im.visits || 0) > seen.filter((dt) => dt.slice(0, 10) <= (im.day || (im.at || '').slice(0, 10))).length) s.firstBefore = true;
        if (im.registeredAt && (!s.first || im.registeredAt < s.first)) { s.first = im.registeredAt; s.firstBefore = false; } // トレタの履歴は最近の分だけのことがあるので、登録日も見る
      }
      for (const s of m.values()) s.recent = [...new Set(s.dates)].sort().reverse().slice(0, 5); // 新しい順の来店日時（「2025-06-14 18:00」の形）
      this._stats = m;
      return m;
    }

    _brief(c) {
      if (!c) return null;
      const s = this._custStats().get(c.id) || { visits: 0, cancels: 0, noshows: 0, last: '', next: '', first: '', recent: [] };
      const out = { id: c.id, no: c.no, name: c.name, kana: c.kana, lastName: c.lastName || '', firstName: c.firstName || '', lastKana: c.lastKana || '', firstKana: c.firstKana || '', phone: c.phone, hidden: !!c.hidden, tags: c.tags };
      for (const k of Object.keys(CUST_TEXT)) out[k] = c[k] || '';
      return Object.assign(out, { visits: s.visits, cancels: s.cancels, noshows: s.noshows, last: s.last, next: s.next, first: s.first || '', firstBefore: !!s.firstBefore, recent: s.recent || [], imported: impsOf(c).length ? { visits: impsOf(c).reduce((n, im) => n + (im.visits || 0), 0), at: impsOf(c).map((im) => im.at || '').sort().pop() } : null });
    }

    _staleBefore() {
      const d = new Date();
      d.setFullYear(d.getFullYear() - this.db.settings.retentionYears);
      return localDate(d);
    }

    listCustomers(opt) {
      opt = opt || {};
      const q = normText(opt.q || '');
      const qd = normPhone(opt.q || '');
      const limit = Math.min(Math.max(+opt.limit || 200, 1), 1000);
      const stats = this._custStats();
      const staleBefore = this._staleBefore();
      // 「非表示」にしたお客様は、ふつうの一覧には出さない（非表示の一覧でだけ見る）
      let list = this.db.customers.filter((c) => (opt.hidden ? !!c.hidden : !c.hidden));
      if (q) {
        list = list.filter((c) => normText(c.name).includes(q) || normText(c.kana).includes(q) || normText(c.company).includes(q)
          || normText(c.memo).includes(q) || (qd.length >= 3 && (normPhone(c.phone).includes(qd) || normPhone(c.phone2).includes(qd))) || c.tags.some((t) => normText(t).includes(q)));
      }
      if (opt.tag) { const tg = normText(opt.tag); list = list.filter((c) => c.tags.some((t) => normText(t) === tg)); }
      if (opt.minVisits) { const mv = +opt.minVisits; list = list.filter((c) => ((stats.get(c.id) || {}).visits || 0) >= mv); }
      if (opt.stale) {
        list = list.filter((c) => {
          const s = stats.get(c.id);
          const lastAct = (s && s.lastAny) || (c.createdAt || '').slice(0, 10);
          return lastAct < staleBefore;
        });
      }
      const total = list.length;
      const byKana = (a, b) => (normText(a.kana || a.name) || '￿').localeCompare(normText(b.kana || b.name) || '￿', 'ja') || a.no - b.no;
      const sorters = {
        kana: byKana, // お名前順（ふりがながあればふりがなで）
        kanaDesc: (a, b) => byKana(b, a),
        visits: (a, b) => b.visits - a.visits || byKana(a, b), // ご来店回数順
        visitsAsc: (a, b) => a.visits - b.visits || byKana(a, b),
        recent: (a, b) => (b.last || '').localeCompare(a.last || '') || b.no - a.no,
      };
      const out = list.map((c) => this._brief(c)).sort(sorters[opt.sort] || sorters.recent).slice(0, limit);
      const tags = [...new Set(this.db.customers.flatMap((c) => c.tags))].sort((a, b) => a.localeCompare(b, 'ja'));
      return { customers: out, total, all: this.db.customers.filter((c) => !c.hidden).length, hiddenCount: this.db.customers.filter((c) => c.hidden).length, staleBefore, tags };
    }

    // お客様が来店した時に頼んだコース（多い順）。台帳にないトレタのコース名も数える
    _courseSummary(customerId) {
      const m = new Map();
      for (const r of this.db.reservations) {
        if (r.customerId !== customerId || !VISITED.has(r.status)) continue;
        const names = [];
        for (const c of r.courses) { const k = this.db.courses.find((x) => x.id === c.courseId); if (k) names.push([k.name, c.count]); }
        for (const c of r.extCourses || []) names.push([c.name, c.count]);
        for (const [name, count] of names) {
          const x = m.get(name) || { name, times: 0, people: 0, last: '' };
          x.times++; x.people += count || 0; if (r.date > x.last) x.last = r.date;
          m.set(name, x);
        }
      }
      return [...m.values()].sort((a, b) => b.times - a.times || b.last.localeCompare(a.last));
    }

    getCustomer(id) {
      const c = this.db.customers.find((x) => x.id === id);
      if (!c) throw bad('お客様が見つかりません', 404);
      const history = this.db.reservations.filter((r) => r.customerId === id)
        .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time)).map((r) => this._resOut(r, true));
      const im = combineImps(impsOf(c));
      return { customer: this._brief(c), history, courseSummary: this._courseSummary(id), imported: im ? { visits: im.visits || 0, cancels: im.cancels || 0, noshows: im.noshows || 0, dates: im.dates || [], hist: im.hist || null, shop: im.shop || '', tv: im.tv == null ? null : im.tv, day: im.day || '', raw: im.raw || '', registeredAt: im.registeredAt || '', at: im.at || '', toretaId: im.id || '', parts: im.parts || 1 } : null, similar: this.similarCustomers(id) };
    }

    _custFields(input, cur) {
      // お名前は「姓・名」「せい・めい」で受け取る（1つの欄で来た時は空白で分ける）
      let last = input.lastName, first = input.firstName, lastK = input.lastKana, firstK = input.firstKana;
      if (last == null && first == null && input.name != null) [last, first] = splitName(input.name);
      if (lastK == null && firstK == null && input.kana != null) [lastK, firstK] = splitName(input.kana);
      if (last == null && first == null && cur) { last = cur.lastName; first = cur.firstName; }
      if (lastK == null && firstK == null && cur) { lastK = cur.lastKana; firstK = cur.firstKana; }
      last = str(last, 30); first = str(first, 30); lastK = str(lastK, 30); firstK = str(firstK, 30);
      const name = [last, first].filter(Boolean).join(' '), kana = [lastK, firstK].filter(Boolean).join(' ');
      let phone = str(input.phone != null ? input.phone : cur && cur.phone, 30).normalize('NFKC');
      if (normPhone(phone) === WALKIN) phone = '';
      if (!name && !kana && !normPhone(phone)) throw bad('携帯番号かお名前を入力してください');
      const tags = Array.isArray(input.tags) ? [...new Set(input.tags.map((t) => str(t, 20)).filter(Boolean))].slice(0, 20) : (cur ? cur.tags : []);
      const out = { name: name || kana, kana, lastName: last, firstName: first, lastKana: lastK, firstKana: firstK, phone, tags, hidden: input.hidden != null ? !!input.hidden : !!(cur && cur.hidden) };
      for (const [k, max] of Object.entries(CUST_TEXT)) out[k] = str(input[k] != null ? input[k] : cur && cur[k], max);
      out.phone2 = out.phone2.normalize('NFKC');
      for (const k of ['email', 'email2']) if (out[k] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out[k])) throw bad('メールアドレスの形が正しくありません');
      return out;
    }

    saveCustomer(input, id) {
      const c = this._saveCustomer(input, id);
      this.changed();
      return { customer: this._brief(c) };
    }

    _saveCustomer(input, id) {
      const now = new Date().toISOString();
      if (id) {
        const c = this.db.customers.find((x) => x.id === id);
        if (!c) throw bad('お客様が見つかりません', 404);
        Object.assign(c, this._custFields(input, c), { updatedAt: now });
        if (!this._bulk) this._log('お客様を変更', 'No.' + c.no);
        return c;
      }
      const c = { id: newId('c_'), no: ++this.db.seq.customer, ...this._custFields(input, null), createdAt: now, updatedAt: now };
      this.db.customers.push(c);
      if (!this._bulk) this._log('お客様を登録', 'No.' + c.no);
      return c;
    }

    // お客様の情報を消す。予約の記録は「お名前なし」として残す（集計の件数を保つため）
    deleteCustomer(id) {
      const i = this.db.customers.findIndex((x) => x.id === id);
      if (i < 0) throw bad('お客様が見つかりません', 404);
      const no = this.db.customers[i].no;
      this.db.customers.splice(i, 1);
      for (const r of this.db.reservations) {
        const mine = r.customerId === id;
        if (mine) { r.customerId = null; r.memo = ''; }
        // 変更履歴に残ったお名前・携帯番号・メモも消す（幹事さんの交代で、今は別の方の予約でも）
        for (const ev of r.history) {
          if (!ev.diff || !(mine || ev.c.includes(id))) continue;
          for (const x of ev.diff) {
            if (x[0] === 'メモ') { x[1] = x[1] && GONE; x[2] = x[2] && GONE; }
            else if (x[0] === 'ご予約者' || x[0] === '携帯番号') for (const i2 of [0, 1]) if (ev.c[i2] === id) x[i2 + 1] = x[i2 + 1] && GONE;
          }
        }
      }
      this._log('お客様の情報を消去', 'No.' + no);
      this.changed();
      return { ok: true };
    }

    // ---------- お客様の統合（同じ方が2人以上に分かれている時に1人にまとめる） ----------
    // 候補：携帯番号が同じ方、お名前が同じ方。「別の方」と決めた組は出さない
    _dupKeys(c) {
      const keys = [];
      for (const p of [c.phone, c.phone2]) { const d = normPhone(p); if (d && d !== WALKIN && d.length >= 8) keys.push(['phone', d]); }
      const nm = normText(c.name || ''), kn = normText(c.kana || '');
      if (nm.length >= 2) keys.push(['name', nm]); else if (kn.length >= 2) keys.push(['name', kn]);
      return keys;
    }
    // お客様がどこから来たか（統合の候補で見分けるための印）
    _origins() {
      const resBy = new Map();
      for (const r of this.db.reservations) {
        if (!r.customerId) continue;
        const o = resBy.get(r.customerId) || { toreta: 0, own: 0 };
        if (r.src === 'toreta' || r.toretaId) o.toreta++; else o.own++;
        resBy.set(r.customerId, o);
      }
      return (c) => {
        if (impsOf(c).length) return 'トレタの顧客データ';
        const o = resBy.get(c.id);
        if (c.src === 'toreta-res' || (o && o.toreta && !o.own)) return '予約の取り込みで登録';
        return 'この台帳で登録';
      };
    }
    _notSame(a, b) { return (a.notSame || []).includes(b.id) || (b.notSame || []).includes(a.id); }
    similarCustomers(id) {
      const c = this.db.customers.find((x) => x.id === id);
      if (!c) return [];
      const mine = this._dupKeys(c).map((k) => k.join(':'));
      const origin = this._origins();
      const out = [];
      for (const o of this.db.customers) {
        if (o.id === id || this._notSame(c, o)) continue;
        const hit = this._dupKeys(o).map((k) => k.join(':')).filter((k) => mine.includes(k));
        if (!hit.length) continue;
        out.push({ ...this._brief(o), origin: origin(o), why: hit.some((k) => k.startsWith('phone')) && hit.some((k) => k.startsWith('name')) ? 'お名前と携帯番号が同じ' : hit.some((k) => k.startsWith('phone')) ? '携帯番号が同じ' : 'お名前が同じ' });
      }
      return out.slice(0, 20);
    }
    duplicateGroups() {
      const by = new Map();
      for (const c of this.db.customers) for (const [kind, v] of this._dupKeys(c)) {
        const k = kind + ':' + v;
        if (!by.has(k)) by.set(k, { kind, list: [] });
        by.get(k).list.push(c);
      }
      const seen = new Set(), out = [], origin = this._origins();
      // 携帯番号が同じ組を先に出す（同じ方である見込みが高い）
      for (const kind of ['phone', 'name']) for (const g of by.values()) {
        if (g.kind !== kind || g.list.length < 2) continue;
        // 「別の方」と決めた相手しかいない方は外す
        const list = g.list.filter((c) => g.list.some((o) => o !== c && !this._notSame(c, o)));
        if (list.length < 2) continue;
        const key = list.map((c) => c.id).sort().join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        const both = kind === 'phone' && new Set(list.map((c) => normText(c.name || c.kana))).size === 1;
        out.push({ why: both ? 'お名前と携帯番号が同じ' : kind === 'phone' ? '携帯番号が同じ' : 'お名前が同じ（別の方のこともあります）', customers: list.map((c) => ({ ...this._brief(c), origin: origin(c) })) });
        if (out.length >= 300) break;
      }
      return { groups: out };
    }
    // 「同じ方ではない」と決めた組。候補に出さない
    markNotSame(id, otherId) {
      const a = this.db.customers.find((x) => x.id === id), b = this.db.customers.find((x) => x.id === otherId);
      if (!a || !b || a === b) throw bad('お客様が見つかりません', 404);
      a.notSame = [...new Set([...(a.notSame || []), b.id])].slice(-100);
      b.notSame = [...new Set([...(b.notSame || []), a.id])].slice(-100);
      a.updatedAt = b.updatedAt = new Date().toISOString();
      this._log('別のお客様として残す', 'No.' + a.no + '・No.' + b.no);
      this.changed();
      return { ok: true };
    }
    // keepId の方に、ids の方々をまとめる。予約の記録・来店回数・トレタの記録は引き継ぎ、
    // お名前・電話・メモなどは、残す方が空の欄だけを埋める（メモは書き足す）。まとめた方の登録は消える
    mergeCustomers(keepId, ids) {
      const keep = this.db.customers.find((x) => x.id === keepId);
      if (!keep) throw bad('残すお客様が見つかりません', 404);
      ids = [...new Set(Array.isArray(ids) ? ids : [])].filter((x) => x !== keepId);
      const others = ids.map((x) => this.db.customers.find((c) => c.id === x));
      if (!others.length || others.some((x) => !x)) throw bad('まとめるお客様が見つかりません', 404);
      const now = new Date().toISOString();
      let moved = 0;
      // まとめる前に、トレタの予約がどのお客様のトレタの来店回数に入っているかを決めておく。
      // どの回数にも入っていない予約は、まとめた後もいつも数える（来店回数が減らないように）
      const cover = this._impCover(), all = new Set([keep.id, ...ids]);
      for (const r of this.db.reservations) {
        if (!all.has(r.customerId) || r.src !== 'toreta' || r.status === 'booked' || r.keepCount) continue;
        if (!this._countedInImp(r, cover)) r.keepCount = true;
      }
      let imps = impsOf(keep);
      for (const o of others) {
        for (const r of this.db.reservations) {
          if (r.customerId === o.id) { r.customerId = keep.id; r.updatedAt = now; moved++; }
          for (const ev of r.history) if (ev.c && ev.c.includes(o.id)) ev.c = ev.c.map((x) => (x === o.id ? keep.id : x));
        }
        if (!keep.lastName && !keep.firstName && (o.lastName || o.firstName)) Object.assign(keep, { lastName: o.lastName || '', firstName: o.firstName || '' });
        if (!keep.lastKana && !keep.firstKana && (o.lastKana || o.firstKana)) Object.assign(keep, { lastKana: o.lastKana || '', firstKana: o.firstKana || '' });
        // 携帯番号：残す方にない番号は、空いている欄に入れる
        const have = () => [keep.phone, keep.phone2].map(normPhone).filter((d) => d && d !== WALKIN);
        for (const p of [o.phone, o.phone2]) {
          const d = normPhone(p);
          if (!d || d === WALKIN || have().includes(d)) continue;
          if (!have().length || !normPhone(keep.phone) || normPhone(keep.phone) === WALKIN) keep.phone = p; else if (!keep.phone2) keep.phone2 = p;
        }
        for (const [k, max] of Object.entries(CUST_TEXT)) {
          if (k === 'phone2') continue;
          const a = keep[k] || '', b = o[k] || '';
          if (!b || a === b) continue;
          if (!a) keep[k] = b;
          else if (['memo', 'feature', 'likes', 'dislikes', 'related', 'allergy'].includes(k) && !a.includes(b)) keep[k] = str(a + (k === 'memo' ? '\n' : '・') + b, max);
        }
        keep.tags = [...new Set([...(keep.tags || []), ...(o.tags || [])])].slice(0, 20);
        if (o.createdAt && (!keep.createdAt || o.createdAt < keep.createdAt)) keep.createdAt = o.createdAt;
        keep.notSame = [...new Set([...(keep.notSame || []), ...(o.notSame || [])])].filter((x) => x !== keep.id && !ids.includes(x)).slice(-100);
        for (const im of impsOf(o)) { imps = imps.filter((x) => !(x.id && x.id === im.id)); imps.push(im); }
      }
      setImps(keep, imps);
      keep.name = [keep.lastName, keep.firstName].filter(Boolean).join(' ') || keep.name || '';
      keep.kana = [keep.lastKana, keep.firstKana].filter(Boolean).join(' ') || keep.kana || '';
      if (!keep.name) keep.name = keep.kana;
      keep.updatedAt = now;
      for (let i = this.db.customers.length - 1; i >= 0; i--) if (ids.includes(this.db.customers[i].id)) this.db.customers.splice(i, 1);
      for (const c of this.db.customers) if (c.notSame) c.notSame = c.notSame.map((x) => (ids.includes(x) ? keep.id : x)).filter((x) => x !== c.id);
      this._log('お客様を統合', 'No.' + keep.no + ' に ' + others.map((o) => 'No.' + o.no).join('・') + ' をまとめた（予約' + moved + '件）');
      this.changed();
      return { customer: this._brief(keep), moved, merged: others.length };
    }

    // ---------- トレタなどの顧客CSVから取り込む ----------
    // rows：見出しを除いた行、map：列ごとの項目名（guessImportMap の形）。この端末の中だけで行う
    // 同じお客様（トレタの顧客ID、または同じ電話番号で名前が合う人）は1人にまとめる。CSVの空の欄で今の情報は消さない
    importCustomers(rows, map) {
      if (!Array.isArray(rows) || !Array.isArray(map)) throw bad('取り込むデータが正しくありません');
      if (rows.length > 20000) throw bad('一度に取り込めるのは2万件までです');
      const now = new Date().toISOString(), today = localDate();
      const res = { added: 0, updated: 0, skipped: 0, problems: [] };
      const note = (msg) => { if (res.problems.length < 50) res.problems.push(msg); };
      const byTid = new Map(), byPhone = new Map();
      const index = (c) => {
        for (const im of impsOf(c)) if (im.id) byTid.set(im.id, c);
        for (const p of [c.phone, c.phone2]) { const d = normPhone(p); if (d && d !== WALKIN) { if (!byPhone.has(d)) byPhone.set(d, []); if (!byPhone.get(d).includes(c)) byPhone.get(d).push(c); } }
      };
      this.db.customers.forEach(index);
      const num = (x) => { const n = parseInt(String(x || '').normalize('NFKC').replace(/[^\d]/g, ''), 10); return Number.isFinite(n) ? Math.min(n, 100000) : 0; };
      const flag = (x) => /^(1|true|yes|○|◯|はい|vip|要注意)$/i.test(String(x || '').normalize('NFKC').trim());
      const pick = (x, table) => { const t = String(x || '').normalize('NFKC').trim(); return table[t] || t; };
      const hi = map.indexOf('history');
      rows.forEach((row, i) => {
        // 「ご予約履歴」が何列にも分かれて書き出された時は、1つにまとめてから読む（後ろの列がずれないように）
        if (hi >= 0 && row.length > map.length) {
          const extra = row.length - map.length;
          row = [...row.slice(0, hi), row.slice(hi, hi + extra + 1).join(' '), ...row.slice(hi + extra + 1)];
        }
        const v = {};
        map.forEach((k, j) => { if (k && row[j] != null) v[k] = str(row[j], k === 'history' ? 20000 : k === 'memo' ? 1000 : 200); });
        for (const k of ['phone', 'phone2', 'workPhone']) if (v[k]) v[k] = fixPhone(v[k]);
        const input = {};
        for (const k of ['lastName', 'firstName', 'lastKana', 'firstKana', 'phone', ...Object.keys(CUST_TEXT)]) if (v[k]) input[k] = v[k];
        if (v.gender) input.gender = pick(v.gender, { 1: '男性', 2: '女性', 3: '不明' });
        if (v.smoking) input.smoking = pick(v.smoking, { 1: '喫煙', 2: '非喫煙' });
        if (v.dm) input.dm = pick(v.dm, { 1: '可', 2: '不可' });
        for (const k of ['email', 'email2']) if (input[k] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input[k])) { note((i + 2) + '行目：メールアドレスの形が正しくないので、メールアドレスは入れませんでした'); delete input[k]; }
        const tags = v.tags ? v.tags.split(/[,、，/／|｜\n]+/).map((t) => t.trim()).filter(Boolean) : [];
        if (flag(v.vip)) tags.push('VIP');
        if (flag(v.caution)) tags.push('要注意');
        const nameIn = [input.lastName, input.firstName].filter(Boolean).join(' '), kanaIn = [input.lastKana, input.firstKana].filter(Boolean).join(' ');
        if (!nameIn && !kanaIn && !normPhone(input.phone)) { res.skipped++; note((i + 2) + '行目：お名前も電話番号もないので飛ばしました'); return; }
        let c = v.toretaId ? byTid.get(v.toretaId) : null;
        if (!c) {
          for (const p of [input.phone, input.phone2]) {
            const d = normPhone(p);
            if (!d || d === WALKIN) continue;
            c = (byPhone.get(d) || []).find((x) => !x.name || (!nameIn && !kanaIn) || normText(x.name) === normText(nameIn) || normText(x.kana) === normText(kanaIn) || normText(x.name) === normText(kanaIn));
            if (c) break;
          }
        }
        try {
          if (c) {
            // すでに持っている電話番号は入れ直さない（統合した方の2つ目の番号が消えないように）
            const mine = [c.phone, c.phone2].map(normPhone);
            for (const k of ['phone', 'phone2']) if (input[k] && mine.includes(normPhone(input[k]))) delete input[k];
            if (input.phone && normPhone(c.phone) && !c.phone2) input.phone2 = c.phone; // 新しい番号に変わった時は、前の番号を2つ目に残す
            // 統合したお客様（トレタの顧客が2人以上）は、空いている欄だけを埋める
            if (c.imps) for (const k of Object.keys(input)) if (c[k]) delete input[k];
            Object.assign(c, this._custFields({ ...input, tags: [...new Set([...c.tags, ...tags])] }, c), { updatedAt: now });
            res.updated++;
          } else {
            c = { id: newId('c_'), no: ++this.db.seq.customer, ...this._custFields({ ...input, tags: [...new Set(tags)] }, null), createdAt: now, updatedAt: now };
            this.db.customers.push(c);
            res.added++;
          }
        } catch (e) { res.skipped++; note((i + 2) + '行目：' + e.message); return; }
        // 来店回数：ご予約履歴の「取消でない・今日までの日」を数える。トレタの来店回数（来店予定を含む）から予定の分を引いた数のほうが多ければ、そちら
        const hist = historyIn(v.history);
        const visited = hist.filter((e) => !e.x && e.d <= today), future = hist.filter((e) => !e.x && e.d > today).length;
        const shops = new Map();
        for (const e of hist) if (e.s) shops.set(e.s, (shops.get(e.s) || 0) + 1);
        const shop = [...shops.entries()].sort((a, b) => b[1] - a[1])[0];
        const mainShop = shop ? shop[0] : '';
        const impId = v.toretaId || (impsOf(c).length === 1 ? impsOf(c)[0].id : '') || '';
        const newImp = {
          src: 'toreta', id: impId,
          visits: Math.max(visited.length, num(v.visits) - future), tv: v.visits ? num(v.visits) : null,
          cancels: Math.max(num(v.cancels), hist.filter((e) => e.x === 'cancel').length), noshows: Math.max(num(v.noshows), hist.filter((e) => e.x === 'noshow').length),
          shop: mainShop,
          // 店名はいちばん多い店と違う時だけ残す（大きさを抑えるため）
          hist: hist.slice(-300).map((e) => { const o = { d: e.d, t: e.t }; if (e.s && e.s !== mainShop) o.s = e.s; if (e.x) o.x = e.x; return o; }),
          dates: visited.map((e) => e.d).slice(-300),
          raw: hist.length ? '' : (v.history || '').slice(0, 4000), registeredAt: datesIn(v.registeredAt)[0] || '', at: now, day: today,
        };
        // 同じトレタの顧客の記録は入れ替え、別のトレタの顧客（統合した方・電話番号と名前が同じ方）の記録は並べて残す
        setImps(c, [...impsOf(c).filter((im) => im.id && im.id !== impId), newImp]);
        index(c);
      });
      this._log('顧客をCSVから取り込み', '追加' + res.added + '・更新' + res.updated + '・飛ばした' + res.skipped);
      this.changed();
      return res;
    }

    // ---------- トレタの予約CSVから取り込む ----------
    // 今日から先の予約だけを取り込む（過去の来店は顧客データの来店回数に入っているので、二重に数えない）。
    // キャンセル・No Show・ご来店済みの予約は取り込まない。同じトレタの予約IDは、もう一度取り込んでも1件のまま（直した所は入れ替える）
    importReservations(rows, map, opt) {
      if (!Array.isArray(rows) || !Array.isArray(map)) throw bad('取り込むデータが正しくありません');
      if (rows.length > 30000) throw bad('一度に取り込めるのは3万件までです');
      const withPast = !!(opt && opt.past);
      const d = this.db, today = localDate();
      const res = { added: 0, updated: 0, past: 0, cancelled: 0, visited: 0, skipped: 0, noTable: 0, overlaps: 0, pastVisits: 0, pastCancels: 0, noStaff: 0, noStaffWeb: 0, problems: [] };
      const note = (msg) => { if (res.problems.length < 80) res.problems.push(msg); };
      const nk = (x) => String(x || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
      const tableBy = new Map(d.tables.map((t) => [nk(t.name), t]));
      const courseBy = d.courses.map((c) => [nk(c.name), c]);
      const byTid = new Map();
      for (const c of d.customers) for (const im of impsOf(c)) if (im.id) byTid.set(String(im.id), c);
      const byRes = new Map(d.reservations.filter((r) => r.toretaId).map((r) => [r.toretaId, r]));
      // お客様を探すための索引（電話番号・電話番号のないお名前）。1件ずつ全員を調べると遅いので、先に作っておく
      const byPhone = new Map(), byNameOnly = new Map();
      const addIdx = (c) => {
        let has = false;
        for (const p0 of [c.phone, c.phone2]) { const dg = normPhone(p0); if (dg && dg !== WALKIN) { has = true; if (!byPhone.has(dg)) byPhone.set(dg, []); byPhone.get(dg).push(c); } }
        const nm = normText(c.name || c.kana || '');
        if (!has && nm) { if (!byNameOnly.has(nm)) byNameOnly.set(nm, []); byNameOnly.get(nm).push(c); }
      };
      d.customers.forEach(addIdx);
      const num = (x, dflt) => { const t = String(x == null ? '' : x).normalize('NFKC').replace(/[^\d]/g, ''); return t === '' ? dflt : Math.min(+t, 300); };
      // キャンセルの欄：はっきりキャンセルと分かる書き方（1・TRUE・キャンセル・日時など）の時だけキャンセルにする
      const yes = (x) => {
        const t = String(x == null ? '' : x).normalize('NFKC').trim();
        if (!t) return false;
        if (/^(1|true|yes|y|はい|○|◯|●|✓|済|済み|キャンセル|キャンセル済み?|cancel|cancell?ed|取消|取消済み?|取り消し)$/i.test(t)) return true;
        return !!dateTimeIn(t) && /\d{4}/.test(t);
      };
      const srcOf = chanGroup;
      this._bulk = true;
      try {
      rows.forEach((row, i) => {
        const line = (i + 2) + '行目';
        const v = {};
        map.forEach((k, j) => { if (k && row[j] != null) v[k] = str(row[j], k === 'memo' ? 1000 : 300); });
        for (const k of ['phone', 'phone2']) if (v[k]) v[k] = fixPhone(v[k]);
        if (!Object.values(v).some(Boolean)) return;
        const at = dateTimeIn(v.start);
        if (!at || !at.t) { res.skipped++; note(line + '：予約の日時が読めないので飛ばしました'); return; }
        if (at.d < today && !withPast) { res.past++; return; }
        const vs = String(v.visit || '').normalize('NFKC').trim();
        const isCancel = yes(v.cancel) || /^(キャンセル|cancel)/i.test(vs);
        // 来店ステータスは、今日までの予約の時だけ見る（先の日の予約は、まだ来店していないので）
        let status = 'booked';
        if (isCancel) status = 'cancel';
        else if (at.d <= today) {
          if (/no[\s_-]*show|ノーショー|無断/i.test(vs)) status = 'noshow';
          else if (at.d < today || /退店|着席|来店済|visited|seated|checked|left/i.test(vs) || (/来店/.test(vs) && !/未来店|来店前|予定|待ち/.test(vs))) status = 'left';
        }
        if (!withPast || at.d > today) {
          // 今日から先の予約だけを入れる時：キャンセル・No Show・ご来店済みは入れない
          if (status === 'cancel' || status === 'noshow') { res.cancelled++; return; }
          if (status === 'left') { res.visited++; return; }
        } else if (status === 'cancel' || status === 'noshow') res.pastCancels++;
        else if (status === 'left') res.pastVisits++;
        // 終わりの時刻（日付をまたぐ時は 24時を足す）
        const slot = slotAt(this.db.settings, at.d, at.t);
        let stayMin = slot.stay;
        const e = dateTimeIn(v.end) || (/(\d{1,2}):(\d{2})/.exec(String(v.end || '').normalize('NFKC')) ? { d: at.d, t: (() => { const m2 = /(\d{1,2}):(\d{2})/.exec(String(v.end).normalize('NFKC')); return pad(+m2[1]) + ':' + m2[2]; })() } : null);
        if (e && e.t) {
          let em = toMin(e.t) + (e.d > at.d ? 24 * 60 : 0);
          if (em <= toMin(at.t) && !(e.d > at.d)) em += 24 * 60;
          const st = em - toMin(at.t);
          if (st >= 15 && st <= 720) stayMin = st;
        }
        // テーブル（名前でつなぐ。全部の名前で合わなければ区切って探す）
        let tableIds = [];
        const tRaw = String(v.tables || '').trim();
        if (tRaw) {
          const whole = tableBy.get(nk(tRaw));
          if (whole) tableIds = [whole.id];
          else {
            const miss = [];
            for (const part of tRaw.split(/[,、，/／|｜\n・\s]+/).filter(Boolean)) { const t = tableBy.get(nk(part)); if (t) tableIds.push(t.id); else miss.push(part); }
            if (miss.length) note(line + '（' + at.d.replace(/-/g, '/') + ' ' + at.t + '）：テーブル「' + miss.join('・') + '」が台帳にないので、' + (tableIds.length ? 'ほかのテーブルだけ' : 'ウェイティング') + 'に入れました');
          }
        }
        if (!tableIds.length) res.noTable++;
        // 人数：大人・お子様の欄があればそれを、なければ「人数」を使う
        const adults = num(v.adults, null), kids = num(v.kids, 0) || 0;
        let input;
        if (adults != null && adults + kids > 0) input = { adults, adultsMin: num(v.adultsMin, adults), kids, kidsMin: num(v.kidsMin, kids) };
        else {
          const g = num(v.guests, null) || num(v.guestsMin, null) || 1;
          input = { adults: g, adultsMin: Math.min(num(v.guestsMin, g), g), kids: 0, kidsMin: 0 };
        }
        if (input.adultsMin > input.adults) input.adultsMin = input.adults;
        if (input.kidsMin > input.kids) input.kidsMin = input.kids;
        const guests = input.adults + input.kids;
        // コース：台帳にあるコースの名前と合えばコースに、合わなければメモに残す
        const courses = [], courseMemo = [], extCourses = [];
        for (const part of String(v.courses || '').split(/[,、，\n]+/).map((x) => x.trim()).filter(Boolean)) {
          const cm = /^(.*?)[\s]*(?:[×xX＊*]\s*(\d+)|\((\d+)\s*名?\)|（(\d+)\s*名?）|(\d+)\s*名)\s*$/.exec(part.normalize('NFKC'));
          const name = cm ? cm[1].trim() : part, count = cm ? +(cm[2] || cm[3] || cm[4] || cm[5]) : guests;
          const hit = courseBy.find(([n]) => n === nk(name)) || courseBy.find(([n]) => n && (nk(name).includes(n) || n.includes(nk(name))));
          if (hit && courses.length < 10) courses.push({ courseId: hit[1].id, count: Math.min(count || guests, 300) });
          else { courseMemo.push(part); if (extCourses.length < 10) extCourses.push({ name: str(name, 60), count: Math.min(count || guests, 300) }); }
        }
        const source = srcOf(v.source || v.sourceKey);
        const channel = str(String(v.source || '').normalize('NFKC').trim(), 40); // トレタの経路の名前（Googleで予約など）をそのまま残す
        const nameIn = [v.lastName, v.firstName].filter(Boolean).join(' ');
        const memo = [v.memo,
          v.opt1 && 'オプション1：' + v.opt1, v.opt2 && 'オプション2：' + v.opt2,
          v.courseTotal && String(v.courseTotal).replace(/[^\d]/g, '') !== '' && +String(v.courseTotal).replace(/[^\d]/g, '') > 0 && 'コース金額：' + v.courseTotal,
          v.resName && normText(v.resName) !== normText(nameIn) && 'ご予約名：' + v.resName,
        ].filter(Boolean).join('\n');
        const tags = String(v.tags || '').split(/[,、，/／|｜\n]+/).map((x) => x.trim()).filter(Boolean);
        // お客様：トレタの顧客IDで、取り込んだお客様とつなぐ。なければ電話番号とお名前で探す（なければ新しく登録）
        let customerId = null;
        for (const id of String(v.custIds || '').split(/[^0-9A-Za-z_-]+/).filter(Boolean)) { const c = byTid.get(id); if (c) { customerId = c.id; break; } }
        const cust = {};
        if (!customerId) {
          for (const k of ['lastName', 'firstName', 'lastKana', 'firstKana', 'phone', 'phone2', 'company']) if (v[k]) cust[k] = v[k];
          for (const k of ['email', 'email2']) if (v[k] && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v[k])) cust[k] = v[k];
          // 電話番号（なければお名前）で、もういるお客様を探す。いれば、そのお客様の情報は書き換えない
          const nm = normText(nameIn || [v.lastKana, v.firstKana].filter(Boolean).join(' '));
          const ph = normPhone(v.phone);
          let same = [];
          if (ph && ph !== WALKIN) same = (byPhone.get(ph) || []).filter((c) => !nm || !c.name || normText(c.name) === nm || normText(c.kana) === nm);
          else if (nm) same = byNameOnly.get(nm) || [];
          if (same.length >= 1) customerId = same[0].id;
          else if (nm || (ph && ph !== WALKIN)) {
            try { const c = this._saveCustomer(cust, null); c.src = 'toreta-res'; addIdx(c); customerId = c.id; } catch (e) { note(line + '：お客様を登録できませんでした（' + e.message + '）'); }
          }
        }
        const cur = v.toretaResId ? byRes.get(v.toretaResId) : null;
        try {
          const out = this.saveReservation({
            date: at.d, time: at.t, stayMin, resetMin: cur ? cur.resetMin : slot.reset, ...input, tableIds, courses, extCourses, source, channel, memo, tags,
            staff: v.staff || (cur && cur.staff) || '', status, allowOverlap: true, // ファイルの担当者が空の時は、台帳で入れた担当者を消さない
            ...(customerId ? { customerId } : cur ? {} : { customerId: null }),
          }, cur ? cur.id : undefined);
          const r = out.saved;
          r.src = 'toreta';
          if (v.toretaResId) { r.toretaId = v.toretaResId; byRes.set(v.toretaResId, r); }
          const rec = dateTimeIn(v.receivedAt);
          if (!cur && rec) r.createdAt = rec.d + 'T' + (rec.t || '00:00') + ':00+09:00';
          if (status === 'booked' && this._conflicts(r).length) res.overlaps++;
          if (cur) res.updated++; else res.added++;
          if (!r.staff) { res.noStaff++; if (source === 'ネット予約') res.noStaffWeb++; } // 担当者が空の予約（理由を見分けるため、ネット予約は別に数える）
          if (!res.first || at.d < res.first) res.first = at.d;
          if (!res.last || at.d > res.last) res.last = at.d;
        } catch (err) { res.skipped++; note(line + '（' + at.d.replace(/-/g, '/') + ' ' + at.t + '）：' + err.message); }
      });
      } finally { this._bulk = false; }
      this._log('予約をCSVから取り込み', '追加' + res.added + '・更新' + res.updated + '・過去の来店' + res.pastVisits + '・過去の取消' + res.pastCancels + '・入れなかった過去' + res.past + '・取消' + res.cancelled + '・来店済み' + res.visited + '・飛ばした' + res.skipped);
      this.changed();
      return res;
    }

    // ---------- 予約 ----------
    _occEnd(r) { return toMin(r.time) + r.stayMin + (r.resetMin || 0); }

    // 予約の気になる点（受付履歴の「問題のある予約」、台帳の！の印）
    flags(r) {
      const d = this.db, st = d.settings, out = [];
      if (!ACTIVE.has(r.status)) return out;
      const hs = hoursFor(st, r.date), t0 = toMin(r.time);
      if (!hs.length) out.push('休業日');
      else if (!hs.some((x) => t0 >= toMin(x.open) && t0 + r.stayMin <= toMin(x.close))) out.push('営業時間外');
      const ts = r.tableIds.map((t) => d.tables.find((x) => x.id === t)).filter(Boolean);
      if (!ts.length) out.push('席未定');
      else {
        if (r.guests > ts.reduce((a, t) => a + t.cap, 0)) out.push('席不足');
        else if (r.guests < ts.reduce((a, t) => a + (t.min || 1), 0)) out.push('席過剰');
        if (this._conflicts(r).length) out.push('重複');
      }
      return out;
    }

    _resOut(r, noCustomer) {
      const out = { ...r, tableIds: [...r.tableIds], courses: r.courses.map((c) => ({ ...c })), tags: [...r.tags], history: r.history.map((x) => ({ ...x })), flags: this.flags(r) };
      if (!noCustomer) out.customer = r.customerId ? this._brief(this.db.customers.find((c) => c.id === r.customerId)) : null;
      return out;
    }

    listReservations(from, to) {
      if (!isDate(from) || !isDate(to)) throw bad('日付が正しくありません');
      const list = this.db.reservations.filter((r) => r.date >= from && r.date <= to)
        .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).map((r) => this._resOut(r));
      return { reservations: list, info: from === to ? this.db.dayInfo[from] || '' : '' };
    }

    _conflicts(res) {
      if (!ACTIVE.has(res.status) || !res.tableIds.length) return [];
      const s = toMin(res.time), e = this._occEnd(res);
      return this.db.reservations.filter((o) => {
        if (o.id === res.id || o.date !== res.date || !ACTIVE.has(o.status)) return false;
        if (!o.tableIds.some((t) => res.tableIds.includes(t))) return false;
        return s < this._occEnd(o) && toMin(o.time) < e;
      }).map((o) => {
        const c = o.customerId && this.db.customers.find((x) => x.id === o.customerId);
        return { id: o.id, time: o.time, stayMin: o.stayMin, guests: o.guests, name: c ? c.name : '', tables: o.tableIds.filter((t) => res.tableIds.includes(t)).map((t) => (this.db.tables.find((x) => x.id === t) || {}).name || '') };
      });
    }

    // その時間に埋まっているテーブルと、自動で割り当てるテーブル（人数が定員の範囲に入る、いちばん小さい空きテーブル）
    availability(date, time, stayMin, guests, excludeId, resetMin) {
      if (!isDate(date)) throw bad('日付が正しくありません');
      if (!isTime(time)) throw bad('時刻が正しくありません');
      const s = toMin(time), e = s + int(stayMin, 15, 720, '滞在時間') + (+resetMin || 0);
      const busy = new Set();
      for (const r of this.db.reservations) {
        if (r.id === excludeId || r.date !== date || !ACTIVE.has(r.status)) continue;
        if (s < this._occEnd(r) && toMin(r.time) < e) r.tableIds.forEach((t) => busy.add(t));
      }
      const n = int(guests || 1, 1, 300, '人数');
      const fits = this.db.tables.map((t, i) => ({ t, i }))
        .filter(({ t }) => !busy.has(t.id) && (t.min || 1) <= n && n <= t.cap)
        .sort((a, b) => a.t.cap - b.t.cap || a.i - b.i);
      return { busy: [...busy], suggest: fits.length ? fits[0].t.id : null };
    }

    // ---------- 予約の変更履歴 ----------
    // その時の予約の内容を文字にする。変更の前と後で比べ、違う所だけを履歴に残す
    // （後でテーブルやコースの名前を変えても、履歴は変更した時の名前のまま読める）
    _snap(r) {
      const d = this.db, c = r.customerId ? d.customers.find((x) => x.id === r.customerId) : null;
      const range = (a, b) => (a != null && a !== b ? a + '-' : '') + b + '名';
      const courses = [...r.courses.map((x) => [(d.courses.find((k) => k.id === x.courseId) || {}).name, x.count]), ...(r.extCourses || []).map((x) => [x.name, x.count])]
        .filter(([n]) => n).map(([n, k]) => n + (k ? ' ' + k + '名' : '')).join('、');
      return {
        cid: r.customerId || '',
        v: {
          'ご予約者': c ? c.name || c.kana || '' : '', '携帯番号': c ? [c.phone, c.phone2].filter(Boolean).join(' / ') : '',
          '来店日時': r.date.replace(/-/g, '/') + ' ' + r.time + '〜' + toTime(toMin(r.time) + r.stayMin),
          '人数': range(r.guestsMin, r.guests) + (r.kids ? '（お子様' + range(r.kidsMin, r.kids) + '）' : ''),
          'テーブル': r.tableIds.map((t) => (d.tables.find((x) => x.id === t) || {}).name).filter(Boolean).join('、'),
          'コース': courses, '予約タグ': r.tags.join('、'), 'メモ': str(r.memo, 200), '予約経路': r.channel || r.source || '', '担当者': r.staff || '',
          '自由項目': r.free || '', '時間制限': r.timeLimit ? 'あり' : 'なし', 'リセットタイム': (r.resetMin || 0) + '分', '状態': STATUS_NAME[r.status] || r.status,
        },
      };
    }
    // 違う所だけを [項目, 前, 後] で返す。c は前と後のお客様（お客様の情報を消す時に、履歴からも消すため）
    _diff(a, b) {
      const diff = Object.keys(b.v).filter((k) => a.v[k] !== b.v[k]).map((k) => [k, a.v[k], b.v[k]]);
      return { diff, c: [a.cid, b.cid] };
    }

    saveReservation(input, id) {
      const d = this.db;
      const now = new Date().toISOString();
      const cur = id ? d.reservations.find((x) => x.id === id) : null;
      if (id && !cur) throw bad('予約が見つかりません', 404);
      const before = cur ? this._snap(cur) : null; // お客様の登録も書き換わることがあるので、先に控える
      const date = str(input.date, 10), time = str(input.time, 5);
      if (!isDate(date)) throw bad('日付が正しくありません');
      if (!isTime(time)) throw bad('時刻が正しくありません');
      const status = input.status == null ? (cur ? cur.status : 'booked') : str(input.status, 10);
      if (!STATUSES.includes(status)) throw bad('状態が正しくありません');
      const tableIds = [...new Set(Array.isArray(input.tableIds) ? input.tableIds.map(String) : [])].filter((t) => d.tables.some((x) => x.id === t));
      // 予約経路：source は5つのまとめ、channel はトレタなどの経路の名前（Googleで予約など。まとめと同じ時は空）
      // channel を渡さない時：まとめが前と同じなら前の名前を残す。source に経路の名前が来た時は、まとめを決めて名前を残す
      let source = str(input.source, 40), channel;
      if (input.channel != null) { channel = str(String(input.channel).normalize('NFKC').trim(), 40); if (!source && channel) source = chanGroup(channel); }
      else if (!source || SOURCES.includes(source)) channel = cur && cur.source === source ? cur.channel || '' : '';
      else { channel = str(source.normalize('NFKC').trim(), 40); source = chanGroup(channel); }
      if (source && !SOURCES.includes(source)) throw bad('予約経路が正しくありません');
      if (channel === source || SOURCES.includes(channel)) { if (SOURCES.includes(channel)) source = channel; channel = ''; }

      // 人数：大人・お子様それぞれ「最小〜最大」。最大の合計を人数として席に使う
      let adults, kids;
      if (input.adults != null && input.adults !== '') {
        adults = int(input.adults, 0, 300, '大人の人数');
        kids = int(input.kids == null || input.kids === '' ? 0 : input.kids, 0, 300, 'お子様の人数');
      } else {
        const g = int(input.guests, 1, 300, '人数');
        kids = int(input.kids == null || input.kids === '' ? (cur ? cur.kids || 0 : 0) : input.kids, 0, 300, 'お子様の人数');
        if (kids > g) throw bad('お子様の人数が、全体の人数より多くなっています');
        adults = g - kids;
      }
      const adultsMin = input.adultsMin == null || input.adultsMin === '' ? adults : int(input.adultsMin, 0, 300, '大人の人数');
      const kidsMin = input.kidsMin == null || input.kidsMin === '' ? kids : int(input.kidsMin, 0, 300, 'お子様の人数');
      if (adultsMin > adults || kidsMin > kids) throw bad('人数の「最小」が「最大」より多くなっています');
      const guests = adults + kids;
      if (guests < 1) throw bad('人数を入力してください');

      let stayMin;
      if (input.endTime) {
        const end = str(input.endTime, 5);
        if (!isTime(end) || toMin(end) <= toMin(time)) throw bad('終わりの時間が正しくありません');
        stayMin = int(toMin(end) - toMin(time), 15, 720, '滞在時間');
      } else stayMin = int(input.stayMin, 15, 720, '滞在時間');

      let courses;
      if (Array.isArray(input.courses)) {
        courses = input.courses.filter((c) => c && c.courseId).slice(0, 10).map((c) => {
          if (!d.courses.some((k) => k.id === c.courseId)) throw bad('コースが見つかりません');
          return { courseId: String(c.courseId), count: c.count === '' || c.count == null ? guests : int(c.count, 0, 300, 'コースの人数') };
        });
      } else if (input.courseId != null) {
        const cid = str(input.courseId, 40);
        if (cid && !d.courses.some((c) => c.id === cid)) throw bad('コースが見つかりません');
        courses = cid ? [{ courseId: cid, count: guests }] : [];
      } else courses = cur ? cur.courses : [];

      const free = str(input.free != null ? input.free : cur && cur.free, 30);
      const res = {
        id: cur ? cur.id : newId('r_'), no: cur ? cur.no : null, date, time, stayMin,
        timeLimit: input.timeLimit != null ? !!input.timeLimit : !!(cur && cur.timeLimit),
        resetMin: int(input.resetMin == null || input.resetMin === '' ? (cur ? cur.resetMin || 0 : 0) : input.resetMin, 0, 180, 'リセットタイム'),
        guests, guestsMin: adultsMin + kidsMin, adults, adultsMin, kids, kidsMin,
        tableIds, customerId: cur ? cur.customerId : null, courses, courseId: courses[0] ? courses[0].courseId : '', source, channel, memo: str(input.memo, 1000), status,
        staff: str(input.staff != null ? input.staff : cur && cur.staff, 30),
        tags: Array.isArray(input.tags) ? [...new Set(input.tags.map((t) => str(t, 20)).filter(Boolean))].slice(0, 20) : (cur && cur.tags) || [],
        free, createdAt: cur ? cur.createdAt : now, updatedAt: now, history: cur ? cur.history : [],
      };
      // トレタのコース名（台帳の設定にないもの）。取り込みの時だけ入れ替え、ふつうの変更では今のまま残す
      const ext = Array.isArray(input.extCourses) ? input.extCourses : cur && cur.extCourses;
      if (ext && ext.length) res.extCourses = ext;
      if (!input.allowOverlap) { const conflicts = this._conflicts(res); if (conflicts.length) return { conflicts }; }

      // お客様とのひも付け（携帯番号が「0000」はウォークイン）
      const ci = input.customer || {};
      let cust = { ...ci };
      if (normPhone(cust.phone) === WALKIN) cust.phone = '';
      const nameIn = str(cust.name, 60) || [cust.lastName, cust.firstName].map((x) => str(x, 30)).filter(Boolean).join(' ') || [cust.lastKana, cust.firstKana].map((x) => str(x, 30)).filter(Boolean).join(' ');
      const hasInfo = !!(nameIn || normPhone(cust.phone));
      if (input.customerId) {
        const c = d.customers.find((x) => x.id === input.customerId);
        if (!c) throw bad('お客様が見つかりません', 404);
        res.customerId = c.id;
        if (hasInfo) this._saveCustomer({ ...cust, tags: c.tags, memo: c.memo }, c.id);
      } else if (hasInfo) {
        // 電話番号とお名前が同じお客様がいれば、同じ人として扱う
        const ph = normPhone(cust.phone), nm = normText(nameIn);
        const same = ph ? d.customers.filter((c) => (normPhone(c.phone) === ph || normPhone(c.phone2) === ph) && (!nm || !c.name || normText(c.name) === nm || normText(c.kana) === nm)) : [];
        if (same.length === 1) {
          res.customerId = same[0].id;
          // 書き方だけ違う同じお名前なら、登録済みの書き方を残す
          const keepName = same[0].name ? { lastName: same[0].lastName, firstName: same[0].firstName, lastKana: cust.lastKana || same[0].lastKana, firstKana: cust.firstKana || same[0].firstKana } : {};
          this._saveCustomer({ ...cust, ...keepName, name: undefined, kana: undefined, phone: same[0].phone || cust.phone, allergy: cust.allergy != null ? cust.allergy : same[0].allergy, tags: same[0].tags, memo: same[0].memo }, same[0].id);
        } else {
          res.customerId = this._saveCustomer(cust, null).id;
        }
      } else if (input.customerId === null) {
        res.customerId = null;
      }

      if (!cur) res.no = ++d.seq.reservation;
      const ev = { t: now, type: cur ? (status === 'cancel' || status === 'noshow' ? 'cancel' : 'change') : 'new', staff: res.staff };
      if (this._bulk) ev.by = 'toreta';
      if (before) Object.assign(ev, this._diff(before, this._snap(res)));
      // 同じ内容のファイルを取り込み直しただけの時は、履歴を増やさない
      if (!(this._bulk && cur && !ev.diff.length)) res.history = [...res.history, ev];
      if (cur) { if (!res.extCourses) delete cur.extCourses; Object.assign(cur, res); } else d.reservations.push(res);
      // まとめて取り込む時は、1件ずつの記録と画面用の形づくりを省く（何千件でも速く終わるように）
      if (this._bulk) { this._stats = null; return { reservation: { id: res.id }, saved: cur || res }; }
      this._log(cur ? '予約を変更' : '予約を登録', '#' + res.no + ' ' + res.date + ' ' + res.time);
      this.changed();
      return { reservation: this._resOut(cur || res) };
    }

    setStatus(id, status, staff) {
      const r = this.db.reservations.find((x) => x.id === id);
      if (!r) throw bad('予約が見つかりません', 404);
      if (!STATUSES.includes(status)) throw bad('状態が正しくありません');
      const was = r.status, before = this._snap(r);
      r.status = status;
      r.updatedAt = new Date().toISOString();
      const ev = (type) => ({ t: r.updatedAt, type, staff: str(staff, 30) || r.staff, ...this._diff(before, this._snap(r)) });
      // 受付履歴：取消・無断はキャンセル、取消から戻した時は変更として残す（来店・退店は残さない）
      if ((status === 'cancel' || status === 'noshow') && ACTIVE.has(was)) r.history.push(ev('cancel'));
      else if (status !== was && !ACTIVE.has(was)) r.history.push(ev('change'));
      this._log('予約の状態を変更', '#' + r.no + ' ' + r.date + ' ' + r.time + ' → ' + status);
      this.changed();
      return { reservation: this._resOut(r) };
    }

    deleteReservation(id) {
      const i = this.db.reservations.findIndex((x) => x.id === id);
      if (i < 0) throw bad('予約が見つかりません', 404);
      const r = this.db.reservations[i];
      this.db.reservations.splice(i, 1);
      this._log('予約を削除', '#' + r.no + ' ' + r.date + ' ' + r.time);
      this.changed();
      return { ok: true };
    }

    // ---------- 受付履歴・予約を検索 ----------
    received(tab, limit) {
      limit = Math.min(Math.max(+limit || 10, 1), 2000);
      let rows = [];
      if (tab === 'problem') {
        const today = localDate();
        rows = this.db.reservations.filter((r) => r.date >= today && this.flags(r).length)
          .map((r) => ({ ev: r.history[r.history.length - 1] || { t: r.updatedAt, type: 'change' }, r }));
      } else {
        for (const r of this.db.reservations) for (const ev of r.history) if (!tab || tab === 'all' || ev.type === tab) rows.push({ ev, r });
      }
      rows.sort((a, b) => (b.ev.t || '').localeCompare(a.ev.t || ''));
      return { total: rows.length, rows: rows.slice(0, limit).map(({ ev, r }) => ({ t: ev.t, type: ev.type, staff: ev.staff || '', diff: ev.diff || null, reservation: this._resOut(r) })) };
    }

    search(q, limit) {
      q = str(q, 100);
      if (!q) return { reservations: [] };
      let list;
      const m = /^[#＃](\d+)$/.exec(q.normalize('NFKC'));
      if (m) list = this.db.reservations.filter((r) => r.no === +m[1]);
      else {
        const nq = normText(q), nd = normPhone(q);
        const custIds = new Set(this.db.customers.filter((c) => normText(c.name).includes(nq) || normText(c.kana).includes(nq) || normText(c.company).includes(nq)
          || (nd.length >= 3 && (normPhone(c.phone).includes(nd) || normPhone(c.phone2).includes(nd)))).map((c) => c.id));
        list = this.db.reservations.filter((r) => custIds.has(r.customerId) || normText(r.memo).includes(nq) || r.tags.some((t) => normText(t).includes(nq)));
      }
      list.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
      return { reservations: list.slice(0, Math.min(+limit || 200, 1000)).map((r) => this._resOut(r)) };
    }

    // ---------- ホーム（月のカレンダー） ----------
    homeMonth(ym) {
      if (!/^\d{4}-\d{2}$/.test(ym || '')) throw bad('年月が正しくありません');
      const first = ym + '-01';
      const start = addDays(first, -new Date(first + 'T00:00:00').getDay());
      const lastDay = addDays(ymAdd(ym, 1) + '-01', -1);
      const end = addDays(lastDay, 6 - new Date(lastDay + 'T00:00:00').getDay());
      const le = toMin(this.db.settings.lunchEnd), days = {};
      for (let s = start; s <= end; s = addDays(s, 1)) {
        const open = hoursFor(this.db.settings, s).map((x) => x.key);
        days[s] = { lunch: { groups: 0, guests: 0, off: !open.includes('lunch') }, dinner: { groups: 0, guests: 0, off: !open.includes('dinner') }, info: this.db.dayInfo[s] || '', closed: !open.length, hol: holidayName(s) };
      }
      for (const r of this.db.reservations) {
        if (r.date < start || r.date > end || !ACTIVE.has(r.status)) continue;
        const x = days[r.date][toMin(r.time) < le ? 'lunch' : 'dinner'];
        x.groups++; x.guests += r.guests;
      }
      return { ym, start, end, days };
    }

    month(ym) {
      if (!/^\d{4}-\d{2}$/.test(ym || '')) throw bad('年月が正しくありません');
      const days = {};
      for (const r of this.db.reservations) {
        if (!r.date.startsWith(ym)) continue;
        const x = days[r.date] || (days[r.date] = { groups: 0, guests: 0, cancels: 0 });
        if (ACTIVE.has(r.status)) { x.groups++; x.guests += r.guests; } else x.cancels++;
      }
      return { ym, days };
    }

    // ---------- 分析 ----------
    _active(from, to, basis) {
      return this.db.reservations.filter((r) => {
        if (!ACTIVE.has(r.status)) return false;
        const d = basis === 'accept' ? acceptDate(r) : r.date;
        return d >= from && d <= to;
      });
    }
    _sum(list) { return { groups: list.length, guests: list.reduce((a, r) => a + r.guests, 0) }; }

    analytics(kind, p) {
      p = p || {};
      const today = p.today && isDate(p.today) ? p.today : localDate();
      const ymNow = ymOf(today);
      const monthSpan = (ym) => [ym + '-01', addDays(ymAdd(ym, 1) + '-01', -1)];
      const res = this.db.reservations;
      if (kind === 'top') {
        const mon = monday(today);
        const weeks = [-1, 0, 1].map((w) => { const a = addDays(mon, 7 * w), b = addDays(a, 6); return { from: a, to: b, ...this._sum(this._active(a, b)) }; });
        const months = [-1, 0, 1].map((n) => { const ym = ymAdd(ymNow, n), [a, b] = monthSpan(ym); return { ym, ...this._sum(this._active(a, b)) }; });
        const days = [];
        for (let i = -7; i <= 7; i++) { const s = addDays(today, i); days.push({ date: s, ...this._sum(this._active(s, s)) }); }
        const off = int(p.week == null ? 0 : p.week, -1, 2, '週');
        const wStart = addDays(mon, 7 * off), wDays = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(wStart, i));
        const courseRows = this.db.courses.map((c) => ({ id: c.id, name: c.name, price: c.price, days: wDays.map((s) => res.filter((r) => r.date === s && ACTIVE.has(r.status)).reduce((a, r) => a + r.courses.filter((x) => x.courseId === c.id).reduce((b, x) => b + x.count, 0), 0)) }));
        const dayGuests = wDays.map((s) => this._sum(this._active(s, s)).guests);
        return { weeks, months, days, course: { week: off, days: wDays, rows: courseRows, dayGuests } };
      }
      if (kind === 'counts') {
        const basis = p.basis === 'accept' ? 'accept' : 'visit';
        const mode = p.mode || 'day';
        const year = int(p.year || today.slice(0, 4), 2000, 2100, '年'), month = int(p.month || today.slice(5, 7), 1, 12, '月');
        const ym = year + '-' + pad(month), [a, b] = monthSpan(ym);
        const dateOf = (r) => (basis === 'accept' ? acceptDate(r) : r.date);
        let rows;
        if (mode === 'month') {
          rows = [];
          for (let m = 1; m <= 12; m++) { const [x, y] = monthSpan(year + '-' + pad(m)); rows.push({ label: m + '月', ...this._sum(this._active(x, y, basis)) }); }
        } else {
          const list = this._active(a, b, basis);
          if (mode === 'day') {
            rows = [];
            for (let s = a; s <= b; s = addDays(s, 1)) rows.push({ label: +s.slice(5, 7) + '月' + +s.slice(8) + '日', ...this._sum(list.filter((r) => dateOf(r) === s)) });
          } else if (mode === 'hour') {
            const hourOf = (r) => (basis === 'accept' ? new Date(r.createdAt).getHours() : +r.time.slice(0, 2));
            rows = [];
            for (let hh = 0; hh < 30; hh++) { const l = list.filter((r) => hourOf(r) === hh); if (l.length || (hh >= 10 && hh <= 23)) rows.push({ label: hh + '時台', ...this._sum(l) }); }
          } else if (mode === 'weekday') {
            const W = ['日', '月', '火', '水', '木', '金', '土'];
            rows = [1, 2, 3, 4, 5, 6, 0].map((w) => ({ label: W[w] + '曜日', ...this._sum(list.filter((r) => new Date(dateOf(r) + 'T00:00:00').getDay() === w)) }));
          } else if (mode === 'lead') {
            const B = [[0, 0, '当日'], [1, 1, '前日'], [2, 3, '2〜3日前'], [4, 7, '4〜7日前'], [8, 14, '8〜14日前'], [15, 30, '15〜30日前'], [31, 1e9, '31日以上前']];
            const lead = (r) => Math.round((new Date(r.date + 'T00:00:00') - new Date(acceptDate(r) + 'T00:00:00')) / 86400000);
            rows = B.map(([x, y, label]) => ({ label, ...this._sum(list.filter((r) => { const n = Math.max(0, lead(r)); return n >= x && n <= y; })) }));
          } else throw bad('集計の種類が正しくありません');
        }
        return { mode, basis, year, month, rows };
      }
      if (kind === 'sources' || kind === 'cancels') {
        const months = ymRange(p.from || ymAdd(ymNow, -5), p.to || ymNow);
        if (kind === 'sources') {
          // group：まとめ（電話・ウォークイン・ネット予約・LINE・その他）／ それ以外：経路の名前ごと（トレタの表と同じ）
          const group = p.view === 'group', key = group ? (r) => r.source || 'その他' : chanOf;
          const lists = months.map((ym) => { const [a, b] = monthSpan(ym); return [ym, this._active(a, b)]; });
          // 列：トレタの表にある経路は、台帳のどこかにあれば0組の月でも出す（トレタと同じ列になるように）。ほかの経路は期間の中にある時だけ
          const known = new Set(this.db.reservations.map(chanOf).filter((k) => CHANNEL_ORDER.includes(k)));
          const names = group ? SOURCES : this._channels([...lists.flatMap(([, l]) => l), ...['ウォークイン', '電話', ...known].map((k) => ({ channel: k }))]);
          const rows = lists.map(([ym, list]) => { const by = {}; for (const s of names) by[s] = this._sum(list.filter((r) => key(r) === s)); return { ym, by, total: this._sum(list) }; });
          // 「その他」「未入力」の中身：どこから来た予約か（トレタから取り込み／この台帳で入力）を、月ごとの組数で（お客様の情報は出さない）
          const parts = [
            ['トレタのファイルで、経路が「その他」の予約', (r) => r.src === 'toreta' && r.source === 'その他' && !r.channel],
            ['この台帳で、予約経路に「その他」を選んだ予約', (r) => r.src !== 'toreta' && r.source === 'その他' && !r.channel],
            ['トレタのファイルで、経路が空の予約', (r) => r.src === 'toreta' && !r.source && !r.channel],
            ['この台帳で、予約経路を選ばずに入れた予約', (r) => r.src !== 'toreta' && !r.source && !r.channel],
          ];
          const other = parts.map(([label, f]) => ({ label, col: group || label.includes('「その他」') ? 'その他' : '未入力', months: lists.map(([ym, l]) => ({ ym, ...this._sum(l.filter(f)) })).filter((x) => x.groups) }))
            .filter((x) => x.months.length);
          return { sources: names, rows, view: group ? 'group' : 'channel', other };
        }
        const rows = months.map((ym) => {
          const [a, b] = monthSpan(ym), all = res.filter((r) => r.date >= a && r.date <= b);
          const c = this._sum(all.filter((r) => r.status === 'cancel')), n = this._sum(all.filter((r) => r.status === 'noshow')), t = this._sum(all);
          return { ym, cancel: c, noshow: n, web: { groups: 0, guests: 0 }, total: { groups: c.groups + n.groups, guests: c.guests + n.guests }, all: t };
        });
        return { rows };
      }
      if (kind === 'visits') {
        const n = +p.months === 13 ? 13 : 6;
        const order = this._visitOrder();
        const rows = [];
        for (let i = n - 1; i >= 0; i--) {
          const ym = ymAdd(ymNow, -i), [a, b] = monthSpan(ym), c = [0, 0, 0, 0];
          for (const r of res) if (VISITED.has(r.status) && r.date >= a && r.date <= b && r.customerId) c[Math.min(order.get(r.id) || 1, 4) - 1]++;
          rows.push({ ym, counts: c });
        }
        return { rows };
      }
      if (kind === 'staff' || kind === 'course' || kind === 'free' || kind === 'tags') {
        const ym = p.ym && /^\d{4}-\d{2}$/.test(p.ym) ? p.ym : ymNow, [a, b] = monthSpan(ym), list = this._active(a, b);
        const m = new Map();
        const add = (key, groups, guests, amount) => { const x = m.get(key) || { name: key, groups: 0, guests: 0, amount: 0 }; x.groups += groups; x.guests += guests; x.amount += amount || 0; m.set(key, x); };
        for (const r of list) {
          if (kind === 'staff') add(r.staff || (r.source === 'ネット予約' ? NO_STAFF.web : r.src === 'toreta' ? NO_STAFF.toreta : NO_STAFF.own), 1, r.guests);
          else if (kind === 'free') { if (r.free) add(r.free, 1, r.guests); }
          else if (kind === 'tags') for (const t of r.tags) add(t, 1, r.guests);
          else {
            for (const c of r.courses) { const k = this.db.courses.find((x) => x.id === c.courseId); if (k) add(k.name, 1, c.count, k.price * c.count); }
            for (const c of r.extCourses || []) add(c.name, 1, c.count, 0);
          }
        }
        const rows = [...m.values()].sort((x, y) => (kind === 'course' ? y.guests - x.guests : y.groups - x.groups));
        return { ym, rows };
      }
      throw bad('分析の種類が正しくありません');
    }

    stats(from, to) {
      if (!isDate(from) || !isDate(to)) throw bad('日付が正しくありません');
      const lunchEnd = toMin(this.db.settings.lunchEnd);
      const t = { all: 0, groups: 0, guests: 0, visitedGroups: 0, cancels: 0, noshows: 0, lunchGroups: 0, lunchGuests: 0, dinnerGroups: 0, dinnerGuests: 0, firstTime: 0, repeat: 0, noName: 0 };
      const bySource = {}, byWeekday = [0, 1, 2, 3, 4, 5, 6].map(() => ({ groups: 0, guests: 0 }));
      const order = this._visitOrder();
      for (const r of this.db.reservations) {
        if (r.date < from || r.date > to) continue;
        t.all++;
        const src = r.source || '（未入力）';
        const bs = bySource[src] || (bySource[src] = { all: 0, groups: 0, guests: 0, cancels: 0, noshows: 0 });
        bs.all++;
        if (r.status === 'cancel') { t.cancels++; bs.cancels++; continue; }
        if (r.status === 'noshow') { t.noshows++; bs.noshows++; continue; }
        t.groups++; t.guests += r.guests; bs.groups++; bs.guests += r.guests;
        if (VISITED.has(r.status)) {
          t.visitedGroups++;
          if (!r.customerId) t.noName++;
          else if (order.get(r.id) === 1) t.firstTime++;
          else t.repeat++;
        }
        if (toMin(r.time) < lunchEnd) { t.lunchGroups++; t.lunchGuests += r.guests; } else { t.dinnerGroups++; t.dinnerGuests += r.guests; }
        const wd = new Date(r.date + 'T00:00:00').getDay();
        byWeekday[wd].groups++; byWeekday[wd].guests += r.guests;
      }
      const rep = { customers: 0, once: 0, twoPlus: 0, fivePlus: 0 };
      for (const s of this._custStats().values()) {
        if (!s.visits) continue;
        rep.customers++;
        if (s.visits === 1) rep.once++; else rep.twoPlus++;
        if (s.visits >= 5) rep.fivePlus++;
      }
      return { from, to, totals: t, bySource, byWeekday, repeat: rep };
    }

    // 来店した予約が、そのお客様の何回目の来店か（トレタから取り込んだ回数のあとに数える）
    _visitOrder() {
      const per = new Map(), out = new Map();
      const impDays = this._impCover();
      // トレタから取り込んだ過去の来店（トレタの来店回数に入っている分）にも番号を付ける。
      // いちばん新しい来店が「トレタの来店回数」回目、その前が1つ少ない回、…と、新しいほうから数える
      const pastBy = new Map();
      for (const r of this.db.reservations) {
        if (!r.customerId || !VISITED.has(r.status) || !this._countedInImp(r, impDays)) continue;
        if (!pastBy.has(r.customerId)) pastBy.set(r.customerId, []);
        pastBy.get(r.customerId).push(r);
      }
      for (const c of this.db.customers) {
        const n = impsOf(c).reduce((k, im) => k + (im.visits || 0), 0);
        if (n) per.set(c.id, n);
        const past = pastBy.get(c.id);
        if (past) {
          past.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
          const top = Math.max(n, past.length);
          past.forEach((r, i) => out.set(r.id, Math.max(1, top - (past.length - 1 - i))));
        }
      }
      const list = this.db.reservations.filter((r) => r.customerId && VISITED.has(r.status) && !this._countedInImp(r, impDays))
        .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      for (const r of list) { const n = (per.get(r.customerId) || 0) + 1; per.set(r.customerId, n); out.set(r.id, n); }
      return out;
    }

    // ---------- CSV ----------
    _csv(rows) { const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; return '﻿' + rows.map((r) => r.map(q).join(',')).join('\r\n') + '\r\n'; }

    // 予約の一覧（お名前・電話番号が入る。この端末の中だけで使い、外へ送らない）
    reservationsCsv(from, to) {
      if (!isDate(from) || !isDate(to)) throw bad('日付が正しくありません');
      const d = this.db, label = { booked: '予約', seated: '来店', left: '退店', cancel: '予約取消', noshow: 'No Show' };
      const rows = [['予約番号', '来店日', '開始', '終了', '大人', 'お子様', '人数', 'テーブル', 'ご予約者', 'ふりがな', '携帯番号', '携帯番号2', '会社名', 'コース', '予約経路', '予約タグ', d.free.label, 'メモ', '状態', '担当者', '受付日時', '更新日時', '来店回数']];
      for (const r of d.reservations.filter((x) => x.date >= from && x.date <= to).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))) {
        const c = r.customerId && d.customers.find((x) => x.id === r.customerId), b = c ? this._brief(c) : null;
        rows.push(['#' + r.no, r.date, r.time, toTime(toMin(r.time) + r.stayMin), r.adultsMin === r.adults ? r.adults : r.adultsMin + '-' + r.adults, r.kidsMin === r.kids ? r.kids : r.kidsMin + '-' + r.kids, r.guests,
          r.tableIds.map((t) => (d.tables.find((x) => x.id === t) || {}).name).filter(Boolean).join('/'), c ? c.name : '', c ? c.kana : '', c ? c.phone : '', c ? c.phone2 : '', c ? c.company : '',
          r.courses.map((x) => { const k = d.courses.find((y) => y.id === x.courseId); return k ? k.name + '×' + x.count : ''; }).filter(Boolean).join('/'),
          r.channel || r.source, r.tags.join('/'), r.free, r.memo, label[r.status], r.staff, new Date(r.createdAt).toLocaleString('ja-JP'), new Date(r.updatedAt).toLocaleString('ja-JP'), b ? b.visits : '']);
      }
      this._log('予約のCSVを書き出し', from + '〜' + to);
      return this._csv(rows);
    }

    // レジ（POS）のデータと突き合わせるための一覧。お名前・電話番号・メモは入れない。
    posLinkCsv(from, to) {
      if (!isDate(from) || !isDate(to)) throw bad('日付が正しくありません');
      const d = this.db, order = this._visitOrder();
      const rows = [['日付', '時刻', '滞在分', '人数', '席', 'レジの席番号', '顧客番号', '何回目の来店', 'コース', '経路', '状態']];
      const label = { booked: '予約', seated: '来店', left: '退店', cancel: 'キャンセル', noshow: '無断キャンセル' };
      for (const r of d.reservations.filter((x) => x.date >= from && x.date <= to).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))) {
        const ts = r.tableIds.map((t) => d.tables.find((x) => x.id === t)).filter(Boolean);
        const c = r.customerId && d.customers.find((x) => x.id === r.customerId);
        const course = d.courses.find((x) => x.id === r.courseId);
        rows.push([r.date, r.time, r.stayMin, r.guests, ts.map((t) => t.name).join('/'), ts.map((t) => t.pos).filter(Boolean).join('/'),
          c ? c.no : '', order.get(r.id) || '', course ? course.name : '', r.channel || r.source, label[r.status]]);
      }
      this._log('レジ連携用の一覧を書き出し', from + '〜' + to);
      return this._csv(rows);
    }
  }

  const api = { Ledger, emptyDb, SOURCES, STATUSES, normPhone, normText, localDate, toMin, toTime, isDate, addDays, ymAdd, monday, WALKIN, parseCsv, readXlsx, fixPhone, guessImportMap, IMPORT_FIELDS, RES_IMPORT_FIELDS, guessResMap, dateTimeIn, datesIn, historyIn, defaultHours, hoursFor, slotAt, hoursText, weekday, holidayName, dayKind, tableSize, FLOOR_SHAPES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.YoyakuCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
