# TOEIC Repeat Audio (GitHub Pages + Cloudflare R2)

Web luyện nghe TOEIC nhẹ gọn, host miễn phí trên **GitHub Pages**, lưu trữ file audio và transcript song ngữ **Anh – Việt** trên **Cloudflare R2**.

## Tính năng chính
- **Phân loại & lọc nhanh** theo `ETS năm nào` → `Test nào` → `Part nào` → `Câu nào tới câu nào`.
- **Trình phát lặp lại chuyên dụng**:
  - Chọn số lần lặp (`1×`, `2×`, `3×`, `5×`, `10×`, `∞` hoặc nhập tùy chọn).
  - Chọn khoảng nghỉ giữa các lần lặp (`0s`, `1.5s`, `3s`, `5s`) có đếm ngược.
  - Chỉnh tốc độ phát (`0.75×` – `1.25×`), tua `-5s`/`+5s`, phím tắt (`Space`, `←`, `→`, `R`).
  - Hỗ trợ mở nhanh **file trên máy** (không cần upload) hoặc nghe từ thư viện **Cloudflare R2**.
- **Upload trực tiếp lên Cloudflare R2** từ giao diện web (bảo vệ bằng `ADMIN_PIN`).
- **Transcript song ngữ Anh – Việt**:
  - 3 chế độ: `Ẩn` / `Chỉ Anh` (bấm từng câu để lật xem nghĩa Việt) / `Anh + Việt`.
  - Hỗ trợ nhập nhanh bằng cách dán nhiều dòng tiếng Anh và tiếng Việt rồi lưu thẳng lên R2.

---

## Hướng dẫn triển khai (Miễn phí 100%)

### Bước 1: Tạo Bucket trên Cloudflare R2
1. Đăng nhập [Cloudflare Dashboard](https://dash.cloudflare.com/) → vào mục **R2 Object Storage**.
2. Bấm **Create bucket** → đặt tên là `toeic-audio` (khớp với `bucket_name` trong `worker/wrangler.toml`).

### Bước 2: Deploy Cloudflare Worker
Mở terminal tại thư mục dự án và chạy:

```bash
cd worker
npm install
npx wrangler login
npx wrangler secret put ADMIN_PIN
npx wrangler deploy
```

- Khi chạy `npx wrangler secret put ADMIN_PIN`, nhập mật khẩu quản trị do bạn tự chọn (dùng khi upload file, sửa transcript hoặc xóa bài).
- Sau khi `wrangler deploy` xong, Cloudflare sẽ trả về một URL dạng:
  `https://toeic-repeat-audio-api.<your-subdomain>.workers.dev`

*(Tùy chọn)* Nếu muốn khóa chỉ cho phép domain GitHub Pages gọi API, sửa `ALLOWED_ORIGIN` trong `worker/wrangler.toml` thành `https://<username>.github.io` rồi chạy `npx wrangler deploy` lại.

### Bước 3: Gắn URL Worker & bật GitHub Pages
1. Mở file `config.js` ở thư mục gốc, dán URL Worker của bạn vào `DEFAULT_API_BASE`:
   ```js
   window.APP_CONFIG = {
     DEFAULT_API_BASE: 'https://toeic-repeat-audio-api.<your-subdomain>.workers.dev',
   };
   ```
   *(Bạn cũng có thể đổi URL trực tiếp trên web bằng nút ⚙️ Cài đặt).*
2. Push toàn bộ thư mục này lên repository GitHub của bạn.
3. Trên GitHub, vào **Settings → Pages**:
   - **Source**: `Deploy from a branch`
   - **Branch**: `main` / `/ (root)` → bấm **Save**.
4. Đợi khoảng 1 phút là web của bạn đã hoạt động tại `https://<username>.github.io/<repo-name>/`!
