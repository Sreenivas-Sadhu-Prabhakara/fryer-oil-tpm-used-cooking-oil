# Fryer-oil TPM & used-cooking-oil (RUCO) log

A free, offline, single-page tool for frying kitchens: record each fryer's oil, its **TPM / TPC
test readings** against the frying-oil limit **you confirm**, and every **used-oil pickup**, so the
kitchen can show which oil was changed when it crossed the limit and where the spent oil went.
Part of the **Open MSME** family of free tools for micro and small businesses in India and the
Philippines.

**Live tool:** <https://sreenivas-sadhu-prabhakara.github.io/fryer-oil-tpm-used-cooking-oil/>

## What it does

- **A fryer board that refuses to call “untested” a pass.** A fresh fill opens an oil batch,
  top-ups go into it, draining closes it. A reading belongs to the batch that was in the fryer
  when it was taken, so last week's good reading never clears today's oil. Each fryer lands in
  exactly one state: **CHANGE THE OIL NOW** (an actual reading at or above your confirmed limit),
  **UNKNOWN — never tested** (no reading for the oil now in it), **UNKNOWN — test overdue** (the
  last reading is older than your confirmed test interval), **Within limit**, **No oil batch open**,
  or **BLOCKED** while the limit is unconfirmed. Untested fryers are counted in their own column and
  carry the same weight as a fryer over the limit.
- **Every verdict names its evidence.** The reading, the time it was taken, the limit, the
  instrument you recorded it from, its effective date, and the fact that *you* confirmed the figure
  and not the tool.
- **A disposal trail whose gaps are the finding.** Every drain creates a lot. A lot with no pickup
  record against it leads the trail as a counted gap, with the quantity reported as unaccounted-for
  oil. The trail also flags a receipt with no number, a collector with no registration number
  recorded, a pickup dated before the drain, a receipt in kilograms against a drain in litres, and
  any shortfall between what was drained and what the receipt says.
- **An auditable oil-life report.** Per fryer, per batch: when it was filled, fresh and top-up
  quantities, days in service, how many readings, the peak TPM, when it was drained, whether a
  pickup exists, and a verdict — including a plain **NOT TESTED** where a batch was never tested.
- **An append-only log.** No edit, no delete, no back-dating. A correction is a new entry quoting
  the one it supersedes; both stay visible. Fryer master data **and** the parameters are entries in
  the same log, so changing a limit or a commissioning date later leaves the same trace as recording
  a drain. Totals are replayed from the entries; none is stored.
- **A CSV of the trail** in this tool's own working layout (see below), stamped DRAFT until the
  required parameters are confirmed.

## Who it's for

QSRs, snack and namkeen fryers, sweet shops, caterers and any high-volume frying kitchen that has
to show an inspector when oil was changed and where the used oil went — and the food-safety
supervisor who has to sign that record.

## The named rules it points at

