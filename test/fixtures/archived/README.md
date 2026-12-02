# Archived public source fixtures

Copied byte-for-byte from the original gold-model V20 research archive.
These responses are test inputs, not live-source replacements.

- `cot-gold.json`: https://publicreporting.cftc.gov/resource/6dca-aqww.json
  SHA-256: `018850b3b0161e9dd958066781afbdec1e52f4e88edbafe23c0b7568f115e6e4`
- `CPIAUCNS-initial-release.zip`: https://alfred.stlouisfed.org/series/downloaddata?seid=CPIAUCNS
  SHA-256: `e9f2b2f98ae7d366b993448006de39ca31ce2c6ffc0bf47384b0273effbbbda3`
- `MTSDS133FMS.csv`: https://fred.stlouisfed.org/graph/fredgraph.csv?id=MTSDS133FMS
  SHA-256: `a327ece73e0d7d6a509577308d8d94801a51af82acf61d21b81d45a305c37f56`
- `MTSR133FMS.csv`: https://fred.stlouisfed.org/graph/fredgraph.csv?id=MTSR133FMS
  SHA-256: `292bab937e473f941ff1c226f3fed24a6d11c40637f611f2457da285318c302a`

## V22 public responses

Retrieved on 2026-12-02 and retained byte-for-byte for normalization tests.
The derived operational OHLC/CPI seed has its provenance in `seed/v22-inputs.json`.

- `CPIAUCNS-revised-v22.csv`: https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCNS&cosd=1995-01-01&coed=2026-12-02
  SHA-256: `528389b71727f97e9ecc5604fa7a32775ff762b4dbd29a2fa7f6ba747de3c09c`

- `gold-ohlc-v22.json`: https://api.tgju.org/v1/market/indicator/summary-table-data/ons?lang=fa&order_col=timestamp&order_dir=desc&start=0&length=400
  SHA-256: `f6b1a9f94464602b946d2621781204292fd2bcc74705bbffd3fded91e996cff7`
