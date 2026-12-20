// Test process only. No live SMS token, outbound connection, or test route.
const {writeFileSync} = require('node:fs');
const {join} = require('node:path');
if (process.env.NODE_ENV !== 'test' || process.env.CHART_SMS_TOKEN || process.env.HOST !== '127.0.0.1')
  throw Error('NOT_AN_ISOLATED_PREVIEW');
const {HamsafarSms} = require('../dist/sms');
Object.defineProperty(HamsafarSms.prototype, 'ready', {
  get() {
    return true;
  },
});
HamsafarSms.prototype.send = async function (_phone, message) {
  const code = message.match(/\b\d{6}\b/)?.[0];
  if (!code) throw Error('UNEXPECTED_TEST_MESSAGE');
  writeFileSync(join(process.env.STORAGE_DIR, 'preview-code'), code, {mode: 0o600});
  return 'accepted';
};
require('../dist/main').bootstrap();
