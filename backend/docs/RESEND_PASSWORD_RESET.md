# Tích hợp Resend đặt lại mật khẩu — 5TOT Đà Nẵng

## 1. Phạm vi & Mục tiêu (Scope & Architecture)
- Tích hợp **Resend SDK** (`resend@^6.35.0`) vào luồng đặt lại mật khẩu của hệ thống 5TOT Đà Nẵng:
  - `POST /api/v2/auth/forgot-password` (Yêu cầu mã đặt lại mật khẩu)
  - `POST /api/v2/auth/reset-password` (Xác thực mã và cập nhật mật khẩu mới)
- Sử dụng bảng `PasswordResetToken` sẵn có với cơ chế lưu token băm bằng SHA-256 (`tokenHash`), thời hạn hiệu lực 15 phút, giới hạn dùng 1 lần (single-use), và tự động hủy mọi phiên đăng nhập active (`revokeAllUserSessions`) khi đổi mật khẩu thành công.
- Người gửi mặc định là `Hội Sinh viên Việt Nam Thành phố Đà Nẵng <no-reply@sv5t.lcdkhoacntt-dut.page>`. Domain của địa chỉ gửi cần được xác minh trong Resend.

## 2. Cơ chế An toàn 3 Chế độ (Safety Shield)
Hệ thống hỗ trợ 3 chế độ cấu hình qua biến môi trường `RESEND_MODE`:
1. **`mock`**:
   - Không gọi mạng đến máy chủ Resend.
   - Thích hợp chạy unit test và CI/CD nội bộ.
2. **`safe` (Mặc định)**:
   - Gửi qua Resend khi có API key. Thư ngoài danh sách địa chỉ kiểm thử được chuyển về hộp thư `RESEND_SAFE_OVERRIDE_EMAIL` hoặc hộp thư kỹ thuật mặc định. Luồng đặt lại mật khẩu yêu cầu có `RESEND_SAFE_OVERRIDE_EMAIL` để cấp link khi có API key.
   - Thư được chuyển hướng có banner trong nội dung và tiền tố `[SAFE MODE -> <email_goc>]` ở tiêu đề.
   - Chỉ bật gửi thật ở chế độ này trong môi trường thử nghiệm riêng, vì thư chuyển hướng vẫn chứa link đặt lại mật khẩu của tài khoản đã yêu cầu.
3. **`live` (Chỉ bật trên môi trường Production)**:
   - Gửi trực tiếp đến địa chỉ email thực của người dùng.
   - Không gắn banner cảnh báo test hay tiền tố test.

## 3. Các biện pháp Bảo mật & Độ tin cậy (Security & Reliability)
- **Chống rò rỉ tài khoản (Enumeration Prevention)**: `POST /api/v2/auth/forgot-password` luôn trả về HTTP 200 kèm thông báo chung bất kể email có tồn tại trên hệ thống hay không.
- **Resend Idempotency Key**: Mỗi yêu cầu gửi mail reset password đều sinh idempotency key dạng `password-reset/${sha256(rawToken)}`, bảo vệ chống việc gửi lặp lại 2 email khi retry hoặc click đúp.
- **Fail-safe Token Invalidation**: Nếu Resend gặp sự cố không thể gửi thư, token vừa tạo lập tức bị vô hiệu hóa (`invalidateUserTokens`) để ngăn token "mồ côi" không có người nhận.

## 4. Biến môi trường

Khi chạy local, đặt các biến trong `backend/.env`. Trên Cloud Run, đặt `RESEND_FROM_EMAIL` và các biến chế độ trong cấu hình service backend, rồi gắn `RESEND_API_KEY` từ Secret Manager. Với `safe`, điền hộp thư thử nghiệm mà bạn kiểm soát.

```env
RESEND_API_KEY=
RESEND_FROM_EMAIL="Hội Sinh viên Việt Nam Thành phố Đà Nẵng <no-reply@sv5t.lcdkhoacntt-dut.page>"
RESEND_MODE="safe"
RESEND_SAFE_OVERRIDE_EMAIL=
APP_URL="http://localhost:5173"
```

## 5. Script kiểm tra nhanh (CLI Verification)
Trong môi trường thử nghiệm, chạy script sau khi đã cấu hình API key và hộp thư nhận thử. ID bắt đầu bằng `mock-email-` chỉ xác nhận gửi mô phỏng.

```bash
npm --prefix backend run verify:email
```
