# Paper-trading advisor

`POST /api/simulator/advice?asset=gold|usd` is read-only. It requires both the
asset's `simulator.read` and `forecast.read`; `simulator.trade` remains necessary
to preview or execute a paper order. No role grants are added. The request accepts
only `productId`, `unit`, `quantity` (decimal string), `all` and `targetDate`.
It cannot accept a user, rate, forecast, coefficient, fee, timestamp or wallet ID.

The service selects the latest already-published global issue in the active
snapshot through the existing forecast archive fences. An absent, future-dated,
expired or unavailable issue yields no recommendation. A market quote must pass
the exact execution freshness checks. No request fits a model or creates a quote,
order, lot or balance entry.

For the selected fine-gold quantity (or USD quantity), let `B` be today's exact
buy cash cost, `S` today's exact net sale proceeds and `F(p)` the net proceeds of
selling at future spot `p`. All use the ledger's BigInt currency arithmetic,
current wallet fee and per-side spread. Gold money is USD cents; dollar money is
whole IRR. There is no conversion or combined P&L between the two wallets.

- Hypothetical new-buy net P&L is `F(p) - B`, including entry and exit costs.
- Holding's prospective advantage over selling now is `F(p) - S`.
- Realized P&L if sold now is `S - FIFO cost basis`, displayed separately.
- Exact buy break-even is the lowest spot (at six decimal places) where
  `F(p) >= B`, found by monotone integer search using actual rounding.

The central price and the published historical q10/q90 price scenarios are
evaluated separately. Bounds require at least 30 prior calibration errors, valid
positive prices and lower < upper. A biased interval need not enclose the central
point; decisions also require the central scenario to satisfy the gate.

Policy `historical_band_cost_gate_v1`, in priority order:

1. If inventory covers the selected quantity and both central and upper future
   net proceeds are below `S`, suggest considering a paper sale.
2. If cash covers `B`, this is not a sell-all selection, and both central and
   lower future proceeds exceed `B`, suggest considering a paper buy.
3. If inventory covers the quantity and both central and lower future net
   proceeds exceed `S`, suggest considering holding.
4. Otherwise wait, with the exact cash/inventory/ambiguity reason. Missing
   intervals are `partial`; missing fresh inputs are `unavailable`. Missing
   values are never zero-filled. Short selling is not offered.

This is an explicit simulator policy, not an empirically validated trading
strategy or portfolio optimizer. Future cash interest is assumed zero. Historical
quantiles are scenarios, not a probability of profit or a guaranteed loss bound.
No success percentage is invented and no trade executes automatically.

The UI recalculates on changed inputs, wallet/quote refresh or a new issue. Old
responses are aborted/ignored and expired inputs cannot retain an actionable
recommendation. An order preview freezes the exact issue and advice alongside
the quote; permission revocation redacts advice together with forecasts.

Method references (checked 2026-12-03):

- [SEC Investor.gov: how fees affect returns](https://www.investor.gov/introduction-investing/general-resources/news-alerts/alerts-bulletins/investor-bulletins/updated).
- [NIST: prediction intervals and future observations](https://itl.nist.gov/div898/handbook/pmd/section1/pmd132.htm).

These references explain costs and uncertainty; they do not endorse the trading
policy or establish its predictive accuracy. Unit tests cover exact cents/rials,
purity, FIFO distinctions, missing inputs, access, no mutations and frozen advice.
