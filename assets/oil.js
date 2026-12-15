/* fryer-oil-tpm-used-cooking-oil — the engine. Pure functions: no DOM, no storage, no network.
 *
 * Three things this engine is built to get right, because each has bitten a tool in this catalog:
 *
 *  1. No reading is NOT a pass. A fryer with no TPM reading for the oil now in it is "never-tested"
 *     and an untested fryer is UNKNOWN, not compliant. "Change now" fires only from an actual
 *     reading at or above a confirmed limit, and the absence of a reading carries the same severity
 *     as a reading over the limit — never a lower one (see SEVERITY, and the test that pins it).
 *  2. A missing pickup record IS the finding. Spent oil that left a fryer with nothing on a receipt
 *     is what the disposal trail exists to surface, so trail() returns the gaps first and counts them.
 *  3. The limit is a parameter, not a constant. With it unconfirmed every verdict is "no-params" and
 *     every report is stamped DRAFT. Nothing here invents a percentage, a threshold or a rebate.
 *
 * The log is append-only and is the only state: master data (fryers) and parameters are entries in
 * it too, so changing a fryer's details or the TPM limit leaves the same trace as recording a drain.
 * Everything else — current parameters, current fryer details, batches, balances — is DERIVED by
 * replaying the log. No stored mutable totals.
 *
 * Loaded as a browser global (window.Oil) and as a CommonJS module for node --test.
 */
