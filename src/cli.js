import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from './server.js';
import { expandHome } from './util.js';
import { defaultClaudeDir } from './claude-local.js';
import { HOOK_EVENTS, RELAY_FILE, buildHooks, hooksInstalled, hooksKind, hooksPorts, installHooks, syncHooks, loadHookToken, uninstallHooks } from './hooks.js';

// The port the page is served on unless --port says otherwise; the next free one is used if it is busy.
export const DEFAULT_PORT = 9898;

const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));

const HELP = `MeoPaw ${pkg.version} - Meow Personal Agent Workstation

Cách dùng:
  npx @ngthuc/meopaw@latest [tùy chọn]
  npx @ngthuc/meopaw@latest reload [--port <số>]   Chuyển hook đã cài sang cổng mới (viết tắt của hooks reinstall)

Tùy chọn:
  --port <số>          Cổng ưu tiên (mặc định ${DEFAULT_PORT}, tự tăng nếu bận)
  --cwd <thư mục>      Thư mục làm việc mặc định cho agent mới (mặc định: thư mục hiện tại)
  --data <thư mục>     Nơi lưu dữ liệu (mặc định: ~/.meopaw, hoặc biến MEOPAW_HOME)
  --concurrency <số>   Số task chạy đồng thời tối đa (mặc định 2)
  --max-turns <số>     Giới hạn số lượt gọi công cụ cho mỗi yêu cầu
  --idle-sleep <phút>  Tự chuyển agent sang vắng mặt sau chừng ấy phút không có việc (mặc định: tắt)
  --user-settings      Nạp thêm cài đặt, skill và hook cá nhân trong ~/.claude
  --claude-dir <thư mục>  Thư mục cấu hình Claude Code để đọc phiên và task (mặc định ~/.claude hoặc CLAUDE_CONFIG_DIR)
  --sync-hooks         Mỗi lần khởi động, chuyển hook MeoPaw đã cài sang đúng cổng đang chạy (chỉ sửa nơi đã có hook)
  --no-open            Không tự mở trình duyệt
  --mock               Chạy chế độ mô phỏng, không gọi Claude
  -v, --version        In phiên bản
  -h, --help           Hiện trợ giúp

Lệnh con:
  meopaw hooks status|print|install|uninstall   Bật hoặc tắt hook để xem phiên Claude Code khác trực tiếp
                                                (xem "meopaw hooks --help")

MeoPaw chỉ nghe ở 127.0.0.1, không có telemetry và không gửi dữ liệu đi đâu.
Xác thực do Claude Code trên máy bạn đảm nhận (đăng nhập bằng "claude login").`;

export function parseArgs(argv) {
  const o = { port: DEFAULT_PORT, cwd: process.cwd(), dataDir: process.env.MEOPAW_HOME || path.join(os.homedir(), '.meopaw'), open: true, mock: false, userSettings: false, syncHooks: false, concurrency: 2, maxTurns: 0 };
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
    else if (a === '--idle-sleep') o.idleSleepMin = num(need(i++, a), a, 1);
    else if (a === '--no-open') o.open = false;
    else if (a === '--mock') o.mock = true;
    else if (a === '--user-settings') o.userSettings = true;
    else if (a === '--sync-hooks') o.syncHooks = true;
    else if (a === '--claude-dir') o.claudeDir = path.resolve(expandHome(need(i++, a)));
    else throw new Error(`Tùy chọn không hợp lệ: ${a}`);
  }
  return o;
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { const c = spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }); c.on('error', () => {}); c.unref(); } catch { /* no browser */ }
}

