// Node 20's test runner does not expand globs ("test/*.test.js"), Node 22 does. List the files ourselves.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'test');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join('test', f));
if (!files.length) { console.error('Không tìm thấy tệp test nào'); process.exit(1); }
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', cwd: path.join(dir, '..') });
process.exit(r.status ?? 1);
