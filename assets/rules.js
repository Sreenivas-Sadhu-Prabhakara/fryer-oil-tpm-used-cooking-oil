/* fryer-oil-tpm-used-cooking-oil — THE data file.
 *
 * Every parameter this tool compares against, every unit it accepts, and the ONE disposal-trail
 * report layout it can print live in this file. No figure is shipped. The frying-oil limit on
 * Total Polar Compounds and the size threshold that makes handover to a registered used-cooking-oil
 * aggregator mandatory are both real instruments — they are named below — but their numbers are NOT
 * stated here from recall. You load them from the current instrument, record the source and the
 * effective date, and confirm each one. Until then this tool refuses to issue a compliance verdict
 * (see oil.js: statusFor() returns "no-params" and every report is stamped DRAFT).
 *
 * Loaded as a browser global (window.Rules) and as a CommonJS module for node --test.
 */
(function (root) {
  "use strict";

  var DATA_VERSION = "rules-v1";

  /* The named instruments. Names only — no figure is asserted anywhere in this file. */
  var INSTRUMENTS = {
    tpm:
      "FSSAI's limit on Total Polar Compounds (TPC, also written TPM) in oil used for frying, made " +
      "under the Food Safety and Standards Act, 2006. Oil past that limit is not fit to fry in. The " +
      "limit figure is not shipped by this tool.",
    ruco:
      "RUCO (Repurpose Used Cooking Oil) — FSSAI's used-cooking-oil collection initiative, under " +
      "which food businesses above a stated size must hand spent oil to registered UCO aggregators / " +
      "collection agencies instead of returning it to the food chain. The size threshold, the " +
      "aggregator register and any rebate are not shipped by this tool."
  };

  /* Units. Litres and kilograms are NOT interchangeable: converting one to the other needs a
     declared density for that oil at that temperature, which this tool does not hold and will not
     guess. A drained lot measured in litres and a pickup receipt written in kilograms are reported
     as a unit mismatch — never silently reconciled. */
  var UNITS = {
    L: { id: "L", label: "litres (L)", short: "L", dp: 3 },
    KG: { id: "KG", label: "kilograms (kg)", short: "kg", dp: 3 }
  };
  var UNIT_IDS = ["L", "KG"];

  var TPM_DP = 2;   /* TPM percent, two decimal places, held as integer hundredths */
  var QTY_DP = 3;   /* quantities, three decimal places, held as integer thousandths */

  /* How oil was tested. Recorded as stated by the operator; this tool does not rank methods. */
  var METHODS = [
    { id: "strip", label: "Colour test strip" },
    { id: "meter", label: "Digital TPM meter" },
    { id: "lab", label: "Laboratory report" },
    { id: "other", label: "Other (write it in the note)" }
  ];

  var DISCARD_REASONS = [
    { id: "over-limit", label: "TPM at or above the limit" },
    { id: "routine", label: "Routine change" },
    { id: "sensory", label: "Smell / colour / foaming" },
    { id: "other", label: "Other (write it in the note)" }
  ];

  /* ---------------------------------------------------------------------------------------
     PARAMETERS — shipped with every figure blank.

     required:true means a compliance verdict is STRUCTURALLY BLOCKED until the figure is entered
     AND confirmed. "Confirmed" is the operator asserting they read it in the named instrument; this
     tool cannot check that, and says so.
     --------------------------------------------------------------------------------------- */
  var PARAMS = [
    {
      id: "tpmLimitPct",
      label: "Frying-oil limit on Total Polar Compounds",
      type: "percent",
      dp: TPM_DP,
      unitText: "% TPC",
      required: true,
      instrument: INSTRUMENTS.tpm,
      lookFor:
        "The maximum Total Polar Compounds permitted in oil used for frying, as a percentage, from " +
        "the FSSAI instrument in force on your date. Enter the figure, the instrument it comes from " +
        "and its effective date. This tool ships no figure and issues no verdict until you confirm one.",
      blocks: "Every fryer verdict and the oil-life report."
    },
    {
      id: "testIntervalHours",
      label: "Maximum hours between TPM tests",
      type: "integer",
      dp: 0,
      unitText: "hours",
      required: true,
      instrument:
        "Your own frying-oil monitoring practice, or a testing frequency set for your kind of " +
        "business by FSSAI or your food-safety supervisor's plan — check current rules.",
      lookFor:
        "How old a TPM reading may be before this tool stops treating it as describing the oil in " +
        "the fryer now. With no figure confirmed, a reading has no shelf life and no fryer can be " +
        "called tested.",
      blocks: "Every fryer verdict: without it, a reading cannot be called current."
    },
    {
      id: "aggregatorThreshold",
      label: "Size threshold for mandatory handover to a registered aggregator",
      type: "text",
      required: false,
      instrument: INSTRUMENTS.ruco,
      lookFor:
        "The quantity (and the period it is measured over) above which your business must hand used " +
        "cooking oil to a registered UCO aggregator. Write it exactly as the instrument states it. " +
        "This tool does not decide whether you are above it — see the next parameter.",
      blocks: "Nothing is computed from this: it is recorded for your file."
    },
    {
      id: "dutyApplies",
      label: "Does the aggregator-handover duty apply to you?",
      type: "enum",
      options: [
        { id: "undetermined", label: "Not determined" },
        { id: "yes", label: "Yes — we are above the threshold" },
        { id: "no", label: "No — we are below the threshold" }
      ],
      required: false,
      instrument: INSTRUMENTS.ruco,
      lookFor:
        "Your own recorded determination against the threshold above. This tool cannot work it out " +
        "for you. Whatever you record here, gaps in the disposal trail are still counted and shown — " +
        "recording \"no\" does not hide them.",
      blocks: "Nothing. It only changes how the gap list is captioned."
    },
    {
      id: "qtyTolerance",
      label: "Allowed difference between oil drained and oil picked up",
      type: "quantity",
      dp: QTY_DP,
      unitText: "same unit as the lot",
      required: false,
      instrument: "Your own policy. Not a statutory figure.",
      lookFor:
        "Leave it blank (or zero) and any difference at all between the quantity you drained and the " +
        "quantity on the pickup receipt is reported. Spent oil that leaves the kitchen but does not " +
        "appear on a receipt is the finding this trail exists to surface.",
      blocks: "Nothing. It only widens what counts as a quantity mismatch."
    },
    {
      id: "rebateNote",
      label: "Rebate / price paid for used oil, and its condition",
      type: "text",
      required: false,
      instrument: INSTRUMENTS.ruco,
      lookFor:
        "Whatever your aggregator's contract or the scheme states. This tool computes no rebate and " +
        "asserts no rate: it only keeps your note beside the trail.",
      blocks: "Nothing is computed from this."
    }
  ];

  /* ---------------------------------------------------------------------------------------
     DISPOSAL-TRAIL REPORT LAYOUT — THIS TOOL'S OWN WORKING LAYOUT.

     No prescribed RUCO return, register or receipt format is reproduced here: this tool's author
     could not source one. The columns below were chosen by this tool to make the trail auditable,
     and they are the ONLY place the layout is defined — oil.js builds the CSV from this list. Check
     it against whatever your licensing authority or aggregator actually asks for before you file or
     hand it over. Do not present it as a prescribed format.
     --------------------------------------------------------------------------------------- */
  var DISPOSAL_REPORT = {
    id: "uco-disposal-trail-v1",
    title: "Used-cooking-oil disposal trail (this tool's own working layout)",
    disclosure:
      "This layout is this tool's own. It is not a prescribed FSSAI or RUCO form, and no field order, " +
      "code or column name here is taken from a published format. Check it against the current " +
      "prescribed form before filing.",
    columns: [
      { key: "lot", head: "Lot ref (tool)" },
      { key: "fryer", head: "Fryer" },
      { key: "drainedOn", head: "Drained on (stated)" },
      { key: "drainedQty", head: "Quantity drained" },
      { key: "drainedUnit", head: "Unit" },
      { key: "drainRecordedAt", head: "Drain recorded at (tool clock)" },
      { key: "pickupOn", head: "Picked up on (stated)" },
      { key: "pickupQty", head: "Quantity picked up" },
      { key: "pickupUnit", head: "Unit" },
      { key: "pickupRecordedAt", head: "Pickup recorded at (tool clock)" },
      { key: "aggregator", head: "Aggregator name (as stated)" },
      { key: "aggregatorReg", head: "Aggregator registration no. (as stated, UNVERIFIED)" },
      { key: "receipt", head: "Receipt / consignment no." },
      { key: "status", head: "Trail status" },
      { key: "finding", head: "Finding" }
    ]
  };

  /* The tool never marks an aggregator as registered. It holds a name and a number the operator
     typed, nothing more. This string is rendered beside every aggregator in the UI and the export. */
  var AGGREGATOR_DISCLAIMER =
    "Recorded as stated by the operator. This tool cannot check any aggregator register and does not " +
    "verify that this collector is registered.";

  var api = {
    DATA_VERSION: DATA_VERSION,
    INSTRUMENTS: INSTRUMENTS,
    UNITS: UNITS,
    UNIT_IDS: UNIT_IDS,
    TPM_DP: TPM_DP,
    QTY_DP: QTY_DP,
    METHODS: METHODS,
    DISCARD_REASONS: DISCARD_REASONS,
    PARAMS: PARAMS,
    DISPOSAL_REPORT: DISPOSAL_REPORT,
    AGGREGATOR_DISCLAIMER: AGGREGATOR_DISCLAIMER
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.Rules = api;
})(typeof self !== "undefined" ? self : this);
