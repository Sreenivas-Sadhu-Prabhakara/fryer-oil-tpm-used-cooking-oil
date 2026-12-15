"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const O = require("../assets/oil.js");
const R = require("../assets/rules.js");

/* ---------------------------------------------------------------------------------------------
   The figures in these fixtures are INVENTED FOR THE TESTS. They are not FSSAI limits: a limit of
   30.00% TPC and a 24-hour test interval were picked because they are obviously not anybody's
   published figure. The shipped data file carries no figure at all — the guard tests at the bottom
   pin that.
   --------------------------------------------------------------------------------------------- */
const LIMIT = 3000;       // 30.00 % in hundredths
const INTERVAL = 24;      // hours
const L = (litres) => Math.round(litres * 1000);   // test helper: litres -> thousandths
const PCT = (p) => Math.round(p * 100);            // test helper: percent -> hundredths

function build(steps) {
  let log = [];
  for (const s of steps) {
    const r = O.append(log, Object.assign({ recordedAt: s.at }, s.e));
    assert.equal(r.error, null, "unexpected append error: " + r.error);
    log = r.log;
  }
  return log;
}

const confirmParams = (at = "2026-03-01T08:00") => ([
  { at, e: { kind: "param", body: { id: "tpmLimitPct", value: LIMIT, source: "test fixture instrument", effectiveDate: "2026-01-01", confirmed: true } } },
  { at, e: { kind: "param", body: { id: "testIntervalHours", value: INTERVAL, source: "test fixture practice", effectiveDate: "2026-01-01", confirmed: true } } }
]);

const fryerA = { at: "2026-03-01T08:00", e: { kind: "fryer", body: { id: "f1", label: "Fryer 1", location: "Kitchen", capacityMinor: L(18), capacityUnit: "L", commissionedOn: "2025-06-01" } } };

/* =============================== exact decimals and dates =============================== */

test("quantities parse to exact integer thousandths, never a float", () => {
  assert.deepEqual(O.parseDecimal("18.125", 3), { minor: 18125, empty: false, error: null });
  assert.deepEqual(O.parseDecimal("0.001", 3), { minor: 1, empty: false, error: null });
  assert.equal(O.parseDecimal("1,200.5", 3).minor, 1200500);
  assert.equal(O.parseDecimal("", 3).empty, true);
  assert.match(O.parseDecimal("18.1255", 3).error, /more than 3 decimal/);
  assert.match(O.parseDecimal("-4", 3).error, /not a number/);
  assert.match(O.parseDecimal("twelve", 3).error, /not a number/);
  assert.equal(O.formatMinor(18125, 3), "18.125");
  assert.equal(O.formatMinor(5, 3), "0.005");
  assert.equal(O.formatMinor(2550, 2), "25.50");
  assert.equal(O.qty(18125, "L"), "18.125 L");
  assert.equal(O.qty(18125, "KG"), "18.125 kg");
});

test("impossible calendar dates are rejected, not rolled forward", () => {
  assert.equal(O.tsOf("2026-02-30"), null);
  assert.equal(O.tsOf("2026-13-01"), null);
  assert.equal(O.tsOf("01-03-2026"), null);
  assert.ok(O.tsOf("2026-02-28T23:59") > O.tsOf("2026-02-28"));
  assert.equal(O.daysBetween(O.tsOf("2026-03-01"), O.tsOf("2026-03-11")), 10);
});

/* =============================== append-only log =============================== */

test("append returns a new log and never mutates the one passed in", () => {
  const log = build([fryerA]);
  const before = JSON.stringify(log);
  const r = O.append(log, { kind: "fill", recordedAt: "2026-03-02T08:00", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } });
  assert.equal(r.error, null);
  assert.equal(JSON.stringify(log), before);
  assert.equal(r.log.length, 2);
  assert.equal(r.entry.seq, 2);
});

