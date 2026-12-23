<div align="center">

<img src="assets/logo.png" alt="Logo MeoPaw" width="140">

# MeoPaw

**Meow Personal Agent Workstation**

Quản lý nhiều AI agent như các phòng chat, chạy ngay trên máy bạn bằng một lệnh.

[![License: MIT](https://img.shields.io/badge/license-MIT-orange.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org)
[![npm](https://img.shields.io/npm/v/@ngthuc/meopaw.svg?color=orange)](https://www.npmjs.com/package/@ngthuc/meopaw)

</div>

```bash
npx @ngthuc/meopaw@latest
```

<p align="center">
  <img src="docs/screenshot.png" alt="Giao diện MeoPaw: phòng chat của một agent, thao tác Write đã được duyệt và artifact hiện ở panel bên phải" width="860">
</p>

MeoPaw mở một server local, in ra địa chỉ có token rồi mở giao diện web. Mỗi agent có một phòng chat kiểu terminal. Một phòng nhóm dùng để giao việc và tổng hợp báo cáo. Bên cạnh là bảng quản lý tệp, thư mục, artifacts, skill và task.

> **Trạng thái:** bản 1.0.0, còn nhiều phần đang phát triển. Xem [phần chưa có](RULE_AND_PLAN.md#chưa-có).

## Tính năng

- **Phòng chat cho mỗi agent:** xem từng bước công cụ, duyệt hoặc từ chối thao tác nhạy cảm, dừng giữa chừng, nối tiếp hội thoại.
- **Tạo agent như tạo user:** tên người dùng là tên agent, kèm vai trò, model, quyền, thư mục làm việc và system prompt.
- **Phòng nhóm:** `@agent nội dung` giao việc, `/report` tổng hợp tình hình, agent tự đăng báo cáo khi xong.
- **Task scheduler:** độ ưu tiên, phụ thuộc giữa các task, giới hạn đồng thời, tự thử lại khi lỗi.
- **Kho skill:** tạo, sửa, nhập skill dạng `SKILL.md` và gán cho từng agent.
- **MCP tích hợp sẵn:** agent gọi ngược lại MeoPaw để đăng tin, xem agent khác và tạo task.
- **Panel mỗi phòng:** tệp tải lên, thư mục được truy cập, artifacts, cấu hình agent.
- **Artifacts:** mỗi dòng chỉ có nút ba chấm (Chia sẻ, Xóa). Bấm vào dòng để xem toàn màn hình; đầu hộp xem có nút **Mở trang riêng** để mở cùng phần xem đó ở tab mới. **Chia sẻ** mở một trang riêng chỉ có phần xem theo loại tệp (Markdown, HTML, PDF, ảnh, Excalidraw), có tên tệp, nút về phòng chat và nút xóa. Liên kết là địa chỉ local nên mở được ở tab khác hoặc trình duyệt khác trên cùng máy.
- **Avatar:** bấm avatar của một agent (đầu phòng nhóm, trong tin nhắn, ở tab Agent) để mở phòng chat của agent đó.
- **Trình xem:** Markdown (kèm sơ đồ Mermaid như sequence, flowchart, có phóng to, kéo, toàn màn hình, và liên kết `#mục` trong tài liệu), HTML (khung cô lập), PDF, ảnh, Excalidraw (xem, phóng to, kéo), văn bản.
- **Giao diện:** chọn Hệ thống, Tối hoặc Sáng (nhớ lựa chọn trong trình duyệt), thanh bên, bảng phụ và danh sách phiên đều thu gọn được. Hoạt động trực tiếp của phiên `claude` nằm ở bảng phụ bên phải.
- **Mọi thứ là phòng chat:** agent của MeoPaw và phiên `claude` đang chạy ở terminal nằm chung một danh sách phòng, mở và nhắn như nhau. Phòng của phiên terminal hiện hội thoại, task và hoạt động trực tiếp (qua hook) của nó.
- **Hoạt động và vắng mặt:** mỗi agent là một phiên `claude` mang đúng tên agent, nên `claude` ở terminal nhắn tới tên đó là gặp. Trạng thái hiện cạnh tên như trong ứng dụng chat công việc (chấm màu, **Đang hoạt động** hoặc **Vắng mặt**), bấm vào để đổi. Vắng mặt đóng tiến trình nhưng giữ cấu hình, lịch sử, task, skill và tệp; nhắn tin hoặc chọn lại Đang hoạt động để gọi lại và nối tiếp ngữ cảnh. Trạng thái được nhớ qua lần khởi động sau.
- **Các phòng nói chuyện với nhau:** agent có công cụ `list_rooms`, `send_to_room`, `read_room` để nhắn cho agent khác hoặc cho phiên terminal. Trong phòng nhóm, `@tên` giao việc cho agent, hoặc nhắn thẳng cho phiên terminal mang tên đó.
- **Claude Code trên máy:** xem lại phiên đã dừng, bật hook để xem hoạt động và duyệt quyền từ web, hoặc mở terminal `claude` ngay trong MeoPaw. Hook im lặng khi MeoPaw tắt, nên dừng MeoPaw không để lại lỗi ở các phiên `claude`; hook cài từ bản cũ thì chạy `meopaw reload` một lần để đổi.

## Bắt đầu nhanh

Yêu cầu Node.js 20 trở lên và một phiên Claude Code đã đăng nhập (`claude login`). Không cần cài thêm gì khác.

```bash
cd thư-mục-dự-án-của-bạn
npx @ngthuc/meopaw@latest
```

Muốn xem thử giao diện mà không gọi Claude:

```bash
npx @ngthuc/meopaw@latest --mock
```

### Tùy chọn

| Tùy chọn | Ý nghĩa |
|---|---|
| `--port <số>` | Cổng ưu tiên, mặc định 9898, tự tăng nếu bận |
| `--cwd <thư mục>` | Thư mục làm việc mặc định cho agent mới (mặc định: thư mục hiện tại) |
| `--data <thư mục>` | Nơi lưu dữ liệu, mặc định `~/.meopaw` (hoặc biến `MEOPAW_HOME`) |
| `--concurrency <số>` | Số task chạy đồng thời tối đa, mặc định 2 |
| `--max-turns <số>` | Giới hạn số lượt gọi công cụ cho mỗi yêu cầu |
| `--user-settings` | Nạp thêm cài đặt, skill và hook cá nhân trong `~/.claude` |
| `--sync-hooks` | Mỗi lần khởi động, chuyển hook MeoPaw đã cài sang đúng cổng đang chạy |
| `--idle-sleep <phút>` | Tự chuyển agent sang vắng mặt sau chừng ấy phút không có việc (mặc định tắt) |
| `--claude-dir <thư mục>` | Thư mục cấu hình Claude Code để đọc phiên và task, mặc định `~/.claude` (hoặc biến `CLAUDE_CONFIG_DIR`) |
| `--no-open` | Không tự mở trình duyệt |
| `--mock` | Chế độ mô phỏng, không gọi Claude |

Các lệnh con: `meopaw reload` (chuyển hook sang cổng đang dùng), `meopaw hooks status|print|install|reinstall|uninstall` để bật hoặc tắt hook (xem [RULE_AND_PLAN.md](RULE_AND_PLAN.md#làm-việc-với-claude-code-đang-chạy-trên-máy)).

## Quyền riêng tư và bảo mật

- **Không thu thập dữ liệu:** không telemetry, không máy chủ riêng, giao diện không tải tài nguyên từ bên ngoài. Dữ liệu trên máy là của bạn.
- **Không đụng vào thông tin đăng nhập:** xác thực do Claude Code trên máy bạn đảm nhận, MeoPaw dùng gói đăng ký của chính bạn.
- **Chỉ chạy local:** server chỉ nghe `127.0.0.1`, cần token ngẫu nhiên và kiểm tra `Host`, `Origin`.
- **Hỏi trước khi hành động:** ghi tệp và chạy lệnh cần bạn bấm Cho phép (chế độ mặc định).

Lệnh `Bash` không bị chặn theo thư mục: khi bạn cho phép, nó chạy với quyền tài khoản của bạn. Chi tiết và giới hạn ở [RULE_AND_PLAN.md](RULE_AND_PLAN.md#bảo-mật).

## Tài liệu

- [RULE_AND_PLAN.md](RULE_AND_PLAN.md): nguyên tắc, tính năng chi tiết, nơi lưu dữ liệu, bảo mật, phần chưa làm, [phát hành lên npm](RULE_AND_PLAN.md#phát-hành-lên-npm), quy trình nhánh và quy tắc commit.

## Phát triển

```bash
git clone https://github.com/ngthuc/MeoPaw
cd MeoPaw
npm install
npm test               # chạy ở chế độ mô phỏng, không gọi Claude
npm run start:mock
```

Cấu trúc: `bin/` (điểm vào CLI), `src/` (server, runner, scheduler, skill), `web/` (giao diện, không cần build), `skills/` (skill khởi đầu), `test/`.

Trước khi gửi pull request, đọc [quy trình nhánh và quy tắc commit](RULE_AND_PLAN.md#quy-trình-nhánh-và-pull-request).

## Giấy phép

[MIT](LICENSE) © 2026 Nguyen Thuc
