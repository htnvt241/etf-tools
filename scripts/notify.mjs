// 每日 Telegram 通知：市場儀表板「市場技術多空」
// 計算直接載入網站的 assets/core.js、signal-bt.js、strategies.js（ST.dash），保證和網頁算出的一樣。
// 參數用私人專案裡 strategy-params.json 的預設（也就是電腦上「我的參數」設的預設）。
//
// 用法（GitHub Actions 的 update-data.yml 會呼叫）：
//   node scripts/notify.mjs             判斷今天要不要送（台灣時間週一到週五 14:30 以後、今天還沒送過），要就送出並記錄
//   node scripts/notify.mjs --need-wait 結束碼 0＝該等台股當天資料（今天要送、但資料還沒到、時間還早）；1＝不用等
//   node scripts/notify.mjs --test      不管時間、不記錄，直接送一則（標「測試」）
//   node scripts/notify.mjs --dry       只印出訊息，不送
// 環境變數：TELEGRAM_BOT_TOKEN、TELEGRAM_CHAT_ID、PARAMS_TOKEN（讀私人專案的權杖）、PARAMS_REPO（預設 htnvt241/etf-tools-data）
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MARK = path.join(ROOT, "data", "notify.json");   // 記錄最後一次送出的日期，避免同一天重複送
const arg = process.argv[2] || "";
const START = "14:30";        // 台灣時間這個時刻以後才送（台股 13:30 收盤，證交所指數約 14:20 抓得到）
const WAIT_UNTIL = "16:30";   // 台股當天資料還沒到時，最多等到這個時刻，之後就照樣送（標明資料停在哪天）

// ---- 台灣時間 ----
function twNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short" })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour === "24" ? "00" : p.hour}:${p.minute}`, wd: p.weekday };
}
const WD = { Sun: "日", Mon: "一", Tue: "二", Wed: "三", Thu: "四", Fri: "五", Sat: "六" };
const md = d => d ? d.slice(5).replace("-", "/") : "—";

// ---- 載入網站的計算程式 ----
function loadSite() {
  const fetchLocal = async u => {
    const f = path.join(ROOT, String(u).split("?")[0]);
    try { const t = fs.readFileSync(f, "utf8"); return { ok: true, status: 200, text: async () => t, json: async () => JSON.parse(t) }; }
    catch { return { ok: false, status: 404, text: async () => "", json: async () => ({}) }; }
  };
  const ctx = vm.createContext({ console, fetch: fetchLocal });
  ctx.window = ctx; ctx.self = ctx;
  for (const f of ["core.js", "signal-bt.js", "strategies.js"]) vm.runInContext(fs.readFileSync(path.join(ROOT, "assets", f), "utf8"), ctx, { filename: f });
  return ctx;
}