test("selections are validated by id — an <option> label can never slip through", () => {
  const log = build([fryerA]);
  const bad = (body, kind) => O.append(log, { kind: kind, recordedAt: "2026-03-02T08:00", body: body }).error;
  assert.match(bad({ fryerId: "f1", fresh: true, qtyMinor: L(1), unit: "litres (L)", assertedOn: "2026-03-02" }, "fill"), /Unknown unit/);
  assert.match(bad({ fryerId: "f1", fresh: true, qtyMinor: L(1), unit: "", assertedOn: "2026-03-02" }, "fill"), /Unknown unit/);
  assert.match(bad({ fryerId: "— pick a fryer —", fresh: true, qtyMinor: L(1), unit: "L", assertedOn: "2026-03-02" }, "fill"), /Unknown fryer/);
  assert.match(bad({ fryerId: "f1", tpmMinor: PCT(10), method: "Digital TPM meter", assertedAt: "2026-03-02T09:00" }, "reading"), /Unknown test method/);
  assert.match(bad({ fryerId: "f1", qtyMinor: L(1), unit: "L", reason: "", assertedOn: "2026-03-02" }, "discard"), /Unknown reason/);
});

test("a record cannot be dated forward, and lateness is kept, not hidden", () => {
  const log = build([fryerA]);
  const fwd = O.append(log, { kind: "fill", recordedAt: "2026-03-02T08:00", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-05" } });
  assert.match(fwd.error, /cannot be dated forward/);
  const late = build([fryerA,
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-20T10:00", e: { kind: "discard", body: { fryerId: "f1", qtyMinor: L(16), unit: "L", reason: "routine", assertedOn: "2026-03-10" } } }
  ]);
  const t = O.trail(O.replay(late), "2026-03-21T09:00");
  assert.equal(t.lots[0].recordedLateDays, 10);
  assert.equal(t.counts.lateRecord, 1);
});

test("corrections supersede: both entries stay in the log, only the later one is state", () => {
  let log = build([fryerA]);
  const fix = O.append(log, { kind: "fryer", recordedAt: "2026-03-03T08:00", supersedes: 1, body: { id: "f1", label: "Fryer 1 (south line)", location: "Kitchen", capacityMinor: L(20), capacityUnit: "L", commissionedOn: "2025-07-15" } });
  assert.equal(fix.error, null);
  log = fix.log;
  const s = O.replay(log);
  assert.equal(log.length, 2, "the original entry is still in the log");
  assert.equal(s.fryers.f1.label, "Fryer 1 (south line)");
  assert.equal(s.fryers.f1.commissionedOn, "2025-07-15");
  assert.equal(s.superseded[1], true, "master-data changes are visible in the same append-only history");
  assert.equal(s.supersededBy[1], 2);
  /* the same entry cannot be corrected twice, and a correction cannot change identity or kind */
  assert.match(O.append(log, { kind: "fryer", recordedAt: "2026-03-04T08:00", supersedes: 1, body: { id: "f1", label: "x" } }).error, /already been corrected/);
  assert.match(O.append(log, { kind: "fryer", recordedAt: "2026-03-04T08:00", supersedes: 2, body: { id: "f2", label: "x" } }).error, /cannot change the fryer id/);
  assert.match(O.append(log, { kind: "fill", recordedAt: "2026-03-04T08:00", supersedes: 2, body: { fryerId: "f1", fresh: true, qtyMinor: 1, unit: "L", assertedOn: "2026-03-04" } }).error, /same kind of entry/);
  assert.match(O.append(log, { kind: "fryer", recordedAt: "2026-03-04T08:00", supersedes: 99, body: { id: "f1", label: "x" } }).error, /does not exist/);
  assert.match(O.append(log, { kind: "fryer", recordedAt: "2026-03-04T08:00", body: { id: "f1", label: "dup" } }).error, /already exists/);
});

/* =============================== parameters block verdicts =============================== */

test("a parameter cannot be confirmed without the instrument it came from", () => {
  const log = [];
  assert.match(O.append(log, { kind: "param", recordedAt: "2026-03-01T08:00", body: { id: "tpmLimitPct", value: LIMIT, source: "", effectiveDate: "2026-01-01", confirmed: true } }).error, /only with the instrument/);
  assert.match(O.append(log, { kind: "param", recordedAt: "2026-03-01T08:00", body: { id: "tpmLimitPct", value: LIMIT, source: "x", effectiveDate: "", confirmed: true } }).error, /effective date/);
  assert.match(O.append(log, { kind: "param", recordedAt: "2026-03-01T08:00", body: { id: "tpmLimitPct", value: null, source: "x", effectiveDate: "y", confirmed: true } }).error, /Nothing to confirm/);
  assert.match(O.append(log, { kind: "param", recordedAt: "2026-03-01T08:00", body: { id: "noSuchParam", value: 1 } }).error, /Unknown parameter/);
  assert.match(O.append(log, { kind: "param", recordedAt: "2026-03-01T08:00", body: { id: "dutyApplies", value: "maybe" } }).error, /Unknown option/);
});

test("an unconfirmed limit structurally blocks the verdict, even with a reading over it", () => {
  const log = build([
    { at: "2026-03-01T08:00", e: { kind: "param", body: { id: "tpmLimitPct", value: LIMIT, source: "entered, not confirmed", effectiveDate: "2026-01-01", confirmed: false } } },
    fryerA,
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-02T09:00", e: { kind: "reading", body: { fryerId: "f1", tpmMinor: PCT(44), method: "meter", assertedAt: "2026-03-02T09:00" } } }
  ]);
  const s = O.replay(log);
  assert.equal(O.paramsReady(s).ready, false);
  assert.deepEqual(O.paramsReady(s).missing, ["tpmLimitPct", "testIntervalHours"]);
  assert.equal(O.isDraft(s), true);
  const v = O.statusFor(s, "f1", "2026-03-02T10:00");
  assert.equal(v.kind, "no-params");
  assert.equal(v.severity, 3);
  assert.equal(v.certain, false);
  assert.match(v.reason, /ships no figure/);
});

/* =============================== the safety line =============================== */

test("no reading is never a pass: an untested fryer is as loud as one over the limit", () => {
  assert.ok(O.SEVERITY["never-tested"] >= O.SEVERITY["change-now"],
    "the absence of a reading must be at least as loud as a reading over the limit");
  assert.ok(O.SEVERITY["overdue"] >= O.SEVERITY["change-now"]);
  assert.ok(O.SEVERITY["never-tested"] > O.SEVERITY["within-limit"]);
  assert.ok(O.ORDER.indexOf("never-tested") < O.ORDER.indexOf("within-limit"));

  const log = build(confirmParams().concat([
    fryerA,
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } }
  ]));
  const v = O.statusFor(O.replay(log), "f1", "2026-03-02T10:00");
  assert.equal(v.kind, "never-tested");
  assert.equal(v.severity, 3);
  assert.equal(v.certain, false);
  assert.equal(v.everTested, false);
  assert.match(v.reason, /UNKNOWN/);
  assert.match(v.reason, /not evidence/);
});

