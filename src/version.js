import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The published version is written into package.json by the release workflow
// (taken from the git tag), so everything reads it from there.
const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
export const VERSION = pkg.version;