const HOOKS_HELP = `Hook cho phép MeoPaw xem trực tiếp công việc của các phiên Claude Code chạy ngoài MeoPaw.
Hook chỉ gửi sự kiện tới 127.0.0.1 (MeoPaw trên máy bạn). Không có gì được gửi đi nơi khác.

Cách dùng:
  meopaw hooks status                      Xem hook đã bật ở đâu
  meopaw hooks print   [--port <số>]       In đoạn cấu hình, không ghi gì
  meopaw hooks install [--scope <phạm vi>] [--port <số>]
  meopaw hooks uninstall [--scope <phạm vi>]
  meopaw hooks reinstall [--scope <phạm vi>] [--port <số>]    (viết tắt: meopaw reload)
                                           Gỡ rồi cài lại để chuyển sang cổng mới. Không nêu --scope thì
                                           làm với mọi phạm vi đang có hook MeoPaw (nếu chưa có: phạm vi user)

Phạm vi (--scope):
  user      ~/.claude/settings.json (mọi dự án, mặc định)
  project   <cwd>/.claude/settings.json
  local     <cwd>/.claude/settings.local.json

Tùy chọn: --port (mặc định ${DEFAULT_PORT}, phải trùng cổng MeoPaw đang chạy), --cwd, --data, --claude-dir.
install tạo bản sao lưu <tệp>.meopaw-backup lần đầu và chỉ thêm/xóa các hook của MeoPaw.
Phiên Claude Code đang mở cần khởi động lại để nhận hook mới.`;

const hookFiles = ({ claudeDir, cwd }) => ({ user: path.join(claudeDir || defaultClaudeDir(), 'settings.json'), project: path.join(cwd, '.claude', 'settings.json'), local: path.join(cwd, '.claude', 'settings.local.json') });

export function hooksCli(argv, out = console.log) {
  const o = { port: DEFAULT_PORT, scope: 'user', cwd: process.cwd(), dataDir: process.env.MEOPAW_HOME || path.join(os.homedir(), '.meopaw'), claudeDir: defaultClaudeDir() };
  const [cmd, ...rest] = argv;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i], v = rest[i + 1];
    if (a === '--port') { o.port = Number(v); i++; }
    else if (a === '--scope') { o.scope = v; o.scopeSet = true; i++; }
    else if (a === '--cwd') { o.cwd = path.resolve(expandHome(v || '.')); i++; }
    else if (a === '--data') { o.dataDir = path.resolve(expandHome(v || '.')); i++; }
    else if (a === '--claude-dir') { o.claudeDir = path.resolve(expandHome(v || '.')); i++; }
    else throw new Error(`Tùy chọn không hợp lệ: ${a}`);
  }
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') { out(HOOKS_HELP); return 0; }
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new Error('--port cần là số từ 1 đến 65535');
  const files = hookFiles(o);
  if (!files[o.scope]) throw new Error('--scope phải là user, project hoặc local');
  if (cmd === 'status') {
    for (const [k, f] of Object.entries(files)) out(`${k.padEnd(8)} ${hooksInstalled(f).length ? `đã bật ${hooksInstalled(f).length}/${HOOK_EVENTS.length} sự kiện, trỏ tới cổng ${hooksPorts(f).join(', ') || '?'}${hooksKind(f) === 'relay' ? ', im lặng khi MeoPaw tắt' : ', kiểu cũ: báo lỗi khi MeoPaw tắt, chạy meopaw reload để đổi'}` : 'chưa bật'}  (${f})`);
    return 0;
  }
  if (cmd === 'print') { out(JSON.stringify({ hooks: buildHooks({ port: o.port, token: loadHookToken(o.dataDir), relay: path.join(o.dataDir, RELAY_FILE) }) }, null, 2)); return 0; }
  if (cmd === 'install') {
    const n = installHooks(files[o.scope], { port: o.port, token: loadHookToken(o.dataDir), dataDir: o.dataDir });
    out(`Đã thêm ${n} hook vào ${files[o.scope]} (trỏ tới http://127.0.0.1:${o.port}).`);
    out('Khởi động lại các phiên claude đang mở để nhận hook. Chạy MeoPaw cùng cổng này để xem.');
    return 0;
  }
  if (cmd === 'reinstall') {
    const installed = Object.keys(files).filter((k) => hooksInstalled(files[k]).length);
    const scopes = o.scopeSet ? [o.scope] : (installed.length ? installed : ['user']);
    const token = loadHookToken(o.dataDir);
    for (const k of scopes) {
      const old = hooksPorts(files[k]);
      uninstallHooks(files[k]);
      installHooks(files[k], { port: o.port, token, dataDir: o.dataDir });
      out(`${k.padEnd(8)} ${old.length ? `cổng ${old.join(', ')} → ${o.port}` : `đã cài, cổng ${o.port}`}  (${files[k]})`);
    }
    out(`Hook trỏ tới http://127.0.0.1:${o.port}. Chạy MeoPaw cùng cổng này (--port ${o.port}) và khởi động lại các phiên claude đang mở.`);
    return 0;
  }
  if (cmd === 'uninstall') { const n = uninstallHooks(files[o.scope]); out(n ? `Đã gỡ ${n} hook khỏi ${files[o.scope]}.` : `Không có hook MeoPaw trong ${files[o.scope]}.`); return 0; }
  throw new Error(`Lệnh con không hợp lệ: ${cmd}`);
}