function pick(db) {
  const out = {};
  Object.entries((db && db.defaults) || {}).forEach(([dk, id]) => { const page = dk.split(":")[0], m = ((db.pages || {})[page] || []).find(x => x.id === id); if (m) out[dk] = { name: m.name, ps: m.ps }; });
  return out;
}
// ---- 讀使用者的預設參數（和 assets/signal-page.js 的 loadDefaults 同一套規則） ----
async function loadDefaults() {
  const token = process.env.PARAMS_TOKEN, repo = process.env.PARAMS_REPO || "htnvt241/etf-tools-data";
  if (process.env.PARAMS_FILE) return { defs: pick(JSON.parse(fs.readFileSync(process.env.PARAMS_FILE, "utf8"))), warn: "" };   // 本機測試用
  if (!token) return { defs: {}, warn: "沒有設定讀參數的權杖，用原始預設" };
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/contents/strategy-params.json`, { headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" } });
    if (!r.ok) return { defs: {}, warn: `讀不到你的預設參數（HTTP ${r.status}），用原始預設` };
    return { defs: pick(JSON.parse(Buffer.from((await r.json()).content, "base64").toString("utf8"))), warn: "" };
  } catch (e) { return { defs: {}, warn: "讀不到你的預設參數（網路錯誤），用原始預設" }; }
}

// ---- 組訊息（手機一行最多約 30 個英文字寬，中文字和表情符號算 2） ----
const SHORT = { kalman: ps => `${ps.s}/${ps.l}`, envelope: ps => `${ps.n}/+${+ps.x}/−${+ps.y}`, kd: ps => `${ps.n}` };
const LABEL = { TWRI: "報酬", TWII: "加權", GSPC: "指數", SP500TR: "報酬", IXIC: "綜合", NDX: "N100" };
const GNAME = { kalman: "Kalman", envelope: "均線包絡", kd: "月KD" };
const ICON = act => act === "買進" ? "🔴" : "🟢";

function build(rows, info) {
  const { now, warn, check, test } = info;
  const twLast = rows.filter(r => r.mk === "tw").flatMap(r => r.out.map(o => o.last)).sort()[0];
  const usLast = rows.filter(r => r.mk === "us").flatMap(r => r.out.map(o => o.last)).sort()[0];
  const L = [];
  L.push(`📊 市場技術多空 ${md(now.date)}(${WD[now.wd]})${test ? " 測試" : ""}`);
  L.push(`台股到${md(twLast)}　美股到${md(usLast)}`);
  if (twLast !== now.date) L.push("⚠️ 台股今天沒有新資料");
  if (warn) L.push("⚠️ " + warn);
  // 新訊號：還沒成交（訊號日是指數最後一天，下個交易日成交）
  // 月KD 要等下個月第一天的資料出來才確定上個月已結束，所以「成交日＝最後一天」也算新訊號
  const fresh = [];
  rows.forEach(r => r.out.forEach(o => {
    if (o.r && (!o.r.trade || (r.rule === "kd" && o.r.trade === o.last))) fresh.push({ r, o });
  }));
  if (!fresh.length) L.push("⚡ 新訊號：無");
  else {
    L.push("⚡ 新訊號");
    fresh.forEach(({ r, o }) => {
      L.push(` ${r.mk === "tw" ? "台" : "美"} ${r.grp || GNAME[r.rule]} ${LABEL[o.k]} ${ICON(o.r.act)}${o.r.act}`);
      L.push(o.r.trade ? `   ${md(o.r.sig)}訊號→${md(o.r.trade)}成交` : `   ${md(o.r.sig)}訊號→下個交易日成交`);
    });
  }
  ["tw", "us"].forEach(mk => {
    L.push("");
    L.push(mk === "tw" ? "【台股】（訊號日→成交日）" : "【美股】");
    rows.filter(r => r.mk === mk).forEach(r => {
      L.push(`${r.grp || GNAME[r.rule]} ${SHORT[r.rule](r.ps)}${r.my ? "" : " 原始預設"}`);
      r.out.forEach(o => L.push(o.r ? ` ${LABEL[o.k]} ${ICON(o.r.act)}${o.r.act} ${md(o.r.sig)}→${o.r.trade ? md(o.r.trade) : "下一日"}` : ` ${LABEL[o.k]} —`));
    });
  });
  L.push("");
  L.push(check);
  return L.join("\n");
}

function checkLine() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "check.json"), "utf8"));
    if (c.status === "problem") return "資料檢查：⚠️有問題，看 Issue";
    if ((c.blocked || []).length) return `資料檢查：⚠️${c.blocked.length} 檔暫停更新`;
    return "資料檢查：正常";
  } catch { return "資料檢查：讀不到結果"; }
}

async function send(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) throw new Error("沒有設定 TELEGRAM_BOT_TOKEN 或 TELEGRAM_CHAT_ID");
  const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: `<pre>${esc(text)}</pre>`, parse_mode: "HTML", disable_web_page_preview: true }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(`Telegram 傳送失敗：HTTP ${r.status} ${j.description || ""}`);
}

const readMark = () => { try { return JSON.parse(fs.readFileSync(MARK, "utf8")).last || ""; } catch { return ""; } };
const isWeekday = now => !["Sat", "Sun"].includes(now.wd);

async function main() {
  const now = twNow();
  const due = isWeekday(now) && now.hm >= START && readMark() !== now.date;   // 今天該送、還沒送

  if (arg === "--need-wait") {
    if (!due || now.hm >= WAIT_UNTIL) process.exit(1);
    const ET = loadSite().ET, [a, b] = await Promise.all([ET.load("TWRI"), ET.load("TWII")]);
    const tw = [a.dates.at(-1), b.dates.at(-1)].sort()[0];
    console.log(`台股資料到 ${tw}，今天 ${now.date}`);
    process.exit(tw < now.date ? 0 : 1);
  }

  const test = arg === "--test", dry = arg === "--dry";
  if (!test && !dry && !due) { console.log(`不用送（台灣時間 ${now.date} ${now.hm}（${now.wd}），上次送出 ${readMark() || "無"}）`); return; }

  const ctx = loadSite();
  const D = {};
  await Promise.all([...ctx.ST.DASH_KEYS.map(k => ctx.ET.load(k).then(s => D[k] = s)), ctx.ST.kd.loadHL()]);
  const { defs, warn } = await loadDefaults();
  const text = build(ctx.ST.dash(D, defs), { now, warn, check: checkLine(), test });
  console.log(text);
  if (dry) return;
  await send(text);
  console.log("已送出");
  if (!test) fs.writeFileSync(MARK, JSON.stringify({ last: now.date, at: `${now.date} ${now.hm}` }, null, 1) + "\n");
}
export { build, loadSite, pick, checkLine };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e.message || e); process.exit(1); });
