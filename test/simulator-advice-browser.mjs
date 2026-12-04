// The current recommendation UI is the chart order desk. Preserve this existing
// entry point while testing its read-only ideas, confirmation, currency and RBAC.
if(process.env.ADVICE_BROWSER)process.env.ORDERS_BROWSER=process.env.ADVICE_BROWSER;
await import('./paper-orders-browser.mjs');
