# MeoPaw: quy tắc, thiết kế và kế hoạch

Tài liệu chi tiết cho người đóng góp: nguyên tắc sản phẩm, tính năng, nơi lưu dữ liệu, bảo mật, phần chưa làm, quy trình nhánh và quy tắc commit. Giới thiệu ngắn và cách dùng nằm ở [README](README.md).

MeoPaw mở một server local, in ra địa chỉ có token và mở giao diện web. Mỗi agent có một phòng chat kiểu terminal, có một phòng nhóm để giao việc và tổng hợp báo cáo, cùng bảng quản lý tệp, thư mục, artifacts, skill và task.

> Trạng thái: bản 1.0.0, còn nhiều phần đang phát triển. Các phần chưa làm được liệt kê ở mục [Chưa có](#chưa-có).

## Nguyên tắc

- **Plug-and-play:** không cài gì thêm. Công cụ Claude Code đi kèm gói [Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview).
- **Dùng gói đăng ký của chính bạn:** MeoPaw không đọc, lưu hay chuyển tiếp thông tin đăng nhập. Xác thực do Claude Code trên máy bạn đảm nhận.
- **Đọc context local:** agent làm việc trong thư mục bạn chọn, đọc `CLAUDE.md` của dự án.
- **Không thu thập dữ liệu:** không telemetry, không có máy chủ riêng, giao diện không tải tài nguyên từ ngoài. Dữ liệu trên máy là của bạn, MeoPaw chỉ cung cấp công cụ.
- **Chỉ chạy local:** server chỉ nghe `127.0.0.1`.

## Bắt đầu nhanh

Yêu cầu Node.js 20 trở lên và một phiên Claude Code đã đăng nhập (`claude login`).

```bash
cd thư-mục-dự-án-của-bạn
npx @ngthuc/meopaw@latest
```

Thử giao diện mà không gọi Claude:

```bash
npx @ngthuc/meopaw@latest --mock
```

### Tùy chọn

| Tùy chọn | Ý nghĩa |
|---|---|
| `--port <số>` | Cổng ưu tiên, mặc định 9898, tự tăng nếu bận |
| `--cwd <thư mục>` | Thư mục làm việc mặc định cho agent mới, mặc định là thư mục hiện tại |
| `--data <thư mục>` | Nơi lưu dữ liệu, mặc định `~/.meopaw` (hoặc biến `MEOPAW_HOME`) |
| `--concurrency <số>` | Số task chạy đồng thời tối đa, mặc định 2 |
| `--max-turns <số>` | Giới hạn số lượt gọi công cụ cho mỗi yêu cầu |
| `--user-settings` | Nạp thêm cài đặt, skill và hook cá nhân trong `~/.claude` |
| `--sync-hooks` | Mỗi lần khởi động, chuyển hook MeoPaw đã cài sang đúng cổng đang chạy |
| `--idle-sleep <phút>` | Tự chuyển agent sang vắng mặt sau chừng ấy phút không có việc (mặc định tắt) |
| `--claude-dir <thư mục>` | Thư mục cấu hình Claude Code để đọc phiên và task, mặc định `~/.claude` (hoặc biến `CLAUDE_CONFIG_DIR`) |
| `--no-open` | Không tự mở trình duyệt |
| `--mock` | Chế độ mô phỏng, không gọi Claude |

## Tính năng

- **Phòng chat riêng cho mỗi agent:** gửi yêu cầu, xem từng bước công cụ (`Read`, `Write`, `Bash`, `Skill`...), duyệt hoặc từ chối thao tác nhạy cảm, dừng giữa chừng (nút Dừng hoặc Esc). Hội thoại nối tiếp qua `resume`, lệnh `/clear` bắt đầu phiên mới. Yêu cầu gửi khi agent bận sẽ xếp hàng.
- **Tạo agent như tạo user:** tên người dùng chính là tên agent, kèm vai trò, model, chế độ quyền, thư mục làm việc và system prompt.
- **Phòng nhóm:** `@agent nội dung` tạo task giao cho agent, `/report` tổng hợp tình hình. Khi task xong, agent tự đăng báo cáo vào phòng nhóm.
- **Task scheduler:** độ ưu tiên, phụ thuộc giữa các task, giới hạn đồng thời, mỗi agent chạy một task một lúc, tự thử lại khi lỗi. Task được lưu lại và nhặt lại khi khởi động.
- **Kho skill:** mỗi skill là một thư mục `SKILL.md`. Tạo, sửa, xóa, nhập từ tệp `.md`, gán cho từng agent. MeoPaw đóng gói skill của agent thành một plugin cục bộ, không ghi gì vào thư mục dự án của bạn.
- **MCP cho Claude gọi ngược lại:** mỗi agent có sẵn server `meopaw` với các công cụ `post_message`, `list_agents`, `create_task`, `list_tasks`, `read_task_result`, `show_file`. Nhờ vậy một agent "orchestrator" có thể tự phân rã việc và giao cho agent khác.
- **Panel của mỗi phòng:** tệp tải lên, thư mục được truy cập (đọc hoặc ghi), artifacts, cấu hình agent.
- **Trình xem:** Markdown, HTML (chạy trong khung cô lập), PDF, ảnh, văn bản. Tệp `.excalidraw` được vẽ thành SVG chỉ đọc bằng mã tự viết `web/excalidraw.js`, không dùng thư viện và không gọi mạng, có phóng to bằng cuộn chuột, kéo để di chuyển, bấm đúp để vừa khung. Hỗ trợ hình chữ nhật, thoi, elip, đường, mũi tên (kèm đầu mũi tên), nét vẽ tay, chữ, ảnh và khung. Nét vẽ gọn chứ không giống kiểu vẽ tay của Excalidraw, phần tử loại khác bị bỏ qua và được báo số lượng.
- **Mở tệp trong trình xem (`show_file`):** agent gọi công cụ này với đường dẫn một tệp để người dùng xem ngay trong MeoPaw, không cần mở ứng dụng ngoài. Tệp có thể nằm ở bất kỳ thư mục nào agent được cấp (không bắt buộc nằm trong `outputs`). Phòng chat hiện một thẻ có tên, kích thước, thư mục và nút Mở. Đường dẫn được kiểm tra thật (theo cả symlink) lúc agent gọi và lúc bạn bấm mở, nên tệp ngoài các thư mục được cấp bị từ chối. Thẻ chỉ mở được đúng tệp mà agent đã chọn.
- **Giao diện:** ba chế độ màu Hệ thống (theo hệ điều hành), Tối và Sáng ở cuối thanh bên. Thanh bên, bảng phụ bên phải, danh sách phiên và danh sách skill đều có nút thu gọn. Lựa chọn lưu trong `localStorage` của trình duyệt (khóa `meopaw.ui`), không gửi đi đâu. Luồng hoạt động (hook) của phiên đang chọn hiện ở bảng phụ bên phải của mục Claude Code trên máy; màn hình hẹp mở bằng nút Hoạt động. Màu của terminal nhúng đổi theo chế độ màu. Logo MeoPaw ở thanh bên, favicon và trang chia sẻ. Khi tải trang, đổi phòng, mở tệp xem hoặc bấm Chia sẻ, một lớp tối mờ phủ màn hình với logo nhấp nháy ở giữa (chỉ hiện nếu tải lâu hơn 150 ms, giữ ít nhất 350 ms, đứng yên nếu hệ điều hành bật giảm chuyển động).
- **Phòng chat thống nhất:** agent và phiên `claude` đang chạy ở terminal đều là phòng trong cùng một danh sách. Chi tiết ở mục [Thức, ngủ và các phòng nói chuyện với nhau](#hoạt-động-vắng-mặt-và-các-phòng-nói-chuyện-với-nhau).
- **Claude Code trên máy:** xem lại phiên đã dừng, nhắn tin, hook, terminal. Chi tiết ở mục [Làm việc với Claude Code đang chạy trên máy](#làm-việc-với-claude-code-đang-chạy-trên-máy).

## Hoạt động, vắng mặt và các phòng nói chuyện với nhau

**Agent hoạt động hay vắng mặt.** Một agent đang hoạt động là một tiến trình `claude` đang mở với tên của agent (đặt qua `--name`). Phiên này giữ nguyên giữa các yêu cầu, nên hội thoại liên tục và các phiên `claude` khác trên máy thấy nó trong `ListAgents` rồi nhắn được bằng `SendMessage`.
- **Vắng mặt** (chọn ở chấm trạng thái cạnh tên agent, hoặc `POST /api/agents/<tên>/sleep`): dừng yêu cầu đang chạy, đóng tiến trình. Cấu hình, lịch sử, task, skill, tệp và mã phiên được giữ.
- **Đang hoạt động** (chọn ở chấm trạng thái, `POST /api/agents/<tên>/wake`, hoặc chỉ cần nhắn tin hay có task mới): mở lại bằng `resume`, nên agent nhớ ngữ cảnh cũ.
- Trạng thái hoạt động hoặc vắng mặt lưu trong `state.json`. Khi khởi động lại, các agent đang hoạt động được mở lại lần lượt. Agent mới tạo luôn thức.
- `--idle-sleep <phút>` tự chuyển agent sang vắng mặt khi không có việc. Mỗi agent thức là một tiến trình `claude`, nên hãy để những agent ít dùng ở trạng thái vắng mặt.
- Xóa agent vẫn có, nhưng không còn là cách duy nhất để một agent ngừng chạy.

**Tin nhắn từ phiên khác tới agent.** MeoPaw đặt `crossSessionInbound: accept` cho phiên agent, vì ứng dụng SDK không có hộp thoại để người dùng duyệt tin giữ lại. Hệ quả: một phiên `claude` bất kỳ trên máy bạn nhắn tới tên agent là agent nhận và xử lý, với quyền hạn đã đặt cho agent đó. Quyền ghi tệp và chạy lệnh vẫn do bạn duyệt trong phòng của agent. Tin hiện trong phòng với dòng “từ <tên phiên gửi>”, nên bạn luôn thấy ai đã nhắn gì.

**Mọi phòng đều như nhau.** Danh sách bên trái gồm agent của MeoPaw và các phiên `claude` đang chạy ở terminal (nhãn `terminal`). Phòng của phiên terminal hiện hội thoại lấy từ tệp lưu của phiên cộng với tin MeoPaw đã gửi, task, hoạt động (cần hook) và ô nhắn tin. Phòng nhóm: `@tên nội dung` giao task cho agent mang tên đó; nếu không có agent nào, và có phiên terminal mang tên đó thì tin được chuyển tới phiên ấy. Nếu trùng tên, agent được ưu tiên.

**Công cụ cho agent** (MCP của MeoPaw):
- `list_rooms`: liệt kê agent khác và phiên terminal nhắn được.
- `send_to_room(room, text)`: gửi tin. Tới agent khác: tin hiện trong phòng của cả hai, agent nhận được gọi lại nếu đang vắng mặt rồi trả lời bằng chính công cụ này. Tới phiên terminal: đi qua cầu nối nhắn tin.
- `read_room(room, limit)`: đọc các tin gần đây của một phòng, để xem phản hồi.

**Phân quyền và giới hạn.** Nhắn giữa các agent không cần hỏi. Nhắn vào phiên terminal mặc định **hỏi bạn từng tin** trong phòng của agent gửi; chỉ khi bật “Cho agent nhắn tới phiên claude ở terminal mà không hỏi” ở tab Agent thì mới bỏ qua bước hỏi. Mỗi cặp phòng chỉ được gửi tối đa 20 tin mỗi giờ để hai bên không trả lời nhau mãi. Tin tới phiên terminal vẫn tính vào hạn mức gói như một lượt hỏi, và phiên nhận có thể từ chối tin lạ. MeoPaw không cố vượt qua bước đó.

## Làm việc với Claude Code đang chạy trên máy

Mở mục **Claude Code trên máy** ở thanh bên. Tất cả chỉ đọc hoặc chạy cục bộ, không có gì rời khỏi máy bạn.

**1. Xem phiên và task (không cần cài gì).** MeoPaw đọc thư mục cấu hình của Claude Code (`~/.claude`, hoặc `CLAUDE_CONFIG_DIR`, hoặc `--claude-dir`):
- `sessions/<pid>.json`: các phiên đang chạy. Chỉ tính phiên mà tiến trình còn sống. Tệp `*.key` nằm cạnh đó chứa thông tin xác thực nên **không bao giờ được mở**.
  Một phiên có thể được mở trong nhiều tiến trình (ví dụ `claude --resume <mã>` chạy nhiều lần). MeoPaw gộp chúng thành một phòng và ghi số tiến trình (×N), không tạo thêm dòng trùng. Nút “Tiếp tục trong terminal MeoPaw” dùng lại terminal đang mở cho phiên đó, và từ chối khi phiên đang chạy ở terminal khác. Hai phiên khác nhau mà trùng tên thì được phân biệt bằng mã phiên (`#abc123` trên thanh bên); nhắn theo tên sẽ báo lỗi nêu các mã thay vì chọn bừa, và nhắn theo vài ký tự đầu của mã thì chọn đúng phiên.
- `tasks/<mã>/<số>.json`: danh sách task của mỗi phiên (trạng thái, quan hệ chặn nhau).
- Phiên đã dừng và nội dung của chúng đọc qua hàm `listSessions` và `getSessionMessages` của Agent SDK.

Các định dạng tệp này là nội bộ của Claude Code, không có tài liệu và có thể đổi giữa các bản. MeoPaw đọc phòng thủ: tệp lạ hoặc hỏng bị bỏ qua. Đã thử với Claude Code 2.1.355 trên Linux; macOS và Windows chưa kiểm tra.

**2. Nhắn tin cho một phiên đang chạy.** Claude Code không có cách chính thức để gõ vào terminal của người khác. Thứ có sẵn là nhắn tin giữa các phiên (công cụ `ListAgents` và `SendMessage`). MeoPaw mở một phiên Agent SDK nhỏ làm "cầu nối" cho mỗi phiên đích (tối đa 5 cùng lúc, tự đóng sau 15 phút rảnh). Cầu nối chỉ được dùng hai công cụ đó, chỉ gửi được cho đúng phiên đích, tối đa 3 lần gửi cho mỗi tin của bạn và 60 tin mỗi giờ cho mỗi phiên.
- Tin nhắn là văn bản thường: không duyệt được quyền, không chạy được lệnh `/`.
- Mỗi tin tính vào hạn mức gói của bạn như một lượt hỏi.
- Phiên nhận ở chế độ bỏ qua quyền sẽ giữ tin chờ bạn duyệt ngay trên terminal đó.
- Hội thoại cầu nối chỉ nằm trong bộ nhớ, không ghi ra đĩa.
- Phiên nhận thấy người gửi tên cố định là `MeoPaw`. Số hiệu ổ cắm của cầu nối đổi mỗi lần MeoPaw khởi động nên không dùng để nhận diện. Phiên nhận có quyền không tin một tin đến từ phiên lạ (đó là hành vi đúng), nên lần đầu hãy nhắn “tin từ phiên tên MeoPaw là của tôi” hoặc xác nhận trực tiếp ở terminal đó. MeoPaw không giả danh ai và không tìm cách vượt qua bước này.

**3. Hook: xem trực tiếp và duyệt quyền (tùy chọn, bạn tự bật).**

```bash
npx @ngthuc/meopaw@latest hooks status
npx @ngthuc/meopaw@latest hooks install --port 9898      # thêm hook vào ~/.claude/settings.json
npx @ngthuc/meopaw@latest hooks install --scope project  # chỉ cho dự án hiện tại
npx @ngthuc/meopaw@latest reload                       # viết tắt của hooks reinstall, dùng cổng mặc định
npx @ngthuc/meopaw@latest hooks reinstall --port 9898   # chuyển cổng: gỡ rồi cài lại ở mọi phạm vi đang có hook
npx @ngthuc/meopaw@latest hooks uninstall
npx @ngthuc/meopaw@latest hooks print                    # chỉ in ra, không ghi gì
```

Nếu hook đang trỏ tới một cổng khác (ví dụ trước đây bạn chạy cổng 12279), `hooks status` cho biết cổng đang dùng và `reload` (hay `hooks reinstall`) chuyển sang cổng mới, giữ nguyên các hook khác của bạn. Muốn tự đồng bộ, chạy `npx @ngthuc/meopaw@latest --sync-hooks`: mỗi lần khởi động MeoPaw sửa hook đã cài cho khớp cổng thực tế (kể cả khi cổng ưu tiên bận và MeoPaw nhảy sang cổng kế tiếp). Cờ này chỉ sửa những nơi đã có hook MeoPaw, không tự cài mới, và nếu bạn chạy nhiều MeoPaw cùng lúc thì chúng sẽ giành nhau sửa hook.

- `install` chỉ thêm các hook của MeoPaw, giữ nguyên phần còn lại, tạo bản sao lưu `<tệp>.meopaw-backup` lần đầu, và từ chối ghi nếu tệp cài đặt không phải JSON hợp lệ.
- Mỗi hook chạy một đoạn relay nhỏ, `~/.meopaw/hook-relay.mjs` (chỉ dùng module có sẵn của Node, `install` tự chép vào). Relay đọc sự kiện (`PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, `TaskCreated`...) từ Claude Code và gửi tới `127.0.0.1` kèm một mã riêng, lưu ở `~/.meopaw/hook-token` (quyền `600`). Mã này khác mã của giao diện web và **không nằm trong tệp cài đặt của Claude Code**. Sự kiện chỉ giữ trong bộ nhớ.
- **MeoPaw tắt thì Claude Code vẫn chạy và không báo lỗi gì:** nếu không kết nối được, mã sai hoặc quá hạn thì relay im lặng thoát với mã 0. Quyết định duyệt quyền từ web được relay chuyển lại cho Claude Code như bình thường.
- **Hook kiểu cũ** (HTTP, của các bản trước) vẫn chạy được nhưng Claude Code báo `hook failed ... ECONNREFUSED` ở mỗi lệnh công cụ khi MeoPaw tắt. Chạy `meopaw reload` (hoặc khởi động MeoPaw với `--sync-hooks`) để đổi sang relay; `hooks status` cho biết hook đang ở kiểu nào.
- Hook gọi `node` bằng đường dẫn tuyệt đối của bản Node đã chạy lệnh `install`. Nếu bạn đổi hoặc gỡ bản Node đó, chạy lại `meopaw reload`.
- Cổng được ghi cố định vào hook, nên hãy chạy MeoPaw đúng cổng đã dùng khi `install` (`--port`).
- Duyệt quyền từ web là tùy chọn theo từng phiên. MeoPaw giữ yêu cầu `PermissionRequest` tối đa 20 giây; hết giờ, không có ai xem giao diện, hoặc bạn chọn "Để terminal quyết" thì terminal hỏi như bình thường.
- Phiên `claude` đang mở cần khởi động lại để nhận hook mới.

**4. Terminal trong MeoPaw.** Tab Terminal chạy chương trình `claude` thật trong một pseudo-terminal do MeoPaw sở hữu (xterm.js, đóng gói sẵn, không tải từ ngoài). Có thể mở phiên mới hoặc tiếp tục một phiên đã dừng (`claude --resume`). Chỉ phiên đã dừng mới nên tiếp tục: hai nơi cùng ghi vào một phiên có thể làm lộn lịch sử.
- Chỉ khởi chạy `claude` (tìm theo thứ tự: `MEOPAW_CLAUDE_BIN`, `PATH`, bản đi kèm Agent SDK), với tham số do MeoPaw dựng, mã phiên được kiểm tra định dạng.
- Kết nối terminal dùng chung kiểm tra token, `Host` và `Origin` với các phần khác. Tối đa 6 terminal; nội dung hiển thị gần nhất được giữ trong bộ nhớ để mở lại trang vẫn thấy.
- Thư viện `@lydell/node-pty` là phụ thuộc **tùy chọn**. Nếu cài không được trên hệ của bạn, tab Terminal báo rõ lý do và mọi tính năng khác vẫn chạy.
- Không thể chen vào terminal bạn đã mở sẵn ở nơi khác.

## Chia sẻ artifact

- **Bấm dòng artifact** mở hộp xem toàn màn hình. Hộp không có chân nút: đầu hộp chỉ có **Xem dạng thô** (Markdown), **Mở trang riêng** (cùng việc với Chia sẻ), **Thu nhỏ lại** và **Đóng**. Tệp do agent chọn hiện ngoài `outputs` thì không có trang riêng nên không có nút này. **Nút ba chấm** ở cuối dòng là nơi duy nhất có thao tác: **Chia sẻ** và **Xóa** (xóa có hộp xác nhận).
- **Chia sẻ** gọi `POST /api/share {owner, kind, name}` và mở `/share.html?o=…&kind=…&n=…&k=…` ở tab mới. Trang này chỉ có phần xem theo loại tệp, với header gồm tên tệp, nút **Về phòng chat** và nút **Xóa** (bấm hai lần trong 4 giây).
- **Mã `k` chỉ có tác dụng với đúng một tệp.** Nó là HMAC-SHA256 của `share|<phòng>|<uploads hoặc outputs>|<tên tệp>` với khóa là token của máy chủ, nên không lộ token, không mở được tệp khác, thư mục khác, phòng khác, và chỉ cho phép đọc (`GET`). Xóa, gọi API khác, hay mở trang chính đều vẫn cần token.
- **Trình duyệt chưa đăng nhập** (ví dụ trình duyệt khác trên cùng máy) vẫn xem được tệp qua liên kết, nhưng nút Xóa và Về phòng chat bị ẩn. Muốn xóa hoặc quay về phòng, mở MeoPaw bằng địa chỉ có `?token=`.
- Trang chia sẻ chỉ phục vụ không cần token cho các tệp tĩnh không chứa bí mật: `share.html`, `share.js`, `viewer.js`, `style.css`, `theme.js`, `excalidraw.js` và `vendor/mermaid.min.js`.
- **Liên kết chỉ sống trong một lần chạy.** Mỗi lần khởi động MeoPaw sinh token mới nên liên kết cũ không còn mở được sau khi dừng và chạy lại, và MeoPaw chỉ nghe ở `127.0.0.1` nên liên kết không dùng được từ máy khác.

## Dữ liệu nằm ở đâu

```
~/.meopaw/
├── state.json            agent và task
├── rooms/<phòng>.jsonl   lịch sử chat
├── skills/<tên>/SKILL.md kho skill
├── agents/<tên>/uploads  tệp bạn tải lên
├── agents/<tên>/outputs  artifacts agent tạo ra
├── session-uploads/<mã phiên>  tệp bạn gửi cho một phiên `claude` ở terminal
├── hook-token            mã riêng cho hook của Claude Code (quyền 600)
├── hook-relay.mjs        đoạn relay mà các hook chạy (do `hooks install` chép vào)
└── group/                tệp và artifacts của phòng nhóm
```

### Đính kèm tệp và dán ảnh vào tin nhắn
- Trong phòng của agent: dán ảnh bằng Ctrl+V (ảnh chụp màn hình hoặc ảnh sao chép), kéo thả tệp vào khung chat, hoặc bấm nút kẹp giấy. Tệp được tải lên thư mục `uploads` của agent ngay, hiện thành ô nhỏ phía trên khung nhập (có nút × để bỏ) và đi kèm tin nhắn tiếp theo. Có thể gửi tin chỉ có ảnh. Tối đa 8 tệp mỗi tin.
- Ảnh dán vào có tên `anh-dan-<ngày>-<giờ>.png` (thêm `-2`, `-3` nếu trùng) nên không ghi đè ảnh trước. Văn bản đi kèm trong clipboard thì dán như văn bản.
- Agent nhận đường dẫn thật của tệp trong tin và đọc bằng công cụ Read (Read hiển thị được ảnh). MeoPaw chỉ nhận tên tệp có trong thư mục `uploads` của đúng phòng đó, không nhận đường dẫn tùy ý.
- Phòng tổng hợp không nhận tệp đính kèm.
- Phòng của một phiên `claude` ở terminal cũng nhận ảnh dán và tệp đính kèm theo cách trên. Tệp nằm ở `session-uploads/<mã phiên>` trong thư mục dữ liệu, và tin gửi cho phiên kèm đường dẫn tệp để phiên đọc bằng công cụ Read (phiên có thể hỏi quyền đọc tệp ngoài thư mục làm việc ngay trên terminal đó). Trong khung chat của MeoPaw tin chỉ hiện ảnh nhỏ, không hiện đường dẫn. Tệp loại này không có trang chia sẻ riêng.


Tất cả là tệp thường, bạn có thể xem, sao lưu hoặc xóa trực tiếp. Sự kiện hook, hội thoại cầu nối và nội dung terminal chỉ nằm trong bộ nhớ, không ghi ra đĩa. Phiên hội thoại của Claude do Claude Code lưu theo cách mặc định của nó.

## Bảo mật

MeoPaw điều khiển agent có thể chạy lệnh và ghi tệp, nên server được khóa chặt:

- Chỉ nghe `127.0.0.1`. Mọi yêu cầu cần token ngẫu nhiên (cookie `HttpOnly`, `SameSite=Strict`), kiểm tra header `Host` và `Origin` cho cả REST và WebSocket, chống tấn công từ trang web khác (CSRF, DNS rebinding).
- Giao diện có Content-Security-Policy chặt, không nạp script hay phông chữ từ bên ngoài.
- Tệp do agent tạo (HTML, SVG...) được phục vụ kèm `sandbox` và chạy trong iframe cô lập, không đọc được dữ liệu của MeoPaw.
- Tải lên và tải xuống chống thoát thư mục (path traversal), giới hạn 100 MB mỗi tệp.
- Mặc định ở chế độ “hỏi trước”: ghi tệp và chạy lệnh cần bạn bấm Cho phép. Thư mục đặt “chỉ đọc” chặn `Write` và `Edit`; đường dẫn ngoài các thư mục được cấp bị từ chối.

- Phần Claude Code trên máy chỉ đọc tệp `.json` trong `sessions` và `tasks`, không đọc tệp `*.key`. Hook có mã riêng, bị từ chối nếu thiếu hoặc sai mã, vẫn qua kiểm tra `Host`. Terminal chỉ chạy `claude`. Cầu nối chỉ được gửi tin cho đúng phiên đích.

Giới hạn cần biết: lệnh `Bash` không bị chặn theo thư mục. Khi bạn cho phép một lệnh, nó chạy với quyền của tài khoản bạn. Hãy đọc lệnh trước khi duyệt, và cân nhắc dùng container nếu làm việc với dữ liệu quan trọng.

Nếu biến `ANTHROPIC_API_KEY` được đặt, yêu cầu có thể bị tính phí theo API thay vì gói đăng ký, MeoPaw sẽ cảnh báo khi khởi động. Xem điều khoản hiện hành về việc dùng gói đăng ký với Agent SDK tại [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance). MeoPaw được thiết kế cho một người dùng trên máy của chính họ.

## Chưa có

- Chỉnh sửa bản vẽ Excalidraw ngay trong MeoPaw (hiện chỉ xem).
- Chạy agent trong container hoặc sandbox riêng.
- Máy chủ MCP qua HTTP cho Claude Code chạy ngoài MeoPaw.
- Điều khiển terminal `claude` đã mở sẵn ở nơi khác (Claude Code không có API cho việc này; xem mục nhắn tin và hook).
- Đã kiểm tra phiên, task, hook và terminal trên Linux với Claude Code 2.1.355. macOS và Windows chưa kiểm tra.
- Lưu trữ SQLite (hiện dùng tệp JSON và JSONL).
- Giao việc theo lịch (cron).

## Phát triển

```bash
git clone https://github.com/ngthuc/MeoPaw
cd MeoPaw
npm install
npm test          # kiểm thử chạy ở chế độ mô phỏng, không gọi Claude
npm run start:mock
```

Mã nguồn: `bin/` (điểm vào CLI), `src/` (server, runner, scheduler, skill, engine), `web/` (giao diện, không cần bước build), `skills/` (skill khởi đầu), `test/`.

## Phát hành lên npm

Bản phát hành đi qua GitHub Actions bằng **OIDC Trusted Publishing** (không cần `NPM_TOKEN`) và **staged publish**: workflow chỉ đưa gói lên npm ở trạng thái chờ, chưa công khai. Người bảo trì duyệt bằng 2FA thì gói mới được phát hành.

- `.github/workflows/ci.yml`: chạy `npm ci` và `npm test` (Node 20 và 22) cho mỗi pull request và mỗi lần đẩy lên `master`.
- `.github/workflows/publish.yml`: chạy khi đẩy tag dạng `vX.Y.Z`. Version lấy từ tag (`v1.2.3` thành `1.2.3`) và được ghi vào `package.json` ngay trong workflow, không cần commit nâng version. Workflow kiểm tra định dạng tag, commit nằm trên `master` và `repository.url` đúng repo, rồi chạy test và `npm stage publish`. Bản tiền phát hành (có dấu `-`, ví dụ `0.2.0-rc.1`) dùng dist-tag `next`.

### Thiết lập một lần

Tên gói là **`@ngthuc/meopaw`** (scope của tài khoản). Tên không scope `meopaw` bị npm từ chối vì quá giống gói `meow`. Cài và chạy bằng `npx @ngthuc/meopaw@latest`, lệnh sau khi cài vẫn là `meopaw`.

Trusted publisher chỉ cấu hình được cho gói **đã tồn tại** trên npm, nên bản đầu tiên phải phát hành thủ công, có nhập mã 2FA:

```bash
npm login
npm publish --access public      # phát hành 1.0.0
```

Không có máy tính thì dùng GitHub Codespaces (Code, Codespaces, Create codespace on master) và chạy hai lệnh trên trong terminal của nó, xong thì xóa codespace. `npm stage publish` bằng token không tạo được gói mới (npm trả lỗi 400), nên không dùng cách đó cho bản đầu tiên.

Sau đó, trên npmjs.com mở trang gói, vào Settings, mục Trusted Publisher, chọn GitHub Actions và điền:

| Trường | Giá trị |
|---|---|
| Organization or user | `ngthuc` |
| Repository | `MeoPaw` |
| Workflow filename | `publish.yml` |
| Environment name | để trống (job không khai báo `environment:`) |
| Allowed actions | giữ `npm stage publish` (luôn bật), **không** chọn `npm publish` |

Các trường phân biệt chữ hoa và chữ thường, tên workflow phải có đuôi `.yml`. npm không kiểm tra cấu hình khi lưu, lỗi chỉ lộ ra lúc publish (thường là `ENEEDAUTH` hoặc 404), nên hãy điền cẩn thận. `repository.url` trong `package.json` cũng phải khớp đúng repo, và workflow đã kiểm tra điều này trước khi stage.

Hoặc dùng CLI (npm 11.15 trở lên, đã bật 2FA):

```bash
npm install -g 'npm@^11.15.0'
npm trust github @ngthuc/meopaw --file publish.yml --repo ngthuc/MeoPaw --allow-stage-publish
```

**Lưu ý hạn 2 ngày:** cấu hình mới tạo phải hoàn tất lần publish thành công đầu tiên trong vòng 2 ngày, nếu không nó hết hạn và phải xóa tạo lại. Vì vậy chỉ cấu hình khi đã sẵn sàng đẩy tag đầu tiên của workflow.

Nên chọn thêm “Require two-factor authentication and disallow tokens” ở Settings, Publishing access của gói. Cài đặt này không ảnh hưởng đến trusted publisher.

### Mỗi lần phát hành

```bash
# 1. merge các thay đổi cần phát hành vào master
# 2. tag đúng commit trên master, version lấy từ tag
git fetch origin master
git tag v1.0.1 origin/master
git push origin v1.0.1
# 3. workflow stage gói; duyệt bằng 2FA
npm stage list @ngthuc/meopaw
npm stage approve <stage-id>
```

Cũng có thể duyệt ngay trên npmjs.com. Các lệnh `npm stage list`, `view`, `approve`, `reject` cần xác thực tương tác, không chạy được bằng OIDC trong CI. Bản `1.0.0` đã phát hành thủ công nên tag đầu tiên của workflow phải lớn hơn bản đó (ví dụ `v1.0.1`). Không dùng lại version đã phát hành hoặc đang chờ duyệt. Vì version đến từ tag, trường `version` trong `package.json` trên `master` chỉ là giá trị tạm, bản đã phát hành mới là nguồn đúng.

## Quy trình nhánh và pull request

- Mỗi thay đổi bắt đầu từ một nhánh mới tách trực tiếp từ `master` mới nhất:

  ```bash
  git fetch origin master
  git switch -c <tên-nhánh> origin/master
  ```

- Một nhánh đi với một pull request. Pull request đã merge và nhánh đã xóa thì không đụng lại: không mở lại, không dùng lại tên nhánh, không đẩy thêm commit vào đó.
- Việc tiếp theo luôn làm trên nhánh mới và pull request mới, chỉ tương tác với các nhánh tách từ `master`.

## Quy tắc commit và pull request

Repo này công khai, nên commit và pull request không được chứa thông tin về công cụ hay model AI đã hỗ trợ viết, cũng như đường dẫn phiên làm việc (session):

- Không có dòng `Co-Authored-By` trỏ tới công cụ AI.
- Không có dòng kiểu "Generated by ..." trong mô tả pull request.
- Không có đường dẫn hoặc mã session, tên hay phiên bản model.
- Tên tác giả của commit là người đóng góp thật.
- Tên nhánh cũng không nên nhắc tới công cụ AI.

Quy tắc này được kiểm tra tự động bằng workflow `No AI attribution` (`.github/workflows/no-ai-attribution.yml`, mã ở `scripts/check-attribution.js`). Với mỗi pull request, nó quét **tiêu đề, mô tả, tên nhánh và mọi commit** (thông điệp, trailer, tên và email tác giả, người commit), không quét nội dung tệp. Còn dòng ghi công của công cụ AI thì check báo lỗi và nói rõ dòng nào, ở đâu. Hết thì check qua. Nó chạy lại mỗi khi sửa mô tả PR, nên xóa dòng trong mô tả là check tự chuyển xanh. Với commit, sửa thông điệp (`git commit --amend` hoặc `rebase -i`) rồi `git push --force-with-lease`.

Chỉ bắt các dòng ghi công (dòng "Generated by/with ..." nhắc công cụ AI, trailer đồng tác giả, mã phiên, liên kết phiên, email nhà cung cấp AI) và tên nhánh có tên công cụ. Việc nhắc tên sản phẩm như một chủ đề trong mô tả thay đổi thì không bị chặn.

Để biến nó thành điều kiện bắt buộc trước khi merge, vào Settings, Branches, thêm check `No AI attribution` vào quy tắc bảo vệ nhánh `master`. Việc này nằm trên GitHub, không cấu hình được từ mã.

## Giấy phép

[MIT](LICENSE) © 2026 Nguyen Thuc
