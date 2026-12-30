# First run: five setup questions

Ask them in one short message, with each default in brackets. "Defaults" is a fine answer, and
everything stays editable in Settings later. Turn the answers into plain numbers (rupees, percent).

1. **Monthly investing:** the least, the most and a usual amount a month. [₹20,000 / ₹50,000 /
   ₹35,000]
2. **Return floor and horizon:** hide funds projected to earn less than this a year, judged over 1,
   2 or 5 years. [5% over 5 years]
3. **Tax:** their income-tax slab (0, 5, 10, 15, 20, 25 or 30%), or their yearly income and age
   (below 60, 60–79, 80+) so the app can work it out. [30%]
4. **Yearly tax-free goal:** long-term gains to book each financial year without tax. Equity
   long-term gains up to ₹1.25 lakh a year are tax-free under current rules. [₹1,20,000]
5. **Risk profile:** aggressive, growth with guardrails, or balanced. [growth with guardrails]

Check the answers make sense before saving: the least ≤ the usual ≤ the most. The app keeps only the
settings it knows and quietly replaces an invalid choice with its default, but it doesn't check
ranges.

## Every call to the app
- Use the port it runs on (4321 unless `PORT` is set). The app answers only on 127.0.0.1.
- Every change needs the `x-mf: 1` header.
- Write request bodies to a temporary JSON file and give curl its **full path** after the `@`. A bare
  file name only works from inside that folder.
- In Windows PowerShell, type `curl.exe`, because `curl` there is a different command. In Git Bash,
  macOS or Linux, `curl` is fine.

## Income and age instead of a slab
The app applies its built-in tax rules and picks the cheaper of the new and old regimes. Age bands
are 0 = below 60, 1 = 60–79, 2 = 80+. Write `{"mode":"income","income":900000,"ageBand":0}` to a temp
file, then:

```
curl -s -X POST http://127.0.0.1:4321/api/tax/profile -H "x-mf: 1" -H "Content-Type: application/json" --data @/full/path/mf-tax.json
```

Use `slabPct` from the reply, and tell them the regime and slab it chose. If `effectivePct` is 0,
their income tax is nil after the rebate. The app still applies the slab to extra income such as FD
interest and short-term gains on non-equity funds, which is a cautious estimate. Simulate can work
from income and age directly for exact figures.

## Save through the settings API
Write the answers to a temp JSON file, for example:

```json
{
  "monthly": { "min": 20000, "max": 50000, "default": 35000 },
  "floorPct": 5,
  "defaultHorizon": 5,
  "tax": { "slabPct": 30 },
  "goal": { "annualTaxFreeTarget": 120000 },
  "riskProfile": "growth_guardrails"
}
```

- `defaultHorizon` is 1, 2 or 5.
- `riskProfile` is `aggressive`, `growth_guardrails` or `balanced`.
- Only the keys you send change.

```
curl -s -X PUT http://127.0.0.1:4321/api/settings -H "x-mf: 1" -H "Content-Type: application/json" --data @/full/path/mf-setup.json
```

In PowerShell, quote the data argument: `--data "@C:\full\path\mf-setup.json"`.

The reply is the full settings. Confirm the five values back in one line, then delete the temp files.

## When to save
`npm run status` shows the sync's phase. Save while it's still downloading (the `catalog`, `history`
and `gaps` phases), or once it's idle. If it's in its last phase, `metrics` ("Computing returns &
projections"), wait the few seconds until it's idle and save then. The rankings are recomputed with
the new floor either way: by the sync's last phase, or straight after a save while nothing else is
running.
