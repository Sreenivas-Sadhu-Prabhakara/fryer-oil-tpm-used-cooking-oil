/* fryer-oil-tpm-used-cooking-oil — the page. DOM wiring and local storage only; all judgement
 * lives in oil.js and every figure lives in rules.js. No network calls: the log never leaves this
 * browser. A save that fails is reported loudly and the entry is NOT kept in memory — the screen
 * must never show an entry that was not stored. */
(function () {
  "use strict";

  var R = window.Rules, O = window.Oil;
  var KEY = "omsme-fryer-oil-uco/v1";
  var log = [];
  var state = null;

  /* ---- small DOM helpers ------------------------------------------------------------------ */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function $(id) { return document.getElementById(id); }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function nowStr() {
    var d = new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" +
      pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
  }
  function today() { return nowStr().slice(0, 10); }
  function opt(sel, value, label) {
    var o = document.createElement("option");
    o.value = value;           /* always explicit: an <option> with no value submits its label */
    o.textContent = label;
    sel.appendChild(o);
    return o;
  }
  function fill(sel, items, placeholder) {
    clear(sel);
    if (placeholder) opt(sel, "", placeholder);
    for (var i = 0; i < items.length; i++) opt(sel, items[i].id, items[i].label);
  }

  /* ---- storage ---------------------------------------------------------------------------- */
  function loadLog() {
    var raw;
    try {
      raw = localStorage.getItem(KEY);
    } catch (e) {
      return { log: [], error: "This browser blocked local storage, so nothing can be saved here: " + e };
    }
    if (!raw) return { log: [], error: null };
    try {
      var v = JSON.parse(raw);
      if (!v || !Array.isArray(v.log)) return { log: [], error: "The saved log could not be read (unexpected shape). Nothing has been deleted — export it with developer tools before recording anything new." };
      return { log: v.log, error: null };
    } catch (e2) {
      return { log: [], error: "The saved log could not be parsed: " + e2 + ". Nothing has been deleted; do not record new entries until it is recovered." };
    }
  }
  function saveLog(next) {
    try {
      localStorage.setItem(KEY, JSON.stringify({ version: R.DATA_VERSION, savedAt: nowStr(), log: next }));
      return null;
    } catch (e) { return String(e); }
  }

  /* ---- error / notice blocks ---------------------------------------------------------------- */
  function notice(target, cls, title, lines) {
    var box = el("div", cls);
    if (title) box.appendChild(el("strong", null, title));
    if (lines && lines.length) {
      var ul = el("ul");
      for (var i = 0; i < lines.length; i++) ul.appendChild(el("li", null, lines[i]));
      box.appendChild(ul);
    }
    target.appendChild(box);
    return box;
  }

  /* ---- the standing block on verdicts -------------------------------------------------------- */
  function renderBlocker() {
    var host = $("blocker");
    clear(host);
    var ready = O.paramsReady(state);
    if (ready.ready) {
      var ok = el("div", "note");
      ok.appendChild(el("strong", null, "Parameters confirmed by you, not by this tool. "));
      ok.appendChild(document.createTextNode(
        "Verdicts below compare readings against the limit you entered and confirmed. If the instrument has changed, record the new figure."));
      host.appendChild(ok);
      return;
    }
    var names = [];
    for (var i = 0; i < R.PARAMS.length; i++) {
      if (ready.missing.indexOf(R.PARAMS[i].id) >= 0) names.push(R.PARAMS[i].label);
    }
    notice(host, "note bad loud", "No verdict yet — " + ready.missing.length + " required parameter(s) are not confirmed.", names)
      .appendChild(el("p", "fine", "This tool ships no figure for the FSSAI frying-oil limit and will not guess one. Open Parameters, enter each figure from the instrument in force, record where you read it and confirm it. Until then no fryer gets a verdict and every export is stamped DRAFT."));
  }

  /* ---- fryer board --------------------------------------------------------------------------- */
  var COUNT_CARDS = [
    { kind: "change-now", label: "Change now", sev: 3 },
    { kind: "never-tested", label: "Never tested", sev: 3 },
    { kind: "overdue", label: "Test overdue", sev: 3 },
    { kind: "no-params", label: "Verdict blocked", sev: 3 },
    { kind: "within-limit", label: "Within limit", sev: 1 },
    { kind: "empty", label: "No oil batch", sev: 0 }
  ];

  function renderBoard() {
    var b = O.board(state, nowStr());
    var host = $("board-counts");
    clear(host);
    for (var i = 0; i < COUNT_CARDS.length; i++) {
      var c = COUNT_CARDS[i];
      var n = b.counts[c.kind] || 0;
      if (n === 0 && (c.kind === "no-params" || c.kind === "empty")) continue;
      var card = el("div", "cnt");
      card.setAttribute("data-sev", n === 0 ? "1" : String(c.sev));
      card.appendChild(el("div", "n", String(n)));
      card.appendChild(el("div", "k", c.label));
      host.appendChild(card);
    }

    var rows = $("board-rows");
    clear(rows);
    if (!b.rows.length) {
      notice(rows, "note bad", "No fryer has been added yet.", [
        "An empty board is not a clean board: nothing is being monitored. Add each fryer under “Record an event”."
      ]);
      return;
    }
    for (var j = 0; j < b.rows.length; j++) {
      var row = b.rows[j], s = row.status;
      var div = el("div", "statrow");
      div.setAttribute("data-sev", String(s.severity));
      var top = el("div", "top");
      top.appendChild(el("span", "name", row.fryer.label));
      top.appendChild(el("span", "verdict", s.label));
      if (row.fryer.location) top.appendChild(el("span", "chip", row.fryer.location));
      if (s.kind === "never-tested" && s.everTested) top.appendChild(el("span", "chip bad", "earlier batches tested"));
      div.appendChild(top);
      div.appendChild(el("p", "why", s.reason));
      var meta = [];
      if (s.tpmText) meta.push("reading " + s.tpmText + " at " + s.readAt);
      if (s.basis.limitMinor != null) {
        meta.push("limit " + s.basis.limitText + (s.basis.limitConfirmed ? " (confirmed " + (s.basis.limitEffective || "—") + ")" : " — UNCONFIRMED"));
      } else {
        meta.push("limit not entered");
      }
      if (row.fryer.capacityMinor != null) meta.push("capacity " + O.qty(row.fryer.capacityMinor, row.fryer.capacityUnit));
      div.appendChild(el("p", "meta", meta.join(" · ")));
      rows.appendChild(div);
    }
  }

  /* ---- disposal trail -------------------------------------------------------------------------- */
  function unitSums(map) {
    var out = [];
    for (var u in map) if (Object.prototype.hasOwnProperty.call(map, u)) out.push(O.qty(map[u], u));
    return out.length ? out.join(" + ") : "0";
  }

  function renderTrail() {
    var t = O.trail(state, nowStr());
    var host = $("trail-gaps");
    clear(host);

    if (t.counts.gaps > 0) {
      var texts = [];
      for (var i = 0; i < t.gaps.length; i++) texts.push(t.gaps[i].text);
      var box = notice(host, "note bad loud",
        "Gaps in the disposal trail: " + t.counts.gaps +
        (t.counts.missingPickup ? " — including " + t.counts.missingPickup + " lot(s) with no pickup record at all." : ""), texts);
      box.appendChild(el("p", "fine", "A missing pickup record is the finding. The trail exists to show that spent oil went to a registered aggregator rather than back into the food chain, so an unrecorded lot is what an inspection will ask about." +
        (t.dutyApplies === "no" ? " You have recorded that the handover duty does not apply to you; these are still gaps in your own trail." : "")));
    } else if (t.counts.lots === 0) {
      notice(host, "note", "No drained oil has been recorded yet.", [
        "This is an empty trail, not a clean one: it is not evidence that no used oil left the kitchen. Record every drain and every pickup."
      ]);
    } else {
      notice(host, "note", "No gaps found in the " + t.counts.lots + " lot(s) recorded here.", [
        "This covers only what has been recorded in this tool. Oil drained but never entered here cannot be checked."
      ]);
    }

    var counts = $("trail-counts");
    clear(counts);
    var cards = [
      { label: "Lots drained", n: String(t.counts.lots), sev: 0 },
      { label: "Gaps", n: String(t.counts.gaps), sev: t.counts.gaps ? 3 : 1 },
      { label: "No pickup record", n: String(t.counts.missingPickup), sev: t.counts.missingPickup ? 3 : 1 },
      { label: "Unaccounted oil", n: unitSums(t.counts.unaccountedMinor), sev: Object.keys(t.counts.unaccountedMinor).length ? 3 : 1 },
      { label: "Pickups recorded", n: String(t.counts.pickups), sev: 0 }
    ];
    for (var c = 0; c < cards.length; c++) {
      var card = el("div", "cnt");
      card.setAttribute("data-sev", String(cards[c].sev));
      card.appendChild(el("div", "n", cards[c].n));
      card.appendChild(el("div", "k", cards[c].label));
      counts.appendChild(card);
    }

    var tbl = $("trail-table");
    clear(tbl);
    var head = ["Lot", "Fryer", "Drained (stated)", "Quantity", "Status", "Collector (as stated)", "Reg. no. (unverified)", "Receipt", "Findings"];
    var tr = el("tr");
    for (var h = 0; h < head.length; h++) tr.appendChild(el("th", null, head[h]));
    tbl.appendChild(el("thead")).appendChild(tr);
    var body = el("tbody");
    for (var k = 0; k < t.lots.length; k++) {
      var lot = t.lots[k];
      var r = el("tr");
      if (lot.findings.length) r.setAttribute("data-gap", "1");
      r.appendChild(el("td", "mono", "#" + lot.seq));
      r.appendChild(el("td", null, lot.fryerLabel));
      var d = el("td", null, lot.drainedOn);
      if (lot.recordedLateDays) d.appendChild(el("div", "muted", "recorded " + lot.recordedLateDays + " day(s) later"));
      r.appendChild(d);
      r.appendChild(el("td", "num", O.qty(lot.qtyMinor, lot.unit)));
      r.appendChild(el("td", null, lot.status + (lot.daysWaiting != null ? " · " + lot.daysWaiting + " day(s)" : "")));
      r.appendChild(el("td", null, lot.aggregatorName || "—"));
      r.appendChild(el("td", "mono", lot.aggregatorReg ? lot.aggregatorReg + " (unverified)" : "—"));
      r.appendChild(el("td", "mono", lot.receiptNo || "—"));
      var f = el("td");
      for (var g = 0; g < lot.findings.length; g++) f.appendChild(el("div", "bad-text", lot.findings[g].text));
      if (!lot.findings.length) f.textContent = "—";
      r.appendChild(f);
      body.appendChild(r);
    }
    if (!t.lots.length) {
      var empty = el("tr");
      var td = el("td", "muted", "No drained oil recorded. An empty table is not a clean trail.");
      td.setAttribute("colspan", String(head.length));
      empty.appendChild(td);
      body.appendChild(empty);
    }
    tbl.appendChild(body);

    $("trail-layout-note").textContent = (t.draft ? "DRAFT — required parameters are unconfirmed. " : "") + R.DISPOSAL_REPORT.disclosure;
    $("trail-aggregator-note").textContent = R.AGGREGATOR_DISCLAIMER +
      (t.thresholdNote ? " Threshold you recorded: " + t.thresholdNote : " No handover threshold has been recorded.") +
      (t.rebateNote ? " Rebate note: " + t.rebateNote : " No rebate rate or condition is recorded, and none is computed.");
  }

  /* ---- oil life ------------------------------------------------------------------------------- */
  function renderLife() {
    var r = O.oilLife(state, nowStr());
    var host = $("life-body");
    clear(host);
    if (!r.fryers.length) {
      notice(host, "note", "No fryer has been added yet.", ["Add a fryer and record its fresh fills, readings and drains to build an oil-life history."]);
      return;
    }
    for (var i = 0; i < r.fryers.length; i++) {
      var f = r.fryers[i];
      var card = el("section", "card");
      var h = el("h2", null, f.fryer.label);
      if (r.draft) h.appendChild(el("span", "chip bad", " DRAFT"));
      card.appendChild(h);
      if (!f.batches.length) {
        card.appendChild(el("p", "fine", "No fresh fill has been recorded for this fryer, so there is no oil batch to report on."));
        host.appendChild(card);
        continue;
      }
      var tbl = el("table", "tbl");
      var tr = el("tr");
      var head = ["Batch", "Filled", "Fresh + top-ups", "Days", "Readings", "Peak TPM", "Drained", "Verdict"];
      for (var j = 0; j < head.length; j++) tr.appendChild(el("th", null, head[j]));
      tbl.appendChild(el("thead")).appendChild(tr);
      var body = el("tbody");
      for (var k = f.batches.length - 1; k >= 0; k--) {
        var b = f.batches[k];
        var row = el("tr");
        if (b.verdictKind === "over" || b.verdictKind === "untested") row.setAttribute("data-gap", "1");
        row.appendChild(el("td", "mono", "#" + b.no));
        row.appendChild(el("td", null, b.openedOn));
        row.appendChild(el("td", "num", O.qty(b.freshMinor, b.unit) + (b.topUps ? " + " + O.qty(b.topUpMinor, b.unit) : "")));
        row.appendChild(el("td", "num", b.days == null ? "—" : String(b.days)));
        row.appendChild(el("td", "num", String(b.readings.length)));
        row.appendChild(el("td", "num", b.peakMinor == null ? "—" : O.formatMinor(b.peakMinor, R.TPM_DP) + "%"));
        row.appendChild(el("td", null, b.closedOn ? b.closedOn + " · " + O.qty(b.drainedMinor, b.drainUnit) + (b.pickedUp ? "" : " · NO PICKUP") : "still in use"));
        row.appendChild(el("td", null, b.verdict));
        body.appendChild(row);
      }
      tbl.appendChild(body);
      var sc = el("div", "scroll");
      sc.appendChild(tbl);
      card.appendChild(sc);
      host.appendChild(card);
    }
  }

  /* ---- parameters -------------------------------------------------------------------------- */
  function renderParams() {
    var host = $("params-body");
    clear(host);
    for (var i = 0; i < R.PARAMS.length; i++) {
      (function (p) {
        var cur = state.params[p.id];
        var box = el("div", "par");
        var head = el("div", "par-head");
        head.appendChild(el("h3", null, p.label + (p.required ? " *" : "")));
        var chip = el("span", "chip " + (cur.confirmed ? "ok" : "bad"),
          cur.confirmed ? "confirmed by operator" : (cur.value == null ? "not entered" : "UNCONFIRMED"));
        head.appendChild(chip);
        box.appendChild(head);
        box.appendChild(el("p", "fine", p.instrument));
        box.appendChild(el("p", "fine warn", p.lookFor));

        var rowCls = (p.type === "text" || p.type === "enum") ? "row2" : "row3";
        var row = el("div", rowCls);

        var vWrap = el("div", "field");
        var vLab = el("label", null, "Value" + (p.unitText ? " (" + p.unitText + ")" : ""));
        vLab.setAttribute("for", "p-" + p.id);
        vWrap.appendChild(vLab);
        var input;
        if (p.type === "enum") {
          input = el("select");
          fill(input, p.options, null);
          input.value = cur.value || p.options[0].id;
        } else {
          input = el("input");
          input.type = "text";
          input.value = cur.value == null ? "" :
            (p.type === "percent" ? O.formatMinor(cur.value, p.dp) :
              p.type === "quantity" ? O.formatMinor(cur.value, p.dp) :
                String(cur.value));
        }
        input.id = "p-" + p.id;
        vWrap.appendChild(input);
        row.appendChild(vWrap);

        var sWrap = el("div", "field");
        var sLab = el("label", null, "Where you read it");
        sLab.setAttribute("for", "p-src-" + p.id);
        sWrap.appendChild(sLab);
        var src = el("input");
        src.type = "text";
        src.id = "p-src-" + p.id;
        src.value = cur.source || "";
        src.placeholder = "instrument / circular / page";
        sWrap.appendChild(src);
        row.appendChild(sWrap);

        var eff = null;
        if (p.type !== "text" && p.type !== "enum") {
          var eWrap = el("div", "field");
          var eLab = el("label", null, "Effective date");
          eLab.setAttribute("for", "p-eff-" + p.id);
          eWrap.appendChild(eLab);
          eff = el("input");
          eff.type = "date";
          eff.id = "p-eff-" + p.id;
          eff.value = cur.effectiveDate || "";
          eWrap.appendChild(eff);
          row.appendChild(eWrap);
        }
        box.appendChild(row);

        var tick = el("label", "tick");
        var cb = el("input");
        cb.type = "checkbox";
        cb.checked = !!cur.confirmed;
        tick.appendChild(cb);
        tick.appendChild(el("span", null, "I have read this figure in the instrument named above and confirm it. This tool cannot check that."));
        box.appendChild(tick);

        var err = el("div");
        box.appendChild(err);

        var btnrow = el("div", "btnrow");
        var btn = el("button", "btn small primary", "Record this parameter");
        btn.type = "button";
        btn.addEventListener("click", function () {
          clear(err);
          var value = null;
          var raw = String(input.value || "").trim();
          if (raw !== "") {
            if (p.type === "percent" || p.type === "quantity") {
              var pr = O.parseDecimal(raw, p.dp);
              if (pr.error) { notice(err, "note bad", pr.error, []); return; }
              value = pr.minor;
            } else if (p.type === "integer") {
              if (!/^\d+$/.test(raw)) { notice(err, "note bad", "Enter a whole number of hours.", []); return; }
              value = Number(raw);
            } else {
              value = raw;
            }
          }
          record({
            kind: "param",
            body: {
              id: p.id, value: value, source: String(src.value || "").trim(),
              effectiveDate: eff ? eff.value : "", confirmed: cb.checked
            }
          }, err);
        });
        btnrow.appendChild(btn);
        box.appendChild(btnrow);
        host.appendChild(box);
      })(R.PARAMS[i]);
    }
  }

  /* ---- the log ------------------------------------------------------------------------------- */
  function summarise(e) {
    var b = e.body || {};
    if (e.kind === "param") {
      var p = null;
      for (var i = 0; i < R.PARAMS.length; i++) if (R.PARAMS[i].id === b.id) p = R.PARAMS[i];
      var shown = b.value == null || b.value === "" ? "(cleared)" :
        (p && (p.type === "percent" || p.type === "quantity") ? O.formatMinor(b.value, p.dp) : String(b.value));
      return "Parameter · " + (p ? p.label : b.id) + " = " + shown + (b.confirmed ? " · confirmed" : " · unconfirmed") +
        (b.source ? " · source: " + b.source : "");
    }
    if (e.kind === "fryer") return "Fryer · " + b.id + " “" + b.label + "”" + (b.location ? " · " + b.location : "") +
      (b.capacityMinor != null ? " · capacity " + O.qty(b.capacityMinor, b.capacityUnit) : "");
    if (e.kind === "fill") return (b.fresh ? "Fresh fill · " : "Top-up · ") + fryerName(b.fryerId) + " · " +
      O.qty(b.qtyMinor, b.unit) + " · stated " + O.dayOf(b.assertedOn);
    if (e.kind === "reading") return "TPM reading · " + fryerName(b.fryerId) + " · " + O.formatMinor(b.tpmMinor, R.TPM_DP) +
      "% · " + O.methodLabel(b.method) + " · stated " + b.assertedAt + (b.by ? " · by " + b.by : "");
    if (e.kind === "discard") return "Drained · " + fryerName(b.fryerId) + " · " + O.qty(b.qtyMinor, b.unit) +
      " · " + O.reasonLabel(b.reason) + " · stated " + O.dayOf(b.assertedOn);
    if (e.kind === "pickup") return "Pickup · lots " + (b.discardSeqs || []).map(function (s) { return "#" + s; }).join(", ") +
      " · " + O.qty(b.qtyMinor, b.unit) + " · " + b.aggregatorName +
      (b.aggregatorRegNo ? " (reg. " + b.aggregatorRegNo + ", unverified)" : " (no registration number recorded)") +
      " · receipt " + (b.receiptNo || "none") + " · stated " + O.dayOf(b.assertedOn);
    return e.kind;
  }
  function fryerName(id) { return state.fryers[id] ? state.fryers[id].label : id; }

  function renderLog() {
    var host = $("log-body");
    clear(host);
    if (!log.length) {
      host.appendChild(el("p", "fine", "Nothing has been recorded yet."));
      return;
    }
    for (var i = log.length - 1; i >= 0; i--) {
      var e = log[i];
      var line = el("div", "logline" + (state.superseded[e.seq] ? " gone" : ""));
      line.appendChild(el("div", "seq", "#" + e.seq));
      var what = el("div", "what");
      what.appendChild(el("div", null, summarise(e)));
      var bits = ["recorded " + e.recordedAt];
      if (e.supersedes != null) bits.push("corrects #" + e.supersedes);
      if (state.superseded[e.seq]) bits.push("superseded by #" + state.supersededBy[e.seq]);
      what.appendChild(el("div", "when", bits.join(" · ")));
      if (e.note) what.appendChild(el("div", "muted", e.note));
      line.appendChild(what);
      host.appendChild(line);
    }
  }

  /* ---- record form ----------------------------------------------------------------------------- */
  var GROUPS = { reading: "reading", "fill-fresh": "fill", "fill-topup": "fill", discard: "discard", pickup: "pickup", fryer: "fryer" };

  function fryerList() {
    var out = [];
    for (var id in state.fryers) if (Object.prototype.hasOwnProperty.call(state.fryers, id)) {
      out.push({ id: id, label: state.fryers[id].label });
    }
    out.sort(function (a, b) { return a.label.localeCompare(b.label); });
    return out;
  }
  function unitList() {
    var out = [];
    for (var i = 0; i < R.UNIT_IDS.length; i++) out.push(R.UNITS[R.UNIT_IDS[i]]);
    return out;
  }

  function renderForm() {
    var fr = fryerList();
    ["fl-fryer", "rd-fryer", "dc-fryer"].forEach(function (id) {
      var sel = $(id), keep = sel.value;
      fill(sel, fr, fr.length ? "— choose a fryer —" : "— add a fryer first —");
      if (keep) sel.value = keep;
    });
    ["fl-unit", "dc-unit", "pk-unit", "f-capunit"].forEach(function (id) {
      var sel = $(id), keep = sel.value;
      fill(sel, unitList(), null);
      if (keep) sel.value = keep;
    });
    if (!$("rd-method").options.length) fill($("rd-method"), R.METHODS, null);
    if (!$("dc-reason").options.length) fill($("dc-reason"), R.DISCARD_REASONS, null);
    $("pk-disclaimer").textContent = R.AGGREGATOR_DISCLAIMER;
    renderLots();
    showGroup();
  }

  function renderLots() {
    var host = $("pk-lots");
    clear(host);
    var supersedes = Number($("rec-supersedes").value) || null;
    var sup = supersedes ? state.bySeq[supersedes] : null;
    var allowed = (sup && sup.kind === "pickup") ? (sup.body.discardSeqs || []) : [];
    var any = false;
    for (var i = 0; i < state.discards.length; i++) {
      var d = state.discards[i];
      var linked = state.pickupByDiscard[d.seq];
      if (linked && allowed.indexOf(d.seq) < 0) continue;
      any = true;
      var lab = el("label", "tick");
      var cb = el("input");
      cb.type = "checkbox";
      cb.value = String(d.seq);
      cb.setAttribute("data-lot", "1");
      if (allowed.indexOf(d.seq) >= 0) cb.checked = true;
      lab.appendChild(cb);
      lab.appendChild(el("span", null, "#" + d.seq + " · " + fryerName(d.body.fryerId) + " · " +
        O.qty(d.body.qtyMinor, d.body.unit) + " drained " + O.dayOf(d.body.assertedOn)));
      host.appendChild(lab);
    }
    if (!any) host.appendChild(el("p", "fine", "No drained lot is waiting for a pickup record. Record the drain first."));
  }

  function showGroup() {
    var want = GROUPS[$("rec-kind").value];
    var groups = document.querySelectorAll("[data-group]");
    for (var i = 0; i < groups.length; i++) {
      groups[i].hidden = groups[i].getAttribute("data-group") !== want;
    }
  }

  function qtyOrError(inputId, dp, err, what) {
    var p = O.parseDecimal($(inputId).value, dp);
    if (p.error) { notice(err, "note bad", p.error, []); $(inputId).setAttribute("aria-invalid", "true"); return null; }
    if (p.empty) { notice(err, "note bad", what + " is required.", []); $(inputId).setAttribute("aria-invalid", "true"); return null; }
    $(inputId).removeAttribute("aria-invalid");
    return p.minor;
  }

  function buildEntry(err) {
    var kind = $("rec-kind").value;
    if (kind === "fryer") {
      var cap = null;
      if (String($("f-cap").value || "").trim() !== "") {
        cap = qtyOrError("f-cap", R.QTY_DP, err, "Oil capacity");
        if (cap == null) return null;
      }
      return { kind: "fryer", body: {
        id: String($("f-id").value || "").trim().toLowerCase(),
        label: String($("f-label").value || "").trim(),
        location: String($("f-location").value || "").trim(),
        capacityMinor: cap,
        capacityUnit: $("f-capunit").value,
        commissionedOn: $("f-commissioned").value
      } };
    }
    if (kind === "fill-fresh" || kind === "fill-topup") {
      var q = qtyOrError("fl-qty", R.QTY_DP, err, "Quantity added");
      if (q == null) return null;
      return { kind: "fill", body: {
        fryerId: $("fl-fryer").value, fresh: kind === "fill-fresh", qtyMinor: q,
        unit: $("fl-unit").value, assertedOn: $("fl-date").value
      } };
    }
    if (kind === "reading") {
      var t = qtyOrError("rd-tpm", R.TPM_DP, err, "The TPM reading");
      if (t == null) return null;
      return { kind: "reading", body: {
        fryerId: $("rd-fryer").value, tpmMinor: t, method: $("rd-method").value,
        assertedAt: $("rd-at").value, by: String($("rd-by").value || "").trim()
      } };
    }
    if (kind === "discard") {
      var dq = qtyOrError("dc-qty", R.QTY_DP, err, "Quantity drained");
      if (dq == null) return null;
      return { kind: "discard", body: {
        fryerId: $("dc-fryer").value, qtyMinor: dq, unit: $("dc-unit").value,
        reason: $("dc-reason").value, assertedOn: $("dc-date").value
      } };
    }
    if (kind === "pickup") {
      var pq = qtyOrError("pk-qty", R.QTY_DP, err, "Quantity picked up");
      if (pq == null) return null;
      var seqs = [], boxes = document.querySelectorAll("[data-lot]");
      for (var i = 0; i < boxes.length; i++) if (boxes[i].checked) seqs.push(Number(boxes[i].value));
      return { kind: "pickup", body: {
        discardSeqs: seqs, aggregatorName: String($("pk-name").value || "").trim(),
        aggregatorRegNo: String($("pk-reg").value || "").trim(),
        receiptNo: String($("pk-receipt").value || "").trim(),
        qtyMinor: pq, unit: $("pk-unit").value, assertedOn: $("pk-date").value
      } };
    }
    return null;
  }

  /* One way in. Validate through the engine, store, and only then update what is on screen. */
  function record(entry, errHost) {
    entry.recordedAt = nowStr();
    var sup = Number($("rec-supersedes").value);
    if (entry.kind !== "param" && sup) entry.supersedes = sup;
    var note = String($("rec-note").value || "").trim();
    if (entry.kind !== "param" && note) entry.note = note;

    var r = O.append(log, entry);
    if (r.error) {
      notice(errHost, "note bad loud", "Not recorded: " + r.error, []);
      return false;
    }
    var se = saveLog(r.log);
    if (se) {
      notice(errHost, "note bad loud", "NOT SAVED — this browser refused to store the entry.", [
        se, "The entry has been discarded rather than shown as recorded. Free up space or leave private browsing, then record it again."
      ]);
      return false;
    }
    log = r.log;
    state = O.replay(log);
    renderAll();
    /* after a re-render errHost may be gone, so the receipt goes to the standing banner */
    notice($("blocker"), "note", "Recorded as entry #" + r.entry.seq + " at " + r.entry.recordedAt + ".", []);
    return true;
  }

  /* ---- export / backup --------------------------------------------------------------------------- */
  function download(name, text, type) {
    var blob = new Blob([text], { type: type });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 0);
  }

  /* ---- wiring ------------------------------------------------------------------------------------- */
  function renderAll() {
    renderBlocker();
    renderBoard();
    renderTrail();
    renderLife();
    renderParams();
    renderLog();
    renderForm();
  }

  function selectTab(name) {
    var tabs = document.querySelectorAll("[data-tab]");
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute("data-tab") === name;
      tabs[i].setAttribute("aria-selected", on ? "true" : "false");
      $("panel-" + tabs[i].getAttribute("data-tab")).hidden = !on;
    }
  }

  function start() {
    var loaded = loadLog();
    log = loaded.log;
    state = O.replay(log);
    renderAll();
    if (loaded.error) notice($("blocker"), "note bad loud", "Stored data problem", [loaded.error]);

    var tabs = document.querySelectorAll("[data-tab]");
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener("click", function (ev) { selectTab(ev.currentTarget.getAttribute("data-tab")); });
    }
    $("rec-kind").addEventListener("change", showGroup);
    $("rec-supersedes").addEventListener("input", renderLots);
    $("rd-at").value = nowStr().slice(0, 16);
    ["fl-date", "dc-date", "pk-date"].forEach(function (id) { $(id).value = today(); });

    $("rec-save").addEventListener("click", function () {
      var err = $("rec-error");
      clear(err);
      var entry = buildEntry(err);
      if (!entry) return;
      if (record(entry, err)) {
        ["f-id", "f-label", "f-location", "f-cap", "fl-qty", "rd-tpm", "rd-by", "dc-qty",
         "pk-qty", "pk-name", "pk-reg", "pk-receipt", "rec-supersedes", "rec-note"].forEach(function (id) { $(id).value = ""; });
        $("rd-at").value = nowStr().slice(0, 16);
      }
    });
    $("rec-clear").addEventListener("click", function () {
      clear($("rec-error"));
      ["f-id", "f-label", "f-location", "f-cap", "fl-qty", "rd-tpm", "rd-by", "dc-qty",
       "pk-qty", "pk-name", "pk-reg", "pk-receipt", "rec-supersedes", "rec-note"].forEach(function (id) { $(id).value = ""; });
      renderLots();
    });

    $("csv").addEventListener("click", function () {
      download("uco-disposal-trail-" + today() + ".csv", O.toCSV(state, nowStr()), "text/csv");
    });
    $("print").addEventListener("click", function () { window.print(); });
    $("backup").addEventListener("click", function () {
      download("fryer-oil-uco-log-" + today() + ".json",
        JSON.stringify({ version: R.DATA_VERSION, exportedAt: nowStr(), log: log }, null, 2), "application/json");
    });
    $("restore").addEventListener("change", function (ev) {
      var file = ev.target.files && ev.target.files[0];
      if (!file) return;
      var host = $("log-body");
      var reader = new FileReader();
      reader.onload = function () {
        clear(host);
        if (log.length) {
          notice(host, "note bad loud", "Restore refused: this log already has " + log.length + " entries.", [
            "Restoring would overwrite them. Use an empty browser profile, or clear this tool's stored data deliberately first."
          ]);
          renderLog();
          return;
        }
        var parsed;
        try { parsed = JSON.parse(reader.result); } catch (e) { parsed = null; }
        if (!parsed || !Array.isArray(parsed.log)) {
          notice(host, "note bad loud", "Restore refused: that file is not a backup from this tool.", []);
          renderLog();
          return;
        }
        var check = O.replay(parsed.log);
        if (parsed.log.length && !check.entries.length) {
          notice(host, "note bad loud", "Restore refused: the entries in that file could not be read.", []);
          renderLog();
          return;
        }
        var se = saveLog(parsed.log);
        if (se) { notice(host, "note bad loud", "Restore failed: " + se, []); renderLog(); return; }
        log = parsed.log;
        state = check;
        renderAll();
        notice($("log-body"), "note", "Restored " + log.length + " entries from the backup.", []);
      };
      reader.onerror = function () { notice(host, "note bad loud", "That file could not be read.", []); };
      reader.readAsText(file);
      ev.target.value = "";
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
