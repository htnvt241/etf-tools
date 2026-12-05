/* 「看 A 做 B」訊號回測頁面共用的畫面與流程（Kalman 趨勢回測、均線包絡策略）
   每頁只要提供 cfg：預設參數、讀自訂參數、產生買賣訊號、訊號圖的線、最佳化的格子。 */
(function () {
  const VER = "1127a";
  function init(cfg) {
    const { fmt } = ET, info = ETUI.info, cls = ETUI.cls, $ = id => document.getElementById(id);
    const SIGS = cfg.sigs || [{ k: "TWRI", name: "報酬指數" }, { k: "TWII", name: "加權指數" }];
    // B：一檔，或多檔（例如「平常買 00631L、高檔改買 0050」），assets 的順序＝on 訊號代碼 1、2…
    const TGTS = cfg.targets || [{ k: "0050", name: "0050", assets: ["0050"] }, { k: "00631L", name: "00631L", assets: ["00631L"] }];
    const COMBOS = []; SIGS.forEach(a => TGTS.forEach(b => COMBOS.push({ a, b, id: a.k + ">" + b.k, label: `看${a.name}做 ${b.label || b.name}` })));
    const D = {}, A = {}, B = {}, JM = {};
    const st = { opt: null, view: COMBOS[0].id };

    Promise.all((cfg.loadKeys || ["TWRI", "TWII", "0050", "00631L"]).map(k => ET.load(k).then(s => D[k] = s))).then(start)
      .catch(e => { $("out").innerHTML = `<div class="card err">資料讀取失敗：${e.message}</div>`; });

    function start() {
      // 各檔 B 的價格（上市前的推估一起接好），est＝推估說明
      let S;
      if (cfg.buildSeries) S = cfg.buildSeries(D);
      else {
        S = {};
        S["0050"] = { dates: D["0050"].dates, adj: Float64Array.from(D["0050"].adj), estN: 0 };
        const c = ET.calibrate(D["00631L"], D["0050"], 2), ex = ET.extend(D["00631L"], D["0050"], 2, c.drag);
        S["00631L"] = { dates: ex.dates, adj: Float64Array.from(ex.adj), estN: ex.estN, est: `2×0050 減年成本 ${fmt.pct(c.drag, 2)}，準確度中等` };
      }
      st.S = S;
      TGTS.forEach(t => {
        if (t.assets.length === 1) { const x = S[t.assets[0]]; B[t.k] = { ...x, px: [x.adj] }; return; }
        // 多檔：用第一檔的日期，其他檔對齊（沒有價格的日子沿用前一天，例如分割暫停交易）
        const base = S[t.assets[0]], px = t.assets.map(k => { const y = S[k], o = new Float64Array(base.dates.length); let j = -1;
          for (let i = 0; i < base.dates.length; i++) { while (j + 1 < y.dates.length && y.dates[j + 1] <= base.dates[i]) j++; o[i] = j >= 0 ? y.adj[j] : NaN; } return o; });
        B[t.k] = { dates: base.dates, adj: px[0], px, estN: Math.max(...t.assets.map(k => S[k].estN)) };
      });
      // A 從同一天起算（台股 2003 年＝報酬指數的起點，兩種訊號公平比較；前一年留給指標暖機）
      SIGS.forEach(a => { const s = D[a.k], i0 = ET.lowerBound(s.dates, cfg.aFrom || "2003-01-02"); A[a.k] = { dates: s.dates.slice(i0), px: Float64Array.from(s.adj.slice(i0)) }; });
      COMBOS.forEach(cb => JM[cb.id] = SB.alignMap(A[cb.a.k].dates, B[cb.b.k].dates));
      const last = [...TGTS.map(t => B[t.k].dates.at(-1)), ...SIGS.map(a => A[a.k].dates.at(-1))].sort()[0];
      if (cfg.ready) cfg.ready(A, D);
      $("start").value = cfg.defStart || "2004-01-02"; $("end").value = last; $("start").min = cfg.minStart || "2003-07-01"; $("end").max = last;
      run();
    }

    // 台股：手續費 0.1425% × 折扣，賣出加證交稅；美股：直接輸入每次買賣的手續費 %（沒有證交稅）
    const cost = () => $("fee") ? { disc: Math.max(0, +$("fee").value || 0) / 0.1425, tax: 0 }
      : { disc: Math.max(0, +$("disc").value || 0), tax: Math.max(0, +$("tax").value || 0) / 100 };
    function range(bs) { return [Math.max(1, ET.lowerBound(bs.dates, $("start").value)), ET.floorIdx(bs.dates, $("end").value)]; }
    function paramSets(id) {
      const d = MY.def();
      const sets = [d ? { key: "def", name: `預設：${esc(d.name)}${d.name !== cfg.fmt(d.ps) ? " " + cfg.fmt(d.ps) : ""}`, ps: d.ps } : { key: "def", name: "預設 " + cfg.fmt(cfg.DEF), ps: cfg.DEF }];
      MY.list().filter(m => m.show && m !== d).forEach(m => sets.push({ key: "my:" + m.id, name: "我的：" + esc(m.name), ps: m.ps, my: m }));
      if ($("useCustom").checked) { const ps = cfg.readCustom(); if (ps) sets.push({ key: "cus", name: "自訂 " + cfg.fmt(ps), ps }); }
      if (st.opt && st.opt[id]) { const o = st.opt[id]; sets.push({ key: "opt", name: "最佳化 " + cfg.fmt(o.ps), ps: o.ps, o }); }
      return sets;
    }
    function evalCombo(cb, sets) {
      const bs = B[cb.b.k], [i0, i1] = range(bs), cst = cost(), wins = SB.windows(bs.dates, i0, i1);
      const bh = SB.buyHold(bs.dates, bs.adj, i0, i1, true);
      bh.worst10 = wins.length ? Math.min(...wins.map(([s, e]) => SB.buyHold(bs.dates, bs.adj, s, e, false).cagr)) : NaN;
      const rows = [{ key: "bh", name: `一直持有 ${cb.b.assets[0]}`, r: bh }];
      for (const s of sets) {
        const ev = cfg.events(A[cb.a.k], cb.a.k, s.ps, JM[cb.id], cb.b);
        const r = SB.backtest(bs.dates, bs.px, ev.on, ev.off, i0, i1, cst, true);
        r.worst10 = wins.length ? Math.min(...wins.map(([a, b]) => SB.backtest(bs.dates, bs.px, ev.on, ev.off, a, b, cst, false).cagr)) : NaN;
        rows.push({ ...s, r });
      }
      return { cb, bs, i0, i1, rows };
    }
    function run() { if (!st.S) return; render(COMBOS.map(cb => evalCombo(cb, paramSets(cb.id)))); }

    $("run").addEventListener("click", run);
    // ---------- 我的參數：存在這台電腦，有設定 GitHub 同步時一併存到你的私人專案 ----------
    const MY = myParams(cfg, run, $);
    $("out").addEventListener("click", e => { const b = e.target.closest("[data-saveopt]"); if (!b || !st.opt) return;
      const id = b.dataset.saveopt, o = st.opt[id], cb = COMBOS.find(c => c.id === id); MY.add(`${cb.label} 最佳化`, o.ps); });
    const clearOpt = () => { if (st.opt) { st.opt = null; $("optH").textContent = "期間或成本已改變，請重新跑最佳化。"; } };
    ["start", "end", "disc", "tax", "fee"].filter(id => $(id)).forEach(id => $(id).addEventListener("change", () => { clearOpt(); run(); }));
    document.querySelectorAll("#customBox input").forEach(x => x.addEventListener("change", run));
    $("useCustom").addEventListener("change", e => { $("customBox").hidden = !e.target.checked; run(); });
    document.querySelector(".quick").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return;
      // 快速期間按鈕：迄日一律回到最新一天（按鈕名稱「全期」「近 10 年」都是指到今天）
      $("end").value = $("end").max;
      $("start").value = b.dataset.q === "10y" ? ET.addYears($("end").value, -10) : b.dataset.q; clearOpt(); run(); });

    function render(res) {
      const yrs = res[0].rows[0].r.yrs;
      // 期間內用到推估價格的各檔 B，列出推估到哪一天、怎麼推估
      const estK = [...new Set(res.flatMap(x => x.cb.b.assets.filter(k => st.S[k].estN && ET.lowerBound(st.S[k].dates, x.bs.dates[x.i0]) < st.S[k].estN)))];
      const anyEst = estK.length > 0;
      let h = `<section class="card"><h3>績效比較<span class="sub">${$("start").value} ～ ${$("end").value}，約 ${yrs.toFixed(1)} 年｜隔天收盤成交，空頭持有現金</span></h3>
        ${anyEst ? `<p class="note" style="margin:0 0 8px">${estK.map(k => `${k} 在 ${st.S[k].dates[st.S[k].estN - 1]} 以前為推估價格（${st.S[k].est}）`).join("；")}<span class="esttag">含推估</span>。</p>` : ""}
        <div class="tw"><table><thead><tr><th class="l">看 A 做 B</th><th class="l">參數</th><th>總報酬率</th><th>年化報酬率</th><th>最大回撤</th><th>報酬÷回撤${info("年化報酬率 ÷ 最大回撤。每承受 1% 的回撤，換到多少年化報酬，越高越好。")}</th>
        <th>最差 10 年區間年化${info("期間內每年起算一個 10 年區間（再加上最近 10 年），這組參數在最倒楣的那個 10 年的年化報酬。期間不滿 10 年時不計算。")}</th>
        <th>交易次數${info("完整的一買一賣算一次。期末還持有的那一筆也算一次（以期末市值計勝負）。")}</th><th>勝率${info("賺錢的交易占全部交易的比例。")}</th><th>持有時間</th></tr></thead><tbody>`;
      res.forEach((x, ci) => x.rows.forEach((row, ri) => {
        const r = row.r, bh = row.key === "bh";
        const sep = ri === 0 && ci > 0 && res[ci - 1].cb.a.k !== x.cb.a.k;   // 報酬指數和加權指數兩群之間用橘線分隔
        h += `<tr class="${ri === 0 ? "grp" : ""}${sep ? " sigsep" : ""}${row.key === "opt" ? " hl" : ""}">${ri === 0 ? `<td rowspan="${x.rows.length}" class="l"><b>${x.cb.label}</b>${x.i0 < x.bs.estN ? '<span class="esttag">含推估</span>' : ""}</td>` : ""}
          <td class="l">${row.name}${row.key === "opt" ? `<br><span class="sub">高原型，周圍參數平均分數 ${fmt.pct(row.o.nbRatio, 0)}</span> <button type="button" class="minib" data-saveopt="${x.cb.id}">存成我的參數</button>` : ""}${row.my && row.my.name !== cfg.fmt(row.ps) ? `<br><span class="sub">${cfg.fmt(row.ps)}</span>` : ""}</td>
          <td class="${cls(r.tot)}">${fmt.spct(r.tot, 1)}</td><td class="${cls(r.cagr)}"><b>${fmt.spct(r.cagr, 2)}</b></td><td class="neg">${fmt.pct(r.mdd, 1)}</td>
          <td>${SB.calmar(r).toFixed(2)}</td><td class="${cls(r.worst10)}">${isFinite(r.worst10) ? fmt.spct(r.worst10, 1) : "—"}</td>
          <td>${bh ? "—" : r.trades}</td><td>${bh || !r.trades ? "—" : fmt.pct(r.wins / r.trades, 0)}</td><td>${fmt.pct(r.inPct, 0)}</td></tr>`;
      }));
      h += `</tbody></table></div><p class="note">「一直持有」是同一段期間買進後不動的對照組。${SIGS.map(a => a.name).join("和")}只是用來判斷多空的訊號，實際買賣的都是 ${[...new Set(TGTS.flatMap(t => t.assets))].join(" 或 ")}。</p></section>
        <section class="card"><h3>走勢與買賣點<span class="sub">選一個組合查看</span></h3>
        <div class="tools" style="margin-bottom:8px"><div class="seg" id="viewSeg">${COMBOS.map(cb => `<button type="button" data-v="${cb.id}" class="${cb.id === st.view ? "on" : ""}">${cb.label}</button>`).join("")}</div>
        <label>參數 <select id="viewPs" class="selS"></select></label></div>
        <div class="sub" style="margin:4px 0">資產變化（起始＝1，對數座標）</div><div id="ch-val"></div>
        <div class="sub" style="margin:12px 0 4px">訊號：${cfg.sigTitle}（對數座標；▲ 買進、▼ 賣出，標在實際成交日）</div><div id="ch-sig"></div>
        ${cfg.subChart ? `<div class="sub" style="margin:12px 0 4px" id="ch-subT"></div><div id="ch-sub"></div>` : ""}
        <details style="margin-top:10px"><summary>每一筆交易</summary><div class="tw" id="trades"></div></details></section>`;
      if (cfg.extraInfo) h = cfg.extraInfo() + h;
      $("out").innerHTML = h;
      const cur = () => res.find(r => r.cb.id === st.view);
      const fillPs = () => { const keep = $("viewPs").value; $("viewPs").innerHTML = cur().rows.filter(r => r.key !== "bh").map(r => `<option value="${r.key}">${r.name}</option>`).join(""); if ([...$("viewPs").options].some(o => o.value === keep)) $("viewPs").value = keep; };
      fillPs();
      $("viewSeg").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; st.view = b.dataset.v;
        $("viewSeg").querySelectorAll("button").forEach(z => z.classList.toggle("on", z === b)); fillPs(); drawView(cur()); });
      $("viewPs").addEventListener("change", () => drawView(cur()));
      drawView(cur());
    }

    function drawView(x) {
      const row = x.rows.find(r => r.key === $("viewPs").value) || x.rows[1], bh = x.rows[0], bs = x.bs;
      const dates = bs.dates.slice(x.i0, x.i1 + 1), estN = Math.max(0, bs.estN - x.i0);
      const series = [{ name: bh.name, color: 8, dates, values: Array.from(bh.r.val), estN }];
      x.rows.filter(r => r.key !== "bh").forEach((r, k) => series.push({ name: r.name, color: [1, 3, 2, 4, 5, 6, 7, 1][k], dates, values: Array.from(r.r.val), estN }));
      ETChart.line($("ch-val"), { series, log: true, height: 300, noLabels: true, yFmt: v => v.toFixed(v < 10 ? 1 : 0) + "x", tipFmt: v => v.toFixed(2) + " 倍" });
      const a = A[x.cb.a.k], j0 = ET.lowerBound(a.dates, dates[0]), j1 = ET.floorIdx(a.dates, dates[dates.length - 1]);
      const ad = a.dates.slice(j0, j1 + 1), cut = v => Array.from(v.slice(j0, j1 + 1));
      const sser = [{ name: x.cb.a.name, color: 8, dates: ad, values: cut(a.px) }]
        .concat(cfg.sigLines(a, x.cb.a.k, row.ps).map(l => ({ name: l.name, color: l.color, dates: ad, values: cut(l.values) })));
      const marks = row.r.log.map(e => { const j = ET.floorIdx(a.dates, bs.dates[e.i]); return { date: a.dates[j], value: a.px[j], type: e.act === "買進" ? "buy" : "sell" }; });
      ETChart.line($("ch-sig"), { height: 300, log: true, noLabels: true, marks, yFmt: v => fmt.num(v, 0), tipFmt: v => fmt.num(v, 0), series: sser });
      if (cfg.subChart) { $("ch-subT").textContent = cfg.subChart.title(row.ps); cfg.subChart.draw($("ch-sub"), a, x.cb.a.k, row.ps, dates[0], dates[dates.length - 1]); }
      const multi = x.cb.b.assets.length > 1, nm = e => multi ? " " + x.cb.b.assets[e.asset] : "";
      let t = `<table><thead><tr><th class="l">日期</th><th class="l">動作</th><th>價格（還原）</th><th>這筆交易報酬</th></tr></thead><tbody>`;
      row.r.log.forEach(e => { t += `<tr><td class="l">${bs.dates[e.i]}${e.i < bs.estN ? '<span class="esttag">推估</span>' : ""}</td><td class="l ${e.act === "買進" ? "pos" : "neg"}">${e.act}${nm(e)}</td><td>${fmt.num(e.px, 2)}</td><td class="${e.ret !== undefined ? cls(e.ret) : ""}">${e.ret !== undefined ? fmt.spct(e.ret, 1) : ""}</td></tr>`; });
      if (row.r.openAtEnd) t += `<tr><td class="l">${bs.dates[x.i1]}</td><td class="l">持有中${multi ? " " + x.cb.b.assets[row.r.heldAtEnd] : ""}</td><td>${fmt.num(bs.px[row.r.heldAtEnd][x.i1], 2)}</td><td></td></tr>`;
      if (!row.r.log.length) t += `<tr><td class="l" colspan="4">這段期間沒有交易</td></tr>`;
      $("trades").innerHTML = t + "</tbody></table>";
    }

    // ---------- 高原型最佳化：4 種組合各開一個 Worker 同時計算 ----------
    if (cfg.opt) $("opt").addEventListener("click", () => {
      if (!st.S) return;
      const t0 = performance.now(), cst = cost(), done = {}, prog = {};
      $("opt").disabled = true; $("optH").textContent = "計算中…";
      const jobs = COMBOS.map(cb => new Promise((ok, fail) => {
        const bs = B[cb.b.k], [i0, i1] = range(bs), a = A[cb.a.k];
        const w = new Worker(`assets/signal-worker.js?v=${VER}`);
        w.onmessage = ev => {
          const m = ev.data;
          if (m.type === "progress") { prog[cb.id] = m.done / m.total; const p = COMBOS.reduce((s, c) => s + (prog[c.id] || 0), 0) / COMBOS.length; $("optH").textContent = `計算中… ${(p * 100).toFixed(0)}%`; return; }
          w.terminate();
          if (m.best) done[cb.id] = { ps: cfg.opt.toPs(m.best.at), nbRatio: m.best.nbRatio, nWin: m.nWin };
          ok();
        };
        w.onerror = e => { w.terminate(); fail(e); };
        w.postMessage({ strategy: cfg.opt.strategy, grid: cfg.opt.grid, rad: cfg.opt.rad, aDates: a.dates, aPx: a.px, bDates: bs.dates, bAdj: bs.adj, i0, i1, cost: cst });
      }));
      Promise.all(jobs).then(() => {
        st.opt = done;
        const nWin = Object.values(done)[0]?.nWin || 0;
        $("optH").innerHTML = `完成（${((performance.now() - t0) / 1000).toFixed(1)} 秒）：每組參數在 ${nWin} 個 10 年區間各跑一次，分數＝70% 區間平均＋30% 最差區間（區間分數＝年化÷最大回撤），再取${cfg.opt.nbText}也好的高原。結果已加入比較表。`;
        run();
      }).catch(e => { $("optH").textContent = "最佳化失敗：" + (e.message || e); })
        .finally(() => { $("opt").disabled = false; });
    });
  }
  // ---------- 我的參數 ----------
  const LS = "et_strategy_params_v1", LS_GH = "p631_github_v1", GH_PATH = "strategy-params.json", MAXSHOW = 4;
  const lsGet = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 無痕模式等情況存不了 */ } };
  const b64e = t => btoa(unescape(encodeURIComponent(t))), b64d = t => decodeURIComponent(escape(atob(String(t).replace(/\s/g, ""))));
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function ghErr(e) { const c = e && e.code; return c === 401 ? "權杖無效或已過期" : c === 403 ? "權杖沒有這個專案的讀寫權限" : c === 404 ? "找不到專案" : "網路錯誤，請稍後再試"; }

  function myParams(cfg, rerun, $) {
    let DB = lsGet(LS) || { pages: {}, updated: 0, dirty: false };
    DB.pages = DB.pages || {}; DB.defaults = DB.defaults || {};
    const defKey = cfg.defKey || cfg.key;   // 美股頁兩組共用一份清單，但各有自己的預設
    const grp = cfg.grpName ? esc(cfg.grpName) : "";   // 美股頁：目前是哪一組（例如「S&P 500 組」），寫在標題和按鈕上避免設錯組
    const otherDefs = cfg.otherGroups || [];           // 其他組的 [預設鍵, 組名]，用來標示「這組是別組的預設」
    const defItem = () => list().find(m => m.id === DB.defaults[defKey]) || null;
    // 左側「預設參數」欄位和說明，跟著目前的預設更新
    const defInputs = [...document.querySelectorAll("#f input[disabled]")], defHint = [...document.querySelectorAll("#f p.hint")].find(p => /一定會列在結果裡/.test(p.textContent));
    function drawDefault() {
      const d = defItem(), ps = d ? d.ps : cfg.DEF;
      Object.keys(cfg.DEF).forEach((k, i) => { if (defInputs[i]) defInputs[i].value = ps[k]; });
      if (defHint) defHint.innerHTML = d ? `目前的預設是你指定的「<b>${esc(d.name)}</b>」（${cfg.fmt(ps)}），一定會列在結果裡，也是市場儀表板「市場技術多空」用的參數。原始預設是 ${cfg.fmt(cfg.DEF)}。`
        : `預設參數 ${cfg.fmt(cfg.DEF)}，一定會列在結果裡，也是市場儀表板「市場技術多空」用的參數。可以在「我的參數」裡把任何一組設為預設。`;
    }
    const GH = lsGet(LS_GH), cloud = { st: GH && GH.token ? "loading" : "none", msg: "", sha: null, tmr: null, at: null };
    const list = () => DB.pages[cfg.key] || (DB.pages[cfg.key] = []);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    // 介面：放在「另外測試自訂參數」上方；儲存欄位放進自訂參數區
    const chk = $("useCustom").closest("label");
    chk.insertAdjacentHTML("beforebegin", `<h4>我的參數${grp ? `（${grp}）` : ""}</h4><div id="myList" class="myl"></div><p class="hint" id="mySync" style="margin:0"></p>`);
    $("customBox").insertAdjacentHTML("beforeend", `<div class="mysave"><input id="myName" placeholder="幫這組參數取個名字（可空白）"><button type="button" id="mySave">儲存</button></div>`);

    function draw() {
      const L = list(), nShow = L.filter(m => m.show).length;
      drawDefault();
      const dId = DB.defaults[defKey];
      $("myList").innerHTML = L.length ? L.map(m => `<div class="myp${m.id === dId ? " isdef" : ""}"><label class="chk"><input type="checkbox" data-show="${m.id}" ${m.show ? "checked" : ""} ${!m.show && nShow >= MAXSHOW ? "disabled" : ""}><span>${m.id === dId ? '<span class="defstar" title="目前的預設">⭐ 預設</span> ' : ""}<b>${esc(m.name)}</b>${m.name !== cfg.fmt(m.ps) ? `<br><span class="sub">${cfg.fmt(m.ps)}</span>` : ""}${otherDefs.filter(([k]) => DB.defaults[k] === m.id).map(([, n]) => `<br><span class="sub">（目前是 ${esc(n)}的預設）</span>`).join("")}</span></label>
          <span class="myb">${m.id === dId ? `<button type="button" class="minib" data-undef="1" title="${grp}改回原始預設 ${cfg.fmt(cfg.DEF)}">取消${grp ? " " + grp : ""}預設</button>` : `<button type="button" class="minib" data-def="${m.id}" title="${grp}的比較表「預設」和市場儀表板都改用這組">設為${grp ? " " + grp : ""}預設</button>`}<button type="button" class="minib" data-fill="${m.id}" title="把這組參數填進自訂參數欄位">填入</button><button type="button" class="minib del" data-del="${m.id}">刪除</button></span></div>`).join("")
        + `<p class="hint" style="margin:2px 0 0">勾選的參數會加進比較表（最多 ${MAXSHOW} 組）。${grp ? `兩組共用這份清單，但預設各自設定。按「設為 ${grp}預設」後，${grp}的比較表「預設」和市場儀表板都會改用那一組，另一組不受影響${dId ? `；按「取消 ${grp}預設」改回原始預設 ${cfg.fmt(cfg.DEF)}` : ""}。` : `按「設為預設」後，比較表的「預設」和市場儀表板都會改用那一組${dId ? `；按「取消預設」改回原始預設 ${cfg.fmt(cfg.DEF)}` : ""}。`}</p>`
        : `<p class="hint" style="margin:0">還沒有存任何參數。勾選下方「另外測試自訂參數」輸入後按「儲存」，或在最佳化結果旁按「存成我的參數」。</p>`;
      const t = cloud.at ? cloud.at.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" }) : "";
      $("mySync").innerHTML = cloud.st === "none" ? "只存在這台電腦的瀏覽器。在「正二再平衡回測 → 我的部位」設定 GitHub 同步後，這裡會自動用同一組設定同步。"
        : cloud.st === "loading" ? "正在從 GitHub 讀取…" : cloud.st === "saving" ? "正在同步到 GitHub…"
        : cloud.st === "ok" ? `✓ 已和 GitHub 同步${t ? "（" + t + "）" : ""}，換電腦或手機也看得到。`
        : `<span class="neg">GitHub 同步失敗：${cloud.msg}。</span>已先存在這台電腦，下次打開這頁會再試一次。`;
    }
    function changed() { DB.updated = Date.now(); DB.dirty = true; lsSet(LS, DB); draw(); push(); rerun(); }
    function add(name, ps) {
      const dup = list().find(m => same(m.ps, ps));
      if (dup) { alert(`這組參數已經存過了：「${dup.name}」`); return; }
      list().push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: (name || "").trim() || cfg.fmt(ps), ps, show: list().filter(m => m.show).length < MAXSHOW });
      changed();
    }
    $("mySave").addEventListener("click", () => { const ps = cfg.readCustom(); if (!ps) { alert("自訂參數不正確，請檢查後再儲存。"); return; } add($("myName").value, ps); $("myName").value = ""; });
    $("myList").addEventListener("change", e => { const id = e.target.dataset.show; if (!id) return; const m = list().find(x => x.id === id); if (m) { m.show = e.target.checked; changed(); } });
    $("myList").addEventListener("click", e => {
      const f = e.target.closest("[data-fill]"), d = e.target.closest("[data-del]"), sd = e.target.closest("[data-def]"), ud = e.target.closest("[data-undef]");
      if (sd) { DB.defaults[defKey] = sd.dataset.def; changed(); return; }
      if (ud) { delete DB.defaults[defKey]; changed(); return; }
      if (f) { const m = list().find(x => x.id === f.dataset.fill); if (!m) return; cfg.fillCustom(m.ps); $("myName").value = m.name;
        if (!$("useCustom").checked) { $("useCustom").checked = true; $("customBox").hidden = false; } rerun(); }
      if (d) { const m = list().find(x => x.id === d.dataset.del); if (!m || !confirm(`確定要刪除「${m.name}」${m.name !== cfg.fmt(m.ps) ? "（" + cfg.fmt(m.ps) + "）" : ""}嗎？`)) return;
        DB.pages[cfg.key] = list().filter(x => x !== m);
        Object.keys(DB.defaults).forEach(k => { if (DB.defaults[k] === m.id) delete DB.defaults[k]; });   // 刪掉的是預設 → 改回原始預設
        changed(); }
    });

    // GitHub：GitHub contents API 讀寫私人專案裡的 strategy-params.json
    const ghReq = (method, body) => fetch(`https://api.github.com/repos/${encodeURIComponent(GH.owner)}/${encodeURIComponent(GH.repo)}/contents/${GH_PATH}`,
      { method, cache: "no-store", headers: { Authorization: "Bearer " + GH.token, Accept: "application/vnd.github+json" }, body: body ? JSON.stringify(body) : undefined });
    async function pull() { const r = await ghReq("GET"); if (r.status === 404) return { data: null, sha: null }; if (!r.ok) throw { code: r.status }; const j = await r.json(); return { data: JSON.parse(b64d(j.content)), sha: j.sha }; }
    async function write() {
      const out = { pages: DB.pages, defaults: DB.defaults, updated: DB.updated }, body = { message: "更新策略參數 " + new Date().toLocaleString("zh-TW"), content: b64e(JSON.stringify(out, null, 1)) };
      if (cloud.sha) body.sha = cloud.sha;
      let r = await ghReq("PUT", body);
      if (r.status === 409 || r.status === 422) { const p = await pull(); cloud.sha = p.sha; if (p.sha) body.sha = p.sha; else delete body.sha; r = await ghReq("PUT", body); }
      if (!r.ok) throw { code: r.status }; cloud.sha = (await r.json()).content.sha;
    }
    function push() {
      if (cloud.st === "none") return; clearTimeout(cloud.tmr); cloud.st = "saving"; draw();
      cloud.tmr = setTimeout(async () => { try { await write(); DB.dirty = false; lsSet(LS, DB); cloud.st = "ok"; cloud.at = new Date(); } catch (e) { cloud.st = "err"; cloud.msg = ghErr(e); } draw(); }, 800);
    }
    (async () => {
      draw(); if (cloud.st === "none") return;
      try {
        const p = await pull(); cloud.sha = p.sha;
        const remote = p.data && p.data.pages ? p.data : null;
        // 這台電腦有還沒同步上去、而且比較新的修改 → 以這台為準上傳；否則以 GitHub 上的為準
        if (!remote || (DB.dirty && DB.updated > (remote.updated || 0))) { cloud.st = "ok"; push(); return; }
        DB = { pages: remote.pages, defaults: remote.defaults || {}, updated: remote.updated || 0, dirty: false }; lsSet(LS, DB);
        cloud.st = "ok"; cloud.at = new Date(); draw(); rerun();
      } catch (e) { cloud.st = "err"; cloud.msg = ghErr(e); draw(); }
    })();
    return { list, add, def: defItem };
  }
  // 市場儀表板用：讀出各策略目前的預設參數。先回傳這台電腦存的，有設定 GitHub 同步時再讀 GitHub 上的版本（onRemote）
  // onStatus(st)：告訴儀表板參數從哪裡來。st.src = local（這台裝置，沒設同步）／loading／github／newer（這台有較新、未同步的修改）／err
  function loadDefaults(onRemote, onStatus) {
    const pick = db => { const out = {}; if (!db || !db.pages) return out;
      Object.entries(db.defaults || {}).forEach(([dk, id]) => { const page = dk.split(":")[0], m = (db.pages[page] || []).find(x => x.id === id); if (m) out[dk] = { name: m.name, ps: m.ps }; });
      return out; };
    const local = lsGet(LS), GH = lsGet(LS_GH), st = s => { if (onStatus) onStatus(s); };
    if (GH && GH.token && onRemote) {
      st({ src: "loading" });
      fetch(`https://api.github.com/repos/${encodeURIComponent(GH.owner)}/${encodeURIComponent(GH.repo)}/contents/${GH_PATH}`, { cache: "no-store", headers: { Authorization: "Bearer " + GH.token, Accept: "application/vnd.github+json" } })
        .then(r => { if (r.status === 404) return { missing: true }; if (!r.ok) throw { code: r.status }; return r.json(); }).then(j => {
          if (j.missing) { st({ src: "github", updated: 0, n: 0 }); onRemote({}); return; }
          const remote = JSON.parse(b64d(j.content));
          if (local && local.dirty && local.updated > (remote.updated || 0)) { st({ src: "newer" }); return; }   // 這台電腦有較新的、還沒同步的修改
          const d = pick(remote); st({ src: "github", updated: remote.updated || 0, n: Object.keys(d).length }); onRemote(d);
        }).catch(e => st({ src: "err", msg: ghErr(e) }));
    } else st({ src: "local", n: Object.keys(pick(local)).length });
    return pick(local);
  }
  window.SPage = { init, loadDefaults };
})();