test("change-now fires only from a reading at or above the confirmed limit", () => {
  const base = confirmParams().concat([
    fryerA,
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } }
  ]);
  const withReading = (pct) => O.statusFor(O.replay(build(base.concat([
    { at: "2026-03-02T09:00", e: { kind: "reading", body: { fryerId: "f1", tpmMinor: PCT(pct), method: "meter", assertedAt: "2026-03-02T09:00" } } }
  ]))), "f1", "2026-03-02T10:00");

  const at = withReading(30);      // exactly the limit
  assert.equal(at.kind, "change-now");
  assert.equal(at.certain, true);
  assert.match(at.reason, /30\.00%/);
  assert.match(at.reason, /at or above 30\.00% TPC/);
  assert.match(at.reason, /test fixture instrument/);
  assert.match(at.reason, /confirmed by the operator, not by this tool/);
  assert.equal(withReading(30.01).kind, "change-now");
  assert.equal(withReading(29.99).kind, "within-limit");
  assert.equal(withReading(29.99).certain, true);

  /* no state without a reading may ever come back as change-now */
  for (const v of [O.statusFor(O.replay(build(base)), "f1", "2026-03-02T10:00"),
                   O.statusFor(O.replay(build(confirmParams().concat([fryerA]))), "f1", "2026-03-02T10:00")]) {
    assert.notEqual(v.kind, "change-now");
  }
});

