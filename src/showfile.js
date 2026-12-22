import fs from 'node:fs';
import path from 'node:path';
import { expandHome, within, clip } from './util.js';

export class ShowError extends Error {}

/**
 * Resolves a path an agent wants to show to the user. The file must exist, be a regular file and,
 * once symlinks are followed, sit inside one of the folders the agent was given. `roots` is the
 * list from rootsFor(); reading is allowed in read-only folders too.
 */
export function resolveShown({ roots, cwd, raw }) {
  const text = String(raw ?? '').trim();
  if (!text || text.includes('\0')) throw new ShowError('Thiếu đường dẫn tệp.');
  const target = path.resolve(cwd, expandHome(text));
  let real, st;
  try { real = fs.realpathSync(target); st = fs.statSync(real); } catch { throw new ShowError(`Không thấy tệp ${target}.`); }
  if (!st.isFile()) throw new ShowError('Đường dẫn này không phải một tệp.');
  const inside = roots.some((r) => { try { return within(fs.realpathSync(r.path), real); } catch { return false; } });
  if (!inside) throw new ShowError(`Tệp ${real} nằm ngoài các thư mục được cấp. Thêm thư mục này trong tab Thư mục nếu muốn cho phép.`);
  return { file: real, name: path.basename(real), size: st.size };
}

/** Posts a card with an open button to the room. The page serves the file through /api/shown/... */
export function showFile({ store, roots, cwd, agent, room, raw, note }) {
  const r = resolveShown({ roots, cwd, raw });
  const msg = store.post(room, { role: 'file', who: agent, text: clip(String(note || ''), 300), files: [{ name: r.name, size: r.size, path: r.file }] });
  return { ...r, msg };
}
