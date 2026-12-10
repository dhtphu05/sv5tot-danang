# Triển khai cập nhật hồ sơ đã nộp

Hồ sơ cá nhân dùng hạn T01. Hồ sơ Tập thể và 9/1 dùng hạn T04 của mùa xét đã gắn. Khi đã có thao tác xét duyệt, người nộp tiếp tục dùng luồng bổ sung hiện hành.

## Bật thí điểm

1. Chạy truy vấn `backend/prisma/queries/application_revision_preflight.sql` bằng kết nối chỉ đọc. Đối chiếu giờ UTC với giờ Việt Nam. Kết quả đếm ứng viên theo tình trạng và thời hạn. API còn kiểm tra quyền sở hữu, lịch sử xử lý và tính nhất quán của từng hồ sơ.
2. Sau khi được duyệt triển khai, áp dụng migration `20261210000000_submitted_application_revisions`, sau đó triển khai backend và frontend với `APPLICATION_REVISIONS_ALLOWLIST` để trống. Migration chỉ thêm bảng. Hồ sơ cũ được ghi vào lịch sử khi phần chỉnh sửa được lưu lần đầu.
3. Khi mọi instance chạy phiên bản mới, thêm từng mục `track:seasonId:unitId` vào `APPLICATION_REVISIONS_ALLOWLIST`, cách nhau bằng dấu chấm phẩy. Dùng mã `individual`, `collective` hoặc `white-bird` và ID của mùa xét, đơn vị thực tế.
4. Đối chiếu số hồ sơ ở hàng chờ, kết quả ghi phiên bản, mã lỗi xung đột và khả năng đọc minh chứng qua tài khoản cán bộ. Kiểm tra lại sau một lần khởi động dịch vụ.

Khi dựng cơ sở dữ liệu rỗng từ chuỗi migration hiện có, kiểm tra hai cột nghiệp vụ `User.profile` và `IndividualApplication.applicantProfileSnapshot` trước khi thí điểm. Chúng đã có trong Prisma schema nhưng chưa có trong các migration nền. Bộ tích hợp bổ sung hai cột này trên cơ sở dữ liệu kiểm thử cô lập để phản ánh schema đang được ứng dụng sử dụng.

## Tắt quyền cập nhật

Xóa mục thí điểm hoặc để trống biến trên tất cả instance. Giữ migration, bản nháp, lịch sử và các phiên bản đã cập nhật. Duy trì phiên bản backend có kiểm tra phiên bản và quyền đọc minh chứng khi đã có hồ sơ cập nhật thành công.