test("a stale reading reads as unknown, not as within limit", () => {
  const log = build(confirmParams().concat([
    fryerA,
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-02T09:00", e: { kind: "reading", body: { fryerId: "f1", tpmMinor: PCT(12), method: "strip", assertedAt: "2026-03-02T09:00" } } }
  ]));
  const s = O.replay(log);
  assert.equal(O.statusFor(s, "f1", "2026-03-03T08:00").kind, "within-limit"); // 23 h old
  const stale = O.statusFor(s, "f1", "2026-03-03T10:00");                      // 25 h old
  assert.equal(stale.kind, "overdue");
  assert.equal(stale.severity, 3);
  assert.equal(stale.certain, false);
  assert.match(stale.reason, /UNKNOWN/);
  assert.match(stale.reason, /24 hours/);
});

test("a reading from the previous oil never clears the oil now in the fryer", () => {
  const log = build(confirmParams().concat([
    fryerA,
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-02T09:00", e: { kind: "reading", body: { fryerId: "f1", tpmMinor: PCT(8), method: "meter", assertedAt: "2026-03-02T09:00" } } },
    { at: "2026-03-05T18:00", e: { kind: "discard", body: { fryerId: "f1", qtyMinor: L(16), unit: "L", reason: "routine", assertedOn: "2026-03-05" } } },
    { at: "2026-03-05T19:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-05" } } }
  ]));
  const s = O.replay(log);
  const v = O.statusFor(s, "f1", "2026-03-05T20:00");
  assert.equal(v.kind, "never-tested");
  assert.equal(v.everTested, true);
  assert.match(v.detail, /describe oil that is gone/);
});

test("a drained fryer with no fresh fill is empty, which is not a pass", () => {
  const log = build(confirmParams().concat([
    fryerA,
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-05T18:00", e: { kind: "discard", body: { fryerId: "f1", qtyMinor: L(16), unit: "L", reason: "over-limit", assertedOn: "2026-03-05" } } }
  ]));
  const v = O.statusFor(O.replay(log), "f1", "2026-03-06T08:00");
  assert.equal(v.kind, "empty");
  assert.match(v.reason, /not a statement that any oil is fit to fry in/);
  /* a top-up is not a fresh fill: it does not open a new batch */
  const nofill = build([fryerA, { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: false, qtyMinor: L(2), unit: "L", assertedOn: "2026-03-02" } } }]);
  assert.equal(O.statusFor(O.replay(nofill), "f1", "2026-03-02T09:00").kind, "empty");
});

test("the board counts untested fryers as their own visible category, worst first", () => {
  const log = build(confirmParams().concat([
    fryerA,
    { at: "2026-03-01T08:00", e: { kind: "fryer", body: { id: "f2", label: "Fryer 2" } } },
    { at: "2026-03-01T08:00", e: { kind: "fryer", body: { id: "f3", label: "Fryer 3" } } },
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f2", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f3", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-02T09:00", e: { kind: "reading", body: { fryerId: "f2", tpmMinor: PCT(35), method: "meter", assertedAt: "2026-03-02T09:00" } } },
    { at: "2026-03-02T09:00", e: { kind: "reading", body: { fryerId: "f3", tpmMinor: PCT(10), method: "meter", assertedAt: "2026-03-02T09:00" } } }
  ]));
  const b = O.board(O.replay(log), "2026-03-02T10:00");
  assert.equal(b.counts.total, 3);
  assert.equal(b.counts["change-now"], 1);
  assert.equal(b.counts["never-tested"], 1);
  assert.equal(b.counts["within-limit"], 1);
  assert.equal(b.counts.unknown, 1);
  assert.equal(b.counts.actionable, 2);
  assert.equal(b.rows[0].status.kind, "change-now");
  assert.equal(b.rows[1].status.kind, "never-tested");
});

/* =============================== the disposal trail =============================== */