(function (root) {
  "use strict";

  var R = (typeof module === "object" && module.exports) ? require("./rules.js") : root.Rules;

  var ENTRY_KINDS = ["param", "fryer", "fill", "reading", "discard", "pickup"];

  /* An unknown reading is as loud as a reading over the limit. Never lower these two apart. */
  var SEVERITY = {
    "change-now": 3,
    "never-tested": 3,
    "overdue": 3,
    "no-params": 3,
    "within-limit": 1,
    "empty": 0
  };
  var ORDER = ["change-now", "never-tested", "overdue", "no-params", "empty", "within-limit"];

  var STATUS_LABEL = {
    "change-now": "CHANGE THE OIL NOW",
    "never-tested": "UNKNOWN — never tested",
    "overdue": "UNKNOWN — test overdue",
    "no-params": "BLOCKED — limit not confirmed",
    "within-limit": "Within limit",
    "empty": "No oil batch open"
  };

  /* ---- exact decimals ---------------------------------------------------------------------
     Text -> integer minor units (hundredths for a TPM percent, thousandths for a quantity). String
     surgery only: 18.125 litres is exactly 18125 thousandths, never 18124.999…. Returns
     {minor, empty, error} with exactly one of the three meaningful. */
  function parseDecimal(text, dp) {
    var raw = String(text == null ? "" : text).trim();
    var s = raw.replace(/[,\s]/g, "");
    if (s === "") return { minor: null, empty: true, error: null };
    if (!/^\d+(\.\d+)?$/.test(s)) {
      return { minor: null, empty: false, error: "“" + raw + "” is not a number. Digits only, no minus sign." };
    }
    var parts = s.split(".");
    var frac = parts[1] || "";
    if (frac.length > dp) {
      return {
        minor: null, empty: false,
        error: "“" + raw + "” has more than " + dp + " decimal place" + (dp === 1 ? "" : "s") + "."
      };
    }
    var digits = (parts[0] + (frac + "0000000000").slice(0, dp)).replace(/^0+(?=\d)/, "");
    if (digits.length > 15) return { minor: null, empty: false, error: "“" + raw + "” is too large to hold exactly." };
    return { minor: Number(digits), empty: false, error: null };
  }

  function formatMinor(minor, dp) {
    if (minor == null) return "";
    var neg = minor < 0;
    var s = String(Math.abs(minor));
    if (dp > 0) {
      while (s.length <= dp) s = "0" + s;
      s = s.slice(0, s.length - dp) + "." + s.slice(s.length - dp);
    }
    return (neg ? "-" : "") + s;
  }

  function unitShort(unit) { return R.UNITS[unit] ? R.UNITS[unit].short : String(unit); }
  function qty(minor, unit) { return formatMinor(minor, R.QTY_DP) + " " + unitShort(unit); }

  /* ---- time ------------------------------------------------------------------------------
     Dates and timestamps are plain local strings ("2026-12-15", "2026-12-15T14:30"). Parsed into a
     UTC frame so comparisons are exact and free of timezone drift; both sides of every comparison
     come from the same frame. An impossible calendar date (2026-02-30) is rejected, not rolled. */
  function tsOf(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(String(s == null ? "" : s).trim());
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3], hh = +(m[4] || 0), mi = +(m[5] || 0), ss = +(m[6] || 0);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mi > 59 || ss > 59) return null;
    var t = Date.UTC(y, mo - 1, d, hh, mi, ss);
    var back = new Date(t);
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
    return t;
  }
  function dayOf(s) { return String(s == null ? "" : s).slice(0, 10); }
  function hoursBetween(a, b) { return (b - a) / 3600000; }
  function daysBetween(a, b) { return Math.floor((b - a) / 86400000); }

  /* ---- the log ------------------------------------------------------------------------------
     append() never mutates in place and never rewrites history. A correction is a NEW entry
     carrying supersedes:<seq>; both stay in the log and both stay visible. There is no edit and no
     delete, and recordedAt is the caller's clock — it is never taken from the form. */

  function paramById(id) {
    for (var i = 0; i < R.PARAMS.length; i++) if (R.PARAMS[i].id === id) return R.PARAMS[i];
    return null;
  }

  function isPosInt(n) { return typeof n === "number" && isFinite(n) && n > 0 && Math.floor(n) === n; }
  function isNonNegInt(n) { return typeof n === "number" && isFinite(n) && n >= 0 && Math.floor(n) === n; }
  function known(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return true; return false; }
  function txt(v) { return String(v == null ? "" : v).trim(); }

  /* Returns an error string, or null when the entry may be appended. Every selection coming from a
     <select> is checked here by id — the form is never trusted (an <option> can submit its label). */
  function validateEntry(entry, state) {
    if (!entry || ENTRY_KINDS.indexOf(entry.kind) < 0) return "Unknown entry kind.";
    var rec = tsOf(entry.recordedAt);
    if (rec == null) return "Entry has no valid recording time.";
    var b = entry.body || {};

    if (entry.supersedes != null) {
      var prev = state.bySeq[entry.supersedes];
      if (!prev) return "Correction refers to entry #" + entry.supersedes + ", which does not exist.";
      if (prev.kind !== entry.kind) return "A correction must be the same kind of entry as the one it supersedes.";
      if (state.superseded[entry.supersedes]) {
        return "Entry #" + entry.supersedes + " has already been corrected by a later entry. Correct the latest one.";
      }
    }

    /* An asserted event date may be in the past — that is normal, and the lateness is shown. It may
       never be after the recording time: that would be dating a record forward. */
    function checkAsserted(field, label) {
      var v = txt(b[field]);
      if (v === "") return label + " is required.";
      var t = tsOf(v);
      if (t == null) return label + " is not a valid date.";
      if (t > rec) return label + " is after the time this entry is being recorded. A record cannot be dated forward.";
      return null;
    }

    var e;
    if (entry.kind === "param") {
      var p = paramById(b.id);
      if (!p) return "Unknown parameter.";
      if (p.type === "enum" && txt(b.value) !== "" && !known(p.options, txt(b.value))) return "Unknown option for " + p.label + ".";
      if ((p.type === "percent" || p.type === "integer" || p.type === "quantity") && b.value != null && b.value !== "") {
        if (!isNonNegInt(b.value)) return p.label + " must be a whole number of minor units.";
      }
      if (b.confirmed) {
        if (b.value == null || b.value === "") return "Nothing to confirm: " + p.label + " has no value.";
        if (txt(b.source) === "") return "Confirm " + p.label + " only with the instrument it came from.";
        if (p.type !== "text" && p.type !== "enum" && txt(b.effectiveDate) === "") {
          return "Confirm " + p.label + " only with the effective date of that instrument.";
        }
      }
      return null;
    }

    if (entry.kind === "fryer") {
      if (txt(b.id) === "") return "The fryer needs an id.";
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(txt(b.id))) return "Fryer id: lower-case letters, digits and hyphens only.";
      if (txt(b.label) === "") return "The fryer needs a name.";
      if (entry.supersedes == null && state.fryers[txt(b.id)]) return "Fryer “" + txt(b.id) + "” already exists. Record a correction instead.";
      if (entry.supersedes != null && state.bySeq[entry.supersedes].body.id !== txt(b.id)) {
        return "A fryer correction cannot change the fryer id.";
      }
      if (b.capacityMinor != null && !isPosInt(b.capacityMinor)) return "Oil capacity must be a positive quantity.";
      if (b.capacityMinor != null && R.UNIT_IDS.indexOf(b.capacityUnit) < 0) return "Unknown unit for oil capacity.";
      if (txt(b.commissionedOn) !== "" && tsOf(txt(b.commissionedOn)) == null) return "Commissioning date is not a valid date.";
      return null;
    }

    /* everything below is fryer-scoped or links to one */
    if (entry.kind !== "pickup") {
      if (!state.fryers[txt(b.fryerId)]) return "Unknown fryer “" + txt(b.fryerId) + "”.";
    }

    if (entry.kind === "fill") {
      if (!isPosInt(b.qtyMinor)) return "Oil added must be more than zero.";
      if (R.UNIT_IDS.indexOf(b.unit) < 0) return "Unknown unit for oil added.";
      if (typeof b.fresh !== "boolean") return "Say whether this is a fresh fill or a top-up.";
      e = checkAsserted("assertedOn", "The date the oil was added"); if (e) return e;
      return null;
    }

    if (entry.kind === "reading") {
      if (!isNonNegInt(b.tpmMinor)) return "The TPM reading must be a number, zero or more.";
      if (b.tpmMinor > 100 * Math.pow(10, R.TPM_DP)) return "A TPM reading cannot be more than 100%.";
      if (!known(R.METHODS, txt(b.method))) return "Unknown test method.";
      e = checkAsserted("assertedAt", "The time of the test"); if (e) return e;
      return null;
    }

    if (entry.kind === "discard") {
      if (!isPosInt(b.qtyMinor)) return "Oil drained must be more than zero.";
      if (R.UNIT_IDS.indexOf(b.unit) < 0) return "Unknown unit for oil drained.";
      if (!known(R.DISCARD_REASONS, txt(b.reason))) return "Unknown reason for draining.";
      e = checkAsserted("assertedOn", "The date the oil was drained"); if (e) return e;
      return null;
    }

    if (entry.kind === "pickup") {
      if (!isPosInt(b.qtyMinor)) return "Quantity picked up must be more than zero.";
      if (R.UNIT_IDS.indexOf(b.unit) < 0) return "Unknown unit for the quantity picked up.";
      if (txt(b.aggregatorName) === "") return "Name the collector who took the oil.";
      var seqs = b.discardSeqs || [];
      if (!seqs.length) return "A pickup must say which drained lot or lots it covers.";
      for (var i = 0; i < seqs.length; i++) {
        var d = state.bySeq[seqs[i]];
        if (!d || d.kind !== "discard") return "Lot #" + seqs[i] + " is not a recorded drain.";
        if (state.superseded[seqs[i]]) return "Lot #" + seqs[i] + " has been corrected. Link the correction instead.";
        var other = state.pickupByDiscard[seqs[i]];
        if (other && other.seq !== entry.supersedes) return "Lot #" + seqs[i] + " is already on pickup #" + other.seq + ".";
      }
      e = checkAsserted("assertedOn", "The pickup date"); if (e) return e;
      return null;
    }
    return "Unknown entry kind.";
  }

  /* Append one entry. Returns {log, entry, error}; on error the log comes back untouched. */
  function append(log, entry) {
    var state = replay(log);
    var err = validateEntry(entry, state);
    if (err) return { log: log, entry: null, error: err };
    var seq = 0;
    for (var i = 0; i < log.length; i++) if (log[i].seq > seq) seq = log[i].seq;
    var stored = {
      seq: seq + 1,
      kind: entry.kind,
      recordedAt: entry.recordedAt,
      body: entry.body || {}
    };
    if (entry.supersedes != null) stored.supersedes = entry.supersedes;
    if (txt(entry.note) !== "") stored.note = txt(entry.note);
    return { log: log.concat([stored]), entry: stored, error: null };
  }

  /* ---- replay ------------------------------------------------------------------------------ */
  function replay(log) {
    var entries = (log || []).slice().sort(function (a, b) { return a.seq - b.seq; });
    var state = {
      entries: entries, bySeq: {}, superseded: {}, supersededBy: {},
      params: {}, fryers: {}, byFryer: {}, discards: [], pickups: [], pickupByDiscard: {}
    };

    var i, p;
    for (i = 0; i < R.PARAMS.length; i++) {
      p = R.PARAMS[i];
      state.params[p.id] = { id: p.id, value: null, source: "", effectiveDate: "", confirmed: false, seq: null };
    }
    for (i = 0; i < entries.length; i++) {
      state.bySeq[entries[i].seq] = entries[i];
      if (entries[i].supersedes != null) {
        state.superseded[entries[i].supersedes] = true;
        state.supersededBy[entries[i].supersedes] = entries[i].seq;
      }
    }

    for (i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (state.superseded[e.seq]) continue; /* a corrected entry stays in the log, out of the state */
      var b = e.body || {};
      if (e.kind === "param") {
        var cur = state.params[b.id];
        if (cur) {
          cur.value = (b.value === "" || b.value == null) ? null : b.value;
          cur.source = txt(b.source);
          cur.effectiveDate = txt(b.effectiveDate);
          cur.confirmed = !!b.confirmed && cur.value != null;
          cur.seq = e.seq;
        }
      } else if (e.kind === "fryer") {
        state.fryers[b.id] = {
          id: b.id, label: b.label, location: txt(b.location),
          capacityMinor: b.capacityMinor == null ? null : b.capacityMinor,
          capacityUnit: b.capacityUnit || null,
          commissionedOn: txt(b.commissionedOn), seq: e.seq
        };
        if (!state.byFryer[b.id]) state.byFryer[b.id] = [];
      } else if (b.fryerId) {
        if (!state.byFryer[b.fryerId]) state.byFryer[b.fryerId] = [];
        state.byFryer[b.fryerId].push(e);
        if (e.kind === "discard") state.discards.push(e);
      } else if (e.kind === "pickup") {
        state.pickups.push(e);
        var seqs = b.discardSeqs || [];
        for (var j = 0; j < seqs.length; j++) state.pickupByDiscard[seqs[j]] = e;
      }
    }
    return state;
  }

  /* ---- parameters ---------------------------------------------------------------------------
     A required parameter counts only when it has a value AND the operator has confirmed it against a
     named instrument. Until all of them do, every verdict is blocked and every report is DRAFT. */
  function paramsReady(state) {
    var missing = [];
    for (var i = 0; i < R.PARAMS.length; i++) {
      var p = R.PARAMS[i];
      if (!p.required) continue;
      var v = state.params[p.id];
      if (!v || v.value == null || !v.confirmed) missing.push(p.id);
    }
    return { ready: missing.length === 0, missing: missing };
  }

  function isDraft(state) { return !paramsReady(state).ready; }

  /* ---- per-fryer status ----------------------------------------------------------------------
     The oil currently in the fryer is the batch opened by the last fresh fill and not yet drained.
     Readings from an earlier batch describe oil that is gone, so they are never used to clear the
     oil in the fryer now. */
  function currentBatch(state, fryerId) {
    var ev = (state.byFryer[fryerId] || []).filter(function (e) { return !state.superseded[e.seq]; });
    var start = -1;
    for (var i = ev.length - 1; i >= 0; i--) {
      if (ev[i].kind === "fill" && ev[i].body.fresh) { start = i; break; }
    }
    if (start < 0) return { open: false, reason: "no-fill", events: [], everTested: hasReading(ev) };
    var batch = [], drained = null;
    for (var j = start; j < ev.length; j++) {
      if (ev[j].kind === "discard") { drained = ev[j]; break; }
      batch.push(ev[j]);
    }
    return {
      open: !drained, reason: drained ? "drained" : "", drained: drained,
      fill: ev[start], events: batch, everTested: hasReading(ev)
    };
  }

  function hasReading(ev) {
    for (var i = 0; i < ev.length; i++) if (ev[i].kind === "reading") return true;
    return false;
  }

  function latestReading(batchEvents) {
    var best = null, bestT = null;
    for (var i = 0; i < batchEvents.length; i++) {
      var e = batchEvents[i];
      if (e.kind !== "reading") continue;
      var t = tsOf(e.body.assertedAt);
      if (t == null) continue;
      if (bestT == null || t > bestT || (t === bestT && e.seq > best.seq)) { best = e; bestT = t; }
    }
    return best ? { entry: best, at: bestT } : null;
  }

  function st(kind, extra) {
    var s = { kind: kind, severity: SEVERITY[kind], label: STATUS_LABEL[kind], certain: false, order: ORDER.indexOf(kind) };
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) s[k] = extra[k];
    return s;
  }

  function statusFor(state, fryerId, now) {
    var nowT = tsOf(now);
    var limit = state.params.tpmLimitPct;
    var interval = state.params.testIntervalHours;
    var ready = paramsReady(state);
    var batch = currentBatch(state, fryerId);

    var limitText = limit.value == null ? "not entered" : formatMinor(limit.value, R.TPM_DP) + "% TPC";
    var basis = {
      limitMinor: limit.value, limitText: limitText,
      limitSource: limit.source || "no source recorded",
      limitEffective: limit.effectiveDate || "",
      limitConfirmed: !!limit.confirmed,
      intervalHours: interval.value == null ? null : interval.value,
      intervalSource: interval.source || "no source recorded",
      intervalConfirmed: !!interval.confirmed
    };

    if (!batch.open) {
      return st("empty", {
        detail: batch.reason === "drained"
          ? "Drained on " + dayOf(batch.drained.body.assertedOn) + " (lot #" + batch.drained.seq + "); no fresh fill recorded since."
          : "No fresh fill has been recorded for this fryer, so there is no oil batch to assess.",
        reason: "No oil batch is open. This is not a statement that any oil is fit to fry in.",
        basis: basis, everTested: batch.everTested
      });
    }

    if (!ready.ready) {
      return st("no-params", {
        detail: "Confirm the frying-oil TPM limit and the test interval before this tool will judge a reading.",
        reason: "No verdict: " + ready.missing.length + " required parameter(s) are unconfirmed (" + ready.missing.join(", ") +
          "). This tool ships no figure for the FSSAI frying-oil limit and will not guess one.",
        basis: basis, missing: ready.missing, everTested: batch.everTested
      });
    }

    var reading = latestReading(batch.events);
    if (!reading) {
      return st("never-tested", {
        detail: batch.everTested
          ? "This oil has never been tested. Earlier batches in this fryer were tested; those readings describe oil that is gone."
          : "No TPM reading has ever been recorded for this fryer.",
        reason: "No reading exists for the oil in this fryer. Its TPM is UNKNOWN — that is not evidence it is below the " +
          limitText + " limit. Test it before frying.",
        basis: basis, everTested: batch.everTested,
        filledOn: dayOf(batch.fill.body.assertedOn)
      });
    }

    var tpm = reading.entry.body.tpmMinor;
    var tpmText = formatMinor(tpm, R.TPM_DP) + "%";
    var readAt = txt(reading.entry.body.assertedAt);
    var srcLine = "Limit " + limitText + " from: " + basis.limitSource +
      (basis.limitEffective ? " (effective " + basis.limitEffective + ")" : "") +
      " — confirmed by the operator, not by this tool.";

    if (tpm >= limit.value) {
      return st("change-now", {
        certain: true, tpmMinor: tpm, tpmText: tpmText, readAt: readAt,
        detail: "Reading " + tpmText + " taken " + readAt + " is at or above the limit.",
        reason: "Reading " + tpmText + " (" + readAt + ", " + methodLabel(reading.entry.body.method) + ") is at or above " +
          limitText + ". " + srcLine,
        basis: basis, everTested: true
      });
    }

    var ageH = nowT == null ? null : hoursBetween(reading.at, nowT);
    if (ageH != null && ageH > interval.value) {
      return st("overdue", {
        tpmMinor: tpm, tpmText: tpmText, readAt: readAt, ageHours: ageH,
        detail: "Last reading " + tpmText + " was " + Math.floor(ageH) + " h ago; the interval is " + interval.value + " h.",
        reason: "The last reading (" + tpmText + " at " + readAt + ") was below " + limitText + ", but it is " +
          Math.floor(ageH) + " hours old against a confirmed test interval of " + interval.value +
          " hours. The TPM of the oil in this fryer now is UNKNOWN. " + srcLine,
        basis: basis, everTested: true
      });
    }

    return st("within-limit", {
      certain: true, tpmMinor: tpm, tpmText: tpmText, readAt: readAt, ageHours: ageH,
      detail: "Reading " + tpmText + " taken " + readAt + " is below the limit and inside the test interval.",
      reason: "Reading " + tpmText + " (" + readAt + ", " + methodLabel(reading.entry.body.method) + ") is below " +
        limitText + " and is " + (ageH == null ? "?" : Math.floor(ageH)) + " hours old, inside the confirmed " +
        interval.value + " hour interval. " + srcLine,
      basis: basis, everTested: true
    });
  }

  function methodLabel(id) {
    for (var i = 0; i < R.METHODS.length; i++) if (R.METHODS[i].id === id) return R.METHODS[i].label;
    return "method not recorded";
  }
  function reasonLabel(id) {
    for (var i = 0; i < R.DISCARD_REASONS.length; i++) if (R.DISCARD_REASONS[i].id === id) return R.DISCARD_REASONS[i].label;
    return "reason not recorded";
  }

  /* Board: every fryer with its status, worst first, plus a count per kind. Untested fryers are
     their own count — they are never folded into a total that reads as "all clear". */
  function board(state, now) {
    var rows = [], id;
    for (id in state.fryers) if (Object.prototype.hasOwnProperty.call(state.fryers, id)) {
      rows.push({ fryer: state.fryers[id], status: statusFor(state, id, now) });
    }
    rows.sort(function (a, b) {
      if (a.status.order !== b.status.order) return a.status.order - b.status.order;
      return a.fryer.label.localeCompare(b.fryer.label);
    });
    var counts = { total: rows.length };
    for (var i = 0; i < ORDER.length; i++) counts[ORDER[i]] = 0;
    for (var j = 0; j < rows.length; j++) counts[rows[j].status.kind]++;
    counts.unknown = counts["never-tested"] + counts["overdue"] + counts["no-params"];
    counts.actionable = counts["change-now"] + counts.unknown;
    return { rows: rows, counts: counts };
  }

  /* ---- disposal trail -------------------------------------------------------------------------
     One lot = one recorded drain. A lot with no pickup record against it is a GAP, and gaps lead the
     result. Quantities are compared only within the same unit: litres and kilograms are not
     converted here, because that needs a density this tool does not hold. */
  function trail(state, now) {
    var nowT = tsOf(now);
    var tol = state.params.qtyTolerance.value == null ? 0 : state.params.qtyTolerance.value;
    var lots = [], gaps = [];
    var counts = {
      lots: 0, pickups: state.pickups.length, gaps: 0, missingPickup: 0, unitMismatch: 0,
      quantityMismatch: 0, missingReceipt: 0, missingRegistration: 0, dateOrder: 0, lateRecord: 0,
      drainedMinor: {}, pickedUpMinor: {}, unaccountedMinor: {}
    };

    function addGap(lot, code, severity, text) {
      var g = { lotSeq: lot.seq, fryer: lot.fryerLabel, code: code, severity: severity, text: text };
      gaps.push(g);
      lot.findings.push(g);
      counts.gaps++;
      return g;
    }
    function bump(map, unit, minor) { map[unit] = (map[unit] || 0) + minor; }

    for (var i = 0; i < state.discards.length; i++) {
      var d = state.discards[i];
      var fryer = state.fryers[d.body.fryerId] || { label: d.body.fryerId };
      var pickup = state.pickupByDiscard[d.seq] || null;
      var drainedT = tsOf(d.body.assertedOn);
      var lot = {
        seq: d.seq, fryerId: d.body.fryerId, fryerLabel: fryer.label,
        drainedOn: dayOf(d.body.assertedOn), drainRecordedAt: d.recordedAt,
        qtyMinor: d.body.qtyMinor, unit: d.body.unit, reason: reasonLabel(d.body.reason),
        note: txt(d.note), pickup: pickup, findings: [], daysWaiting: null
      };
      counts.lots++;
      bump(counts.drainedMinor, lot.unit, lot.qtyMinor);

      /* A record written days after the event is not wrong, but the delay is part of the trail. */
      var drainLate = (drainedT != null && tsOf(d.recordedAt) != null) ? daysBetween(drainedT, tsOf(d.recordedAt)) : 0;
      if (drainLate > 0) {
        lot.recordedLateDays = drainLate;
        counts.lateRecord++;
      }

      if (!pickup) {
        lot.daysWaiting = (drainedT != null && nowT != null) ? daysBetween(drainedT, nowT) : null;
        lot.status = "NO PICKUP RECORD";
        addGap(lot, "no-pickup-record", 3,
          qty(lot.qtyMinor, lot.unit) + " drained from " + lot.fryerLabel + " on " + lot.drainedOn +
          " has NO pickup record" + (lot.daysWaiting == null ? "" : " after " + lot.daysWaiting + " day(s)") +
          ". Where this spent oil went is unrecorded.");
        counts.missingPickup++;
        bump(counts.unaccountedMinor, lot.unit, lot.qtyMinor);
        lots.push(lot);
        continue;
      }

      lot.status = "Pickup recorded";
      lot.aggregatorName = txt(pickup.body.aggregatorName);
      lot.aggregatorReg = txt(pickup.body.aggregatorRegNo);
      lot.receiptNo = txt(pickup.body.receiptNo);
      lot.pickupOn = dayOf(pickup.body.assertedOn);
      lot.pickupQtyMinor = pickup.body.qtyMinor;
      lot.pickupUnit = pickup.body.unit;
      lot.pickupRecordedAt = pickup.recordedAt;

      if (lot.receiptNo === "") {
        lot.status = "Pickup recorded — no receipt";
        addGap(lot, "missing-receipt", 2,
          "Pickup on " + lot.pickupOn + " from " + lot.fryerLabel + " has no receipt or consignment number.");
        counts.missingReceipt++;
      }
      if (lot.aggregatorReg === "") {
        addGap(lot, "missing-registration", 2,
          "No registration number recorded for “" + lot.aggregatorName + "”. A name alone does not show the oil " +
          "went to a registered aggregator.");
        counts.missingRegistration++;
      }
      var pickT = tsOf(pickup.body.assertedOn);
      if (pickT != null && drainedT != null && pickT < drainedT) {
        addGap(lot, "pickup-before-drain", 3,
          "Pickup date " + lot.pickupOn + " is before the oil was drained (" + lot.drainedOn + ").");
        counts.dateOrder++;
      }
      if (lot.pickupUnit !== lot.unit) {
        lot.status = "Pickup recorded — unit mismatch";
        addGap(lot, "unit-mismatch", 3,
          "Lot drained in " + unitShort(lot.unit) + " but the receipt is in " + unitShort(lot.pickupUnit) +
          ". This tool does not convert litres to kilograms (that needs a declared density), so these " +
          "quantities cannot be reconciled.");
        counts.unitMismatch++;
      }
      lots.push(lot);
    }

    /* Quantity reconciliation is per pickup: one receipt may cover several lots. */
    for (var k = 0; k < state.pickups.length; k++) {
      var p = state.pickups[k];
      var seqs = p.body.discardSeqs || [];
      var sum = 0, sameUnit = true, names = [];
      for (var m = 0; m < seqs.length; m++) {
        var dd = state.bySeq[seqs[m]];
        if (!dd) continue;
        if (dd.body.unit !== p.body.unit) { sameUnit = false; continue; }
        sum += dd.body.qtyMinor;
        names.push("#" + dd.seq);
      }
      bump(counts.pickedUpMinor, p.body.unit, p.body.qtyMinor);
      if (!sameUnit || !seqs.length) continue;
      var diff = sum - p.body.qtyMinor;
      if (Math.abs(diff) > tol) {
        var lotRef = findLot(lots, seqs[0]);
        var g = {
          lotSeq: seqs[0], fryer: lotRef ? lotRef.fryerLabel : "", code: "quantity-mismatch", severity: 3,
          text: "Lot(s) " + names.join(", ") + " drained " + qty(sum, p.body.unit) + " but pickup #" + p.seq +
            " records " + qty(p.body.qtyMinor, p.body.unit) + " — " +
            (diff > 0 ? qty(diff, p.body.unit) + " unaccounted for." : qty(-diff, p.body.unit) + " more than was drained.")
        };
        gaps.push(g);
        counts.gaps++;
        counts.quantityMismatch++;
        if (lotRef) { lotRef.findings.push(g); lotRef.status = "Pickup recorded — quantity mismatch"; }
        if (diff > 0) bump(counts.unaccountedMinor, p.body.unit, diff);
      }
    }

    gaps.sort(function (a, b) { return b.severity - a.severity || a.lotSeq - b.lotSeq; });
    lots.sort(function (a, b) { return b.seq - a.seq; });
    return {
      lots: lots, gaps: gaps, counts: counts, draft: isDraft(state),
      dutyApplies: state.params.dutyApplies.value || "undetermined",
      thresholdNote: state.params.aggregatorThreshold.value || "",
      rebateNote: state.params.rebateNote.value || ""
    };
  }

  function findLot(lots, seq) {
    for (var i = 0; i < lots.length; i++) if (lots[i].seq === seq) return lots[i];
    return null;
  }

  /* ---- oil-life report --------------------------------------------------------------------- */
  function oilLife(state, now) {
    var nowT = tsOf(now);
    var limit = state.params.tpmLimitPct;
    var out = [];
    for (var id in state.fryers) if (Object.prototype.hasOwnProperty.call(state.fryers, id)) {
      var ev = (state.byFryer[id] || []).filter(function (e) { return !state.superseded[e.seq]; });
      var batches = [], cur = null, n = 0;
      for (var i = 0; i < ev.length; i++) {
        var e = ev[i];
        if (e.kind === "fill" && e.body.fresh) {
          n++;
          cur = {
            no: n, fillSeq: e.seq, openedOn: dayOf(e.body.assertedOn), unit: e.body.unit,
            freshMinor: e.body.qtyMinor, topUpMinor: 0, topUps: 0, readings: [], peakMinor: null,
            closedOn: null, drainedMinor: null, drainSeq: null, drainReason: ""
          };
          batches.push(cur);
        } else if (!cur) {
          continue; /* events before any fresh fill belong to no batch this tool can describe */
        } else if (e.kind === "fill") {
          if (e.body.unit === cur.unit) cur.topUpMinor += e.body.qtyMinor;
          else cur.mixedUnits = true;
          cur.topUps++;
        } else if (e.kind === "reading") {
          cur.readings.push({ at: txt(e.body.assertedAt), tpmMinor: e.body.tpmMinor, method: methodLabel(e.body.method) });
          if (cur.peakMinor == null || e.body.tpmMinor > cur.peakMinor) cur.peakMinor = e.body.tpmMinor;
        } else if (e.kind === "discard") {
          cur.closedOn = dayOf(e.body.assertedOn);
          cur.drainedMinor = e.body.qtyMinor;
          cur.drainUnit = e.body.unit;
          cur.drainSeq = e.seq;
          cur.drainReason = reasonLabel(e.body.reason);
          cur.pickedUp = !!state.pickupByDiscard[e.seq];
          cur = null;
        }
      }
      for (var j = 0; j < batches.length; j++) {
        var bt = batches[j];
        var a = tsOf(bt.openedOn), z = bt.closedOn ? tsOf(bt.closedOn) : nowT;
        bt.days = (a != null && z != null) ? daysBetween(a, z) : null;
        bt.open = !bt.closedOn;
        if (!bt.readings.length) {
          bt.verdict = "NOT TESTED — no TPM reading exists for this oil" + (bt.open ? "." : " before it was drained.");
          bt.verdictKind = "untested";
        } else if (limit.value == null || !limit.confirmed) {
          bt.verdict = "No verdict — the TPM limit is not confirmed (peak reading " + formatMinor(bt.peakMinor, R.TPM_DP) + "%).";
          bt.verdictKind = "blocked";
        } else if (bt.peakMinor >= limit.value) {
          bt.verdict = "Peak " + formatMinor(bt.peakMinor, R.TPM_DP) + "% reached or passed the " +
            formatMinor(limit.value, R.TPM_DP) + "% limit" + (bt.open ? " and this oil is still in the fryer." : ".");
          bt.verdictKind = "over";
        } else {
          bt.verdict = "Peak " + formatMinor(bt.peakMinor, R.TPM_DP) + "% stayed below the " +
            formatMinor(limit.value, R.TPM_DP) + "% limit across " + bt.readings.length + " reading(s).";
          bt.verdictKind = "under";
        }
      }
      out.push({ fryer: state.fryers[id], batches: batches });
    }
    out.sort(function (a, b) { return a.fryer.label.localeCompare(b.fryer.label); });
    return { fryers: out, draft: isDraft(state), limitConfirmed: !!limit.confirmed };
  }

  /* ---- CSV export of the disposal trail --------------------------------------------------------
     Columns come from Rules.DISPOSAL_REPORT — this tool's own working layout, declared in one file
     and disclosed as such in the first line of the file it writes. */
  function csvCell(v) {
    var s = String(v == null ? "" : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCSV(state, now) {
    var t = trail(state, now);
    var cols = R.DISPOSAL_REPORT.columns;
    var lines = [];
    lines.push(csvCell((t.draft ? "DRAFT — " : "") + R.DISPOSAL_REPORT.title));
    lines.push(csvCell(R.DISPOSAL_REPORT.disclosure));
    lines.push(csvCell(R.AGGREGATOR_DISCLAIMER));
    if (t.draft) lines.push(csvCell("DRAFT: required parameters are unconfirmed in this tool, so no compliance verdict is carried here."));
    lines.push(csvCell("Gaps in this trail: " + t.counts.gaps + " (" + t.counts.missingPickup + " lot(s) with no pickup record)"));
    lines.push("");
    var head = [];
    for (var c = 0; c < cols.length; c++) head.push(csvCell(cols[c].head));
    lines.push(head.join(","));
    for (var i = 0; i < t.lots.length; i++) {
      var lot = t.lots[i];
      var row = {
        lot: "#" + lot.seq,
        fryer: lot.fryerLabel,
        drainedOn: lot.drainedOn,
        drainedQty: formatMinor(lot.qtyMinor, R.QTY_DP),
        drainedUnit: unitShort(lot.unit),
        drainRecordedAt: lot.drainRecordedAt,
        pickupOn: lot.pickupOn || "",
        pickupQty: lot.pickupQtyMinor == null ? "" : formatMinor(lot.pickupQtyMinor, R.QTY_DP),
        pickupUnit: lot.pickupUnit ? unitShort(lot.pickupUnit) : "",
        pickupRecordedAt: lot.pickupRecordedAt || "",
        aggregator: lot.aggregatorName || "",
        aggregatorReg: lot.aggregatorReg ? lot.aggregatorReg + " (unverified)" : "",
        receipt: lot.receiptNo || "",
        status: lot.status,
        finding: lot.findings.map(function (f) { return f.text; }).join(" | ")
      };
      var cells = [];
      for (var k = 0; k < cols.length; k++) cells.push(csvCell(row[cols[k].key]));
      lines.push(cells.join(","));
    }
    return lines.join("\n") + "\n";
  }

  var api = {
    ENTRY_KINDS: ENTRY_KINDS, SEVERITY: SEVERITY, ORDER: ORDER, STATUS_LABEL: STATUS_LABEL,
    parseDecimal: parseDecimal, formatMinor: formatMinor, qty: qty, unitShort: unitShort,
    tsOf: tsOf, dayOf: dayOf, daysBetween: daysBetween, hoursBetween: hoursBetween,
    validateEntry: validateEntry, append: append, replay: replay,
    paramsReady: paramsReady, isDraft: isDraft,
    currentBatch: currentBatch, statusFor: statusFor, board: board,
    trail: trail, oilLife: oilLife, toCSV: toCSV,
    methodLabel: methodLabel, reasonLabel: reasonLabel
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.Oil = api;
})(typeof self !== "undefined" ? self : this);
