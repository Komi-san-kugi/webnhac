# SyncTune — Web Nghe Nhạc Playlist Chung Phòng & Phát Nền

Ứng dụng web cho phép tạo phòng nghe nhạc, chia sẻ link/mã QR cho bạn bè ở 2 máy khác nhau cùng nghe đồng bộ theo thời gian thực, quản lý playlist (YouTube & MP3/Audio tải lên) và hỗ trợ phát nền như YouTube Music.

## Tính năng chính

- **Tạo phòng & Chia sẻ tức thì**: Tạo phòng với mã 6 ký tự, mật khẩu tùy chọn, link chia sẻ, link mạng LAN (cùng Wi-Fi) và mã QR quét bằng điện thoại.
- **Đồng bộ 2+ máy thời gian thực**: Sử dụng WebSocket + bù độ trễ mạng (`ping`/`pong` clock offset) để đồng bộ phát, tạm dừng, tua, đổi bài và tốc độ phát giữa các thiết bị.
- **Playlist đa nguồn**:
  - Dán link **YouTube / YouTube Music / youtu.be**.
  - **Tải tệp âm thanh** (`.mp3`, `.wav`, `.ogg`, `.m4a`, `.aac`, `.flac`, `.opus`) hoặc dán link audio trực tiếp (hỗ trợ HTTP `206 Partial Content` để tua mượt).
  - Sắp xếp thứ tự, lặp lại (`All` / `One` / `Off`), phát ngẫu nhiên, xuất/nhập playlist `.json`.
- **Phát nền như YouTube**:
  - **Media Session API**: Hiển thị tên bài hát, nghệ sĩ, ảnh bìa và nút Play/Pause/Next/Prev trên màn hình khóa & bảng điều khiển hệ điều hành.
  - **Chế độ Nghe Nền (Audio) / Xem Video**: Thu gọn trình phát YouTube thành đĩa nhạc mà vẫn phát tiếp.
  - **Keep-Alive Audio & Cửa sổ nổi (Document Picture-in-Picture)**: Duy trì quyền điều khiển media khi chuyển tab hoặc thu nhỏ thành mini-player nổi trên Chrome/Edge.
  - **PWA**: Có thể cài đặt thành ứng dụng trên điện thoại/máy tính.

## Chạy trên máy cá nhân

Yêu cầu: **Node.js >= 20** (không cần cài thêm gói ngoài).

```bash
npm start
```

Mở trình duyệt tại `http://localhost:3000`.

## Deploy miễn phí lên Render (2 máy ở 2 nơi khác nhau)

Dự án đã có sẵn file cấu hình `render.yaml` và endpoint kiểm tra sức khỏe `/health`:

1. Đẩy thư mục dự án lên một repository **GitHub** (đã có `.gitignore` để bỏ qua file upload tạm).
2. Đăng nhập [Render Dashboard](https://dashboard.render.com/) -> chọn **New +** -> **Blueprint** (hoặc **Web Service**).
3. Chọn repo GitHub của bạn:
   - Nếu chọn **Blueprint**: Render tự đọc file `render.yaml` và cấu hình sẵn mọi thứ, chỉ cần bấm **Apply**.
   - Nếu chọn **Web Service**:
     - Runtime: `Node`
     - Build Command: `npm install`
     - Start Command: `npm start`
     - Health Check Path: `/health`
     - Plan: `Free`
4. Sau khi deploy xong (~1 phút), Render cấp link `https://ten-app.onrender.com`. Gửi link phòng từ trang đó cho bạn bè ở máy khác là cả 2 nghe chung được ngay!

> Lưu ý gói Free của Render: server tự ngủ nếu không có người truy cập sau ~15 phút (lần mở lại đầu tiên mất khoảng 30–50 giây để đánh thức) và tệp tải lên trong `uploads/` sẽ được dọn sau mỗi lần server khởi động lại (link YouTube/URL dùng bình thường).

## Chạy kiểm thử

```bash
npm test
```