const drained = (over) => confirmParams().concat([
  fryerA,
  { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
  { at: "2026-03-05T18:00", e: { kind: "discard", body: { fryerId: "f1", qtyMinor: L(16), unit: over ? "L" : "L", reason: "over-limit", assertedOn: "2026-03-05" } } }
]);

test("a missing pickup record IS the finding, counted and first in the list", () => {
  const t = O.trail(O.replay(build(drained(true))), "2026-03-12T09:00");
  assert.equal(t.counts.lots, 1);
  assert.equal(t.counts.pickups, 0);
  assert.equal(t.counts.gaps, 1);
  assert.equal(t.counts.missingPickup, 1);
  assert.equal(t.gaps[0].code, "no-pickup-record");
  assert.equal(t.gaps[0].severity, 3);
  assert.match(t.gaps[0].text, /NO pickup record/);
  assert.match(t.gaps[0].text, /7 day\(s\)/);
  assert.equal(t.lots[0].status, "NO PICKUP RECORD");
  assert.equal(t.counts.unaccountedMinor.L, L(16));
});

test("recording that the handover duty does not apply never hides a gap", () => {
  const log = build(drained(true).concat([
    { at: "2026-03-06T08:00", e: { kind: "param", body: { id: "dutyApplies", value: "no", source: "operator determination" } } }
  ]));
  const t = O.trail(O.replay(log), "2026-03-12T09:00");
  assert.equal(t.dutyApplies, "no");
  assert.equal(t.counts.gaps, 1);
  assert.equal(t.counts.missingPickup, 1);
});

test("a complete pickup closes the lot; a name without a registration number does not", () => {
  const full = build(drained(true).concat([
    { at: "2026-03-06T10:00", e: { kind: "pickup", body: { discardSeqs: [5], aggregatorName: "Example Collectors", aggregatorRegNo: "REG-TEST-1", receiptNo: "RC-9", qtyMinor: L(16), unit: "L", assertedOn: "2026-03-06" } } }
  ]));
  const t = O.trail(O.replay(full), "2026-03-12T09:00");
  assert.equal(t.counts.gaps, 0);
  assert.equal(t.lots[0].status, "Pickup recorded");
  assert.equal(t.lots[0].aggregatorReg, "REG-TEST-1");
  /* the engine never emits a flag that would let a UI print "registered" */
  assert.equal(Object.keys(t.lots[0]).some((k) => /verified|registered/i.test(k)), false);

  const noReg = build(drained(true).concat([
    { at: "2026-03-06T10:00", e: { kind: "pickup", body: { discardSeqs: [5], aggregatorName: "Example Collectors", aggregatorRegNo: "", receiptNo: "", qtyMinor: L(16), unit: "L", assertedOn: "2026-03-06" } } }
  ]));
  const t2 = O.trail(O.replay(noReg), "2026-03-12T09:00");
  assert.equal(t2.counts.gaps, 2);
  assert.equal(t2.counts.missingReceipt, 1);
  assert.equal(t2.counts.missingRegistration, 1);
  assert.match(t2.gaps.map((g) => g.text).join(" "), /A name alone does not show/);
});

test("litres and kilograms are reported as a mismatch, never converted", () => {
  const log = build(drained(true).concat([
    { at: "2026-03-06T10:00", e: { kind: "pickup", body: { discardSeqs: [5], aggregatorName: "Example Collectors", aggregatorRegNo: "REG-TEST-1", receiptNo: "RC-9", qtyMinor: L(15), unit: "KG", assertedOn: "2026-03-06" } } }
  ]));
  const t = O.trail(O.replay(log), "2026-03-12T09:00");
  assert.equal(t.counts.unitMismatch, 1);
  assert.equal(t.counts.quantityMismatch, 0, "no quantity verdict is attempted across different units");
  assert.match(t.gaps[0].text, /does not convert litres to kilograms/);
});

test("oil that leaves the kitchen but not the receipt is reported as unaccounted", () => {
  const log = build(drained(true).concat([
    { at: "2026-03-06T10:00", e: { kind: "pickup", body: { discardSeqs: [5], aggregatorName: "Example Collectors", aggregatorRegNo: "REG-TEST-1", receiptNo: "RC-9", qtyMinor: L(12.5), unit: "L", assertedOn: "2026-03-06" } } }
  ]));
  const t = O.trail(O.replay(log), "2026-03-12T09:00");
  assert.equal(t.counts.quantityMismatch, 1);
  assert.match(t.gaps[0].text, /3\.500 L unaccounted for/);
  assert.equal(t.counts.unaccountedMinor.L, L(3.5));
  assert.equal(t.lots[0].status, "Pickup recorded — quantity mismatch");
});

test("a lot already on a receipt cannot be put on a second one", () => {
  const log = build(drained(true).concat([
    { at: "2026-03-06T10:00", e: { kind: "pickup", body: { discardSeqs: [5], aggregatorName: "A", aggregatorRegNo: "R", receiptNo: "1", qtyMinor: L(16), unit: "L", assertedOn: "2026-03-06" } } }
  ]));
  const again = O.append(log, { kind: "pickup", recordedAt: "2026-03-07T10:00", body: { discardSeqs: [5], aggregatorName: "B", aggregatorRegNo: "R2", receiptNo: "2", qtyMinor: L(16), unit: "L", assertedOn: "2026-03-07" } });
  assert.match(again.error, /already on pickup/);
  /* but a correction to that same pickup may re-link the lot */
  const fix = O.append(log, { kind: "pickup", recordedAt: "2026-03-07T10:00", supersedes: 6, body: { discardSeqs: [5], aggregatorName: "A", aggregatorRegNo: "R", receiptNo: "1-REV", qtyMinor: L(16), unit: "L", assertedOn: "2026-03-06" } });
  assert.equal(fix.error, null);
  assert.equal(O.trail(O.replay(fix.log), "2026-03-12T09:00").lots[0].receiptNo, "1-REV");
  assert.match(O.append(log, { kind: "pickup", recordedAt: "2026-03-07T10:00", body: { discardSeqs: [], aggregatorName: "A", qtyMinor: 1, unit: "L", assertedOn: "2026-03-06" } }).error, /which drained lot/);
  assert.match(O.append(log, { kind: "pickup", recordedAt: "2026-03-07T10:00", body: { discardSeqs: [2], aggregatorName: "A", qtyMinor: 1, unit: "L", assertedOn: "2026-03-06" } }).error, /not a recorded drain/);
});

test("a pickup dated before the drain is flagged", () => {
  const log = build(drained(true).concat([
    { at: "2026-03-06T10:00", e: { kind: "pickup", body: { discardSeqs: [5], aggregatorName: "A", aggregatorRegNo: "R", receiptNo: "1", qtyMinor: L(16), unit: "L", assertedOn: "2026-03-04" } } }
  ]));
  const t = O.trail(O.replay(log), "2026-03-12T09:00");
  assert.equal(t.counts.dateOrder, 1);
  assert.match(t.gaps[0].text, /before the oil was drained/);
});

/* =============================== oil-life report =============================== */

test("the oil-life report says NOT TESTED when a batch was never tested", () => {
  const log = build(confirmParams().concat([
    fryerA,
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-03T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: false, qtyMinor: L(2), unit: "L", assertedOn: "2026-03-03" } } },
    { at: "2026-03-06T18:00", e: { kind: "discard", body: { fryerId: "f1", qtyMinor: L(17), unit: "L", reason: "routine", assertedOn: "2026-03-06" } } },
    { at: "2026-03-06T19:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-06" } } },
    { at: "2026-03-07T09:00", e: { kind: "reading", body: { fryerId: "f1", tpmMinor: PCT(31), method: "meter", assertedAt: "2026-03-07T09:00" } } }
  ]));
  const r = O.oilLife(O.replay(log), "2026-03-08T09:00");
  const b = r.fryers[0].batches;
  assert.equal(b.length, 2);
  assert.equal(b[0].verdictKind, "untested");
  assert.match(b[0].verdict, /NOT TESTED/);
  assert.equal(b[0].topUpMinor, L(2));
  assert.equal(b[0].days, 4);
  assert.equal(b[0].pickedUp, false);
  assert.equal(b[1].verdictKind, "over");
  assert.equal(b[1].open, true);
  assert.match(b[1].verdict, /still in the fryer/);
  assert.equal(r.draft, false);
});

