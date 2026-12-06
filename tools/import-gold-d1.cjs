'use strict';

const {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} = require('node:fs');
const {randomUUID} = require('node:crypto');
const path = require('node:path');
const {FILE, build} = require('../engine/gold-d1-archive.cjs');
const {CANDIDATE} = require('../engine/gold-d1.cjs');

function main() {
 const [input, output, ...rest] = process.argv.slice(2);
 if (!input || !output || rest.length) throw Error('Usage: node tools/import-gold-d1.cjs INPUT.json OUTPUT_DIRECTORY');
 const archive = build(JSON.parse(readFileSync(input, 'utf8')));
 const target = path.resolve(output, FILE);
 const temporary = target + '.' + randomUUID() + '.tmp';
 mkdirSync(path.dirname(target), {recursive: true});
 try {
  writeFileSync(temporary, JSON.stringify(archive), {flag: 'wx', mode: 0o600});
  renameSync(temporary, target);
 } finally {
  rmSync(temporary, {force: true});
 }
 const adjusted = archive.records.filter(row => row.appliedModel === CANDIDATE);
 console.log(JSON.stringify({
  asOfDate: archive.asOfDate,
  observations: archive.prices.length,
  predictions: archive.records.length,
  adjusted: adjusted.length,
 }));
}

try {
 main();
} catch (error) {
 console.error(error.message);
 process.exitCode = 1;
}
