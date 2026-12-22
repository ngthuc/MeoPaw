import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from './server.js';
import { expandHome } from './util.js';

const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));

const HELP = `MeoPaw ${pkg.version} - Meow Personal Agent Workstation

Cách dùng:
  npx @ngthuc/meopaw@latest [tùy chọn]

Tùy chọn:
  --port <số>          Cổng ưu tiên (mặc định 7777, tự tăng nếu bận)
  --cwd <thư mục>      Thư mục làm việc mặc định cho agent mới (mặc định: thư mục hiện tại)
  --data <thư mục>     Nơi lưu dữ liệu (mặc định: ~/.meopaw, hoặc biến MEOPAW_HOME)
  --concurrency <số>   Số task chạy đồng thời tối đa (mặc định 2)
  --max-turns <số>     Giới hạn số lượt gọi công cụ cho mỗi yêu cầu
  --user-settings      Nạp thêm cài đặt, skill và hook cá nhân trong ~/.claude
  --no-open            Không tự mở trình duyệt
  --mock               Chạy chế độ mô phỏng, không gọi Claude
  -v, --version        In phiên bản
  -h, --help           Hiện trợ giúp

MeoPaw chỉ nghe ở 127.0.0.1, không có telemetry và không gửi dữ liệu đi đâu.
Xác thực do Claude Code trên máy bạn đảm nhận (đăng nhập bằng "claude login").`;

export function parseArgs(argv) {
  const o = { port: 7777, cwd: process.cwd(), dataDir: process.env.MEOPAW_HOME || path.join(os.homedir(), '.meopaw'), open: true, mock: false, userSettings: false, concurrency: 2, maxTurns: 0 };
  const need = (i, flag) => { if (i + 1 >= argv.length) throw new Error(`Thiếu giá trị cho ${flag}`); return argv[i + 1]; };
  const num = (v, flag, min) => { const n = Number(v); if (!Number.isInteger(n) || n < min) throw new Error(`${flag} cần là số nguyên từ ${min}`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '-v' || a === '--version') o.version = true;
    else if (a === '--port') o.port = num(need(i++, a), a, 0);
    else if (a === '--cwd') o.cwd = path.resolve(expandHome(need(i++, a)));
    else if (a === '--data') o.dataDir = path.resolve(expandHome(need(i++, a)));
    else if (a === '--concurrency') o.concurrency = num(need(i++, a), a, 1);
    else if (a === '--max-turns') o.maxTurns = num(need(i++, a), a, 1);
    else if (a === '--no-open') o.open = false;
    else if (a === '--mock') o.mock = true;
    else if (a === '--user-settings') o.userSettings = true;
    else throw new Error(`Tùy chọn không hợp lệ: ${a}`);
  }
  return o;
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { const c = spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }); c.on('error', () => {}); c.unref(); } catch { /* no browser */ }
}

export async function main(argv) {
  let o;
  try { o = parseArgs(argv); } catch (e) { console.error(`Lỗi: ${e.message}\n\n${HELP}`); return 2; }
  if (o.help) { console.log(HELP); return 0; }
  if (o.version) { console.log(pkg.version); return 0; }
  if (!fs.existsSync(o.cwd) || !fs.statSync(o.cwd).isDirectory()) { console.error(`Lỗi: thư mục không tồn tại: ${o.cwd}`); return 2; }
  o.version = pkg.version;
  fs.mkdirSync(o.dataDir, { recursive: true });

  const srv = await createApp(o);
  await srv.listen(o.port);
  const url = srv.url();
  console.log(`\nMeoPaw ${pkg.version}${o.mock ? ' (chế độ mô phỏng)' : ''}`);
  console.log(`  Giao diện : ${url}`);
  console.log(`  Dữ liệu   : ${o.dataDir}`);
  console.log(`  Thư mục   : ${o.cwd}`);
  console.log('  Mạng      : chỉ nghe 127.0.0.1, không telemetry');
  if (!o.mock && process.env.ANTHROPIC_API_KEY) console.log('  Lưu ý     : ANTHROPIC_API_KEY đang được đặt, yêu cầu có thể bị tính phí theo API thay vì gói đăng ký.');
  if (!o.mock) console.log('  Đăng nhập : dùng phiên "claude login" trên máy này. Nếu thấy lỗi xác thực, hãy đăng nhập Claude Code rồi chạy lại.');
  console.log('  Dừng      : Ctrl+C\n');
  if (o.open) openBrowser(url);

  await new Promise((resolve) => {
    const stop = async () => { console.log('\nĐang dừng…'); try { await srv.close(); } catch { /* already closed */ } resolve(); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}