test("with no confirmed limit the oil-life report issues no verdict", () => {
  const log = build([
    fryerA,
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-02T09:00", e: { kind: "reading", body: { fryerId: "f1", tpmMinor: PCT(40), method: "meter", assertedAt: "2026-03-02T09:00" } } }
  ]);
  const r = O.oilLife(O.replay(log), "2026-03-03T09:00");
  assert.equal(r.draft, true);
  assert.equal(r.limitConfirmed, false);
  assert.equal(r.fryers[0].batches[0].verdictKind, "blocked");
  assert.match(r.fryers[0].batches[0].verdict, /limit is not confirmed/);
});

/* =============================== export =============================== */

test("the CSV carries the layout disclosure, the gap count and a DRAFT stamp when blocked", () => {
  const log = build([
    fryerA,
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f1", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-05T18:00", e: { kind: "discard", body: { fryerId: "f1", qtyMinor: L(16), unit: "L", reason: "routine", assertedOn: "2026-03-05" } } }
  ]);
  const csv = O.toCSV(O.replay(log), "2026-03-12T09:00");
  const lines = csv.split("\n");
  assert.match(lines[0], /^"?DRAFT — /);
  assert.match(csv, /not a prescribed FSSAI or RUCO form/);
  assert.match(csv, /does not verify that this collector is registered/);
  assert.match(csv, /Gaps in this trail: 1 \(1 lot\(s\) with no pickup record\)/);
  const head = lines.find((l) => l.indexOf("Lot ref (tool)") === 0 || l.indexOf('"Lot ref (tool)"') === 0);
  assert.ok(head, "the header row comes from Rules.DISPOSAL_REPORT.columns");
  assert.equal(head.split(",").length >= R.DISPOSAL_REPORT.columns.length, true);
  assert.match(csv, /16\.000,L/);
  assert.match(csv, /NO PICKUP RECORD/);
  /* commas inside a field are quoted, so the column count survives */
  const quoted = O.toCSV(O.replay(build([
    { at: "2026-03-01T08:00", e: { kind: "fryer", body: { id: "f9", label: "Fryer, big" } } },
    { at: "2026-03-02T08:00", e: { kind: "fill", body: { fryerId: "f9", fresh: true, qtyMinor: L(18), unit: "L", assertedOn: "2026-03-02" } } },
    { at: "2026-03-05T18:00", e: { kind: "discard", body: { fryerId: "f9", qtyMinor: L(16), unit: "L", reason: "routine", assertedOn: "2026-03-05" } } }
  ])), "2026-03-06T09:00");
  assert.match(quoted, /"Fryer, big"/);
});

/* =============================== guards on the shipped data file =============================== */

test("the shipped data file carries no figure for any statutory parameter", () => {
  for (const p of R.PARAMS) {
    assert.equal(Object.prototype.hasOwnProperty.call(p, "value"), false, p.id + " must ship without a value");
    assert.ok(p.lookFor && p.lookFor.length > 20, p.id + " must say what to look for");
    assert.ok(p.instrument && p.instrument.length > 10, p.id + " must name where its figure comes from");
  }
  const blank = O.replay([]);
  for (const p of R.PARAMS) assert.equal(blank.params[p.id].value, null);
  assert.equal(O.paramsReady(blank).ready, false);
  assert.equal(O.isDraft(blank), true);
  /* no percentage is written into the data file at all */
  const text = JSON.stringify(R.PARAMS) + JSON.stringify(R.DISPOSAL_REPORT);
  assert.equal(/\d+(\.\d+)?\s*%/.test(text), false, "the data file must not state a percentage");
  assert.match(R.INSTRUMENTS.tpm, /Food Safety and Standards Act, 2006/);
  assert.match(R.INSTRUMENTS.ruco, /Repurpose Used Cooking Oil/);
  assert.match(R.DISPOSAL_REPORT.disclosure, /this tool's own/i);
});