| Instrument | What it is | What this tool does with it |
|---|---|---|
| **FSSAI limit on Total Polar Compounds (TPC/TPM) in frying oil**, under the **Food Safety and Standards Act, 2006** | Oil past that limit is not fit to fry in | Named as the instrument. **The figure is not shipped.** You enter it, record where you read it and its effective date, and confirm it. Until then no fryer gets a verdict. |
| **RUCO — Repurpose Used Cooking Oil** (FSSAI's used-cooking-oil collection initiative) | Food businesses above a stated size hand spent oil to registered UCO aggregators instead of letting it back into the food chain | Named as the instrument. **The size threshold is not shipped**, and the tool does not decide whether the duty applies to you: you record the threshold as the instrument states it and your own determination against it. Gaps in the trail are counted either way. |
| Your own TPM testing frequency | How old a reading may be before it stops describing the oil in the fryer | A required, user-entered parameter. Without it, no reading can be called current. |
| Any rebate or price paid for used oil | A matter for your aggregator's contract or the scheme | Recorded as a note. **No rate, no condition and no rebate amount is computed or asserted.** |

No section number, notification number, form number, rate, percentage, threshold or penalty is
stated anywhere in this tool. Every figure is yours to enter, source and confirm — the parameters
ship blank on purpose, because an authoritative-looking wrong limit is far worse than an empty field.

## Install and run

It is a static page: no build step, no dependencies, no network calls.

```sh
git clone https://github.com/Sreenivas-Sadhu-Prabhakara/fryer-oil-tpm-used-cooking-oil.git
cd fryer-oil-tpm-used-cooking-oil
python3 -m http.server 20620
```

Then open <http://127.0.0.1:20620/>. You can also just open `index.html`, or use the hosted copy
above — it is the same files.

Run the tests (Node 18+, no dependencies):

```sh
node --test
```

The tests cover the exact-decimal arithmetic, the append-only rules, the parameter block, every
fryer status including the ones that must never read as a pass, the trail findings and the CSV.

## Where the data lives

Everything stays in **this browser's local storage on this device**, under the key
`omsme-fryer-oil-uco/v1`. Nothing is sent anywhere — the page makes no network calls at all, and its
Content-Security-Policy allows none. Anyone who can use this browser profile can read and edit that
data directly with developer tools. It does **not** sync: another phone, another laptop or another
browser shows a different, empty log. Clearing site data erases it, so take the JSON backup from the
Log tab. A restore is refused unless the log here is empty, so a backup can never overwrite entries
you have already recorded.

## Scope and accuracy — what it does NOT do

- **It cannot verify an aggregator.** Recording a collector's name and registration number is not
  verification. The tool has no access to any register, and never renders or exports a collector as
  registered — only as “as stated, unverified”. Check the registration with your licensing authority
  or the collector's own certificate.
- **It makes no one compliant.** The verdicts are arithmetic against figures you entered and
  confirmed yourself. Nothing here is a determination, a certificate or an eligibility finding, and
  the tool will not tell you whether the handover duty applies to your business.
- **The CSV layout is this tool's own.** No prescribed RUCO return, register or receipt format is
  reproduced here: the author could not source one. The columns were chosen to make the trail
  auditable and are defined in a single file, `assets/rules.js`. **Check them against whatever your
  licensing authority or aggregator actually asks for before you file or hand anything over.**
- **It is append-only, not tamper-evident.** There is no edit or delete path in the interface and no
  stored running totals, but the log sits in browser storage that a determined person can edit. No
  hash chain is computed and no tamper-evidence is claimed. If you need a record that can be shown
  to be unaltered, print or export it regularly and keep the paper.
- **It does not convert litres to kilograms.** That needs a declared density for that oil at that
  temperature, which this tool does not hold and will not guess. A drain in litres receipted in
  kilograms is reported as a mismatch, not reconciled. Quantities are exact decimals to three places
  with the unit always beside them — never binary floats.
- **It only knows what you record.** An empty trail is not a clean trail, and a fryer nobody entered
  is not a fryer in good standing. The tool says so where it would otherwise look like “all clear”.
- **It is not legal or food-safety advice.** Confirm the current FSSAI frying-oil limit, your testing
  frequency and your RUCO obligations with your licensing authority or food-safety supervisor.

## Related Open MSME tools

- [FSSAI licence tier & display kit](https://sreenivas-sadhu-prabhakara.github.io/fssai-licence-tier-display-kit/) — which licence tier you fall in, and the board you must display
- [FSSAI annual return D1/D2 filer](https://sreenivas-sadhu-prabhakara.github.io/fssai-annual-return-d1-d2-filer/) — the yearly return worksheet
- [Mithai tray date & festival production](https://sreenivas-sadhu-prabhakara.github.io/mithai-tray-date-festival-production/) — shelf-life dates and festival production planning
- [All Open MSME tools](https://sreenivas-sadhu-prabhakara.github.io/openmsme/)

MIT licensed.
