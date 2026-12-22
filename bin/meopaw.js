#!/usr/bin/env node
import { main } from '../src/cli.js';

const [major] = process.versions.node.split('.').map(Number);
if (major < 20) {
  console.error(`MeoPaw cần Node.js 20 trở lên (đang dùng ${process.versions.node}).`);
  process.exit(1);
}
main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e?.stack || e); process.exit(1); });