export async function main(argv) {
  // `reload` is the short form of `hooks reinstall`: point the installed hooks at the port in use.
  if (argv[0] === 'reload') argv = ['hooks', 'reinstall', ...argv.slice(1)];
  if (argv[0] === 'hooks') {
    try { return hooksCli(argv.slice(1)); } catch (e) { console.error(`Lỗi: ${e.message}\n\n${HOOKS_HELP}`); return 2; }
  }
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
  if (o.syncHooks) {
    try {
      const done = syncHooks(Object.values(hookFiles(o)), { port: srv.port, token: loadHookToken(o.dataDir), dataDir: o.dataDir });
      for (const c of done) console.log(`  Hook      : ${c.file} cổng ${c.from.join(', ') || '?'} → ${c.to}`);
      if (done.length) console.log('              Khởi động lại các phiên claude đang mở để nhận hook mới.');
      else console.log(`  Hook      : đã khớp cổng ${srv.port} (--sync-hooks)`);
    } catch (e) { console.log(`  Hook      : không đồng bộ được (${e.message})`); }
  }
  const stale = o.syncHooks ? [] : hooksPorts(path.join(o.claudeDir || defaultClaudeDir(), 'settings.json')).filter((p) => p !== srv.port);
  if (stale.length) console.log(`  Hook      : đang trỏ tới cổng ${stale.join(', ')}, khác cổng này. Chuyển bằng: meopaw hooks reinstall --port ${srv.port}, hoặc chạy với --sync-hooks để tự chuyển mỗi lần khởi động`);
  if (!o.syncHooks && Object.values(hookFiles(o)).some((f) => ['http', 'mixed'].includes(hooksKind(f)))) console.log('  Hook      : đang dùng kiểu cũ nên Claude Code báo lỗi mỗi lệnh khi MeoPaw tắt. Chuyển sang kiểu im lặng bằng: meopaw reload');
  console.log('  Dừng      : Ctrl+C\n');
  if (o.open) openBrowser(url);

  await new Promise((resolve) => {
    let stopping = 0;
    const stop = async () => {
      // a second Ctrl+C only says that closing is under way; the third leaves at once. The claude processes that MeoPaw
      // opened end by themselves when MeoPaw is gone, but closing them here keeps their sessions tidy.
      if (++stopping > 1) { if (stopping > 2) process.exit(130); console.log('\nĐang đóng các phiên đã mở, chờ thêm chút (Ctrl+C lần nữa để thoát ngay)…'); return; }
      console.log('\nĐang dừng và đóng các phiên đã mở…');
      const force = setTimeout(() => { console.log('Quá thời gian chờ, thoát.'); process.exit(1); }, 12000); force.unref?.();
      try { await srv.close(); } catch { /* already closed */ }
      clearTimeout(force);
      resolve();
    };
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stop);      // SIGHUP: the terminal window was closed
  });
  return 0;
}
