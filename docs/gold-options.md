# Iranian gold-fund options

The `/gold-options` section is limited to European-style options on Iranian gold ETF **units**. It is an analysis tool with manual contract inputs, not an order terminal or a live option chain. The user must verify style, size, expiry and costs against the actual IME notice and broker. Do not apply it to options on futures. The IME site was unavailable from the research environment; this release does not claim verification of the currently listed contracts.

## Pricing and risk

`engine/gold-options.cjs` uses dividend-adjusted Black–Scholes–Merton for theoretical value and local sensitivities. The OIC describes the model's inputs, its European assumptions, and the fact that market forces determine actual premiums: https://www.optionseducation.org/advancedconcepts/black-scholes-formula and https://www.optionseducation.org/advancedconcepts/volatility-the-greeks . No pricing model is described as the most accurate or a guaranteed trading signal.

Implied volatility is solved by bisection within 0..500% annual volatility after discounted no-arbitrage bound checks. Expired and out-of-bound prices return an unavailable state. Time is calendar days / 365. Rate and continuous distribution yield are continuously compounded annual decimal inputs; volatility is an annual decimal input. Vega and rho are per one percentage point; theta is per calendar day. Delta/gamma and monetary Greeks retain raw precision in JSON exports.

All prices are IRR per fund unit. Position quantity is explicit units per contract times contract count; no default size is assumed. The October 2024 IME announcement for Javaher specified 10 units, illustrating why a universal 1,000-unit multiplier is incorrect: https://www.imereport.ir/news/90839/راه-اندازی-نخستین-قرارداد-اختیار-معامله-صندوق-طلای-مبتنی-بر-شمش . It is a historical example, not a current contract setting. The official board is https://www.ime.co.ir/optionboard.html .

Portfolio expiry P&L sums up to four same-underlying, same-expiry option legs, subtracting the supplied all-in round-trip fees/slippage once. Break-even roots and bounded/unbounded tails are calculated at strike knots and the exact asymptotic slope. Margin and exercise procedures are not inferred. Bid/ask spread, volume and open interest are optional manual inputs; absent data is unavailable, not zero.

## Equivalent 18K gold price

Option premium alone cannot determine a physical gold price. The calculator maps each fund-unit break-even price using `current 18K IRR/gram * break-even fund IRR/unit / current fund IRR/unit`. This is a fixed-ratio scenario. Fund gold exposure, cash allocation, tracking and NAV premium must remain unchanged for the scenario to hold. The result is neither an independent gold-market forecast nor physical delivery entitlement. This is separate from Iran Gold V1's international-ounce/FX parity formula.

## Fund-flow charts

`gold_fund_flow_iran` and `gold_fund_flow_global` are separately registered chart resources with independent read/export/drawing permissions. Existing custom roles receive no grants automatically. `gold_options.read` separately controls the analytical section and server calculation endpoint.

Iranian metrics retain the supplied billion-toman unit. Retail secondary-market cash flow and primary creation/redemption cash flow remain distinct. The packaged public Fundbase/BourseEye archive was collected on 2026-11-26. Observations before each documented inception are excluded. Funds with inception before 2017, and unknown inceptions, are excluded from aggregates because historical conversion to gold is unverified. Each aggregate date includes covered fund IDs/counts. This is a partial current-cohort history, not a reconstruction of all historical market membership.

The global monetary chart contains ten public WGC monthly net flow figures for January–October 2026, preserving the reports' rounded precision and exact source URLs. Full historical monetary workbook access requires sign-in; it was not obtained or bypassed. A separate quarterly **tonnage** metric uses the existing 2010–2026 WGC research archive and is not labelled monetary flow. AUM/holding changes are not substituted for cash flow. WGC methodology and update frequency: https://www.gold.org/goldhub/data/gold-etfs-holdings-and-flows . The WGC aggregate is its global product universe; exclusion of any Iranian products cannot be independently established from the public summaries.

All missing periods, pre-inception dates and native monthly/quarterly observation frequencies remain explicit. No synthetic daily fund flows or pre-2000 fund history is generated.
