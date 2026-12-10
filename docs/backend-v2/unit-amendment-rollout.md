# Triển khai quyền bổ sung hồ sơ cấp đơn vị

`UNIT_AMENDMENTS_ALLOWLIST` để trống sẽ tắt thao tác bổ sung trực tiếp. Cán bộ chỉ được lưu trong T02 của hồ sơ, khi tài khoản và quyền sơ tuyển đúng đơn vị còn hiệu lực và hồ sơ chưa kết luận.

1. Chạy `backend/prisma/queries/unit_amendment_preflight.sql` bằng kết nối chỉ đọc để đối chiếu thời hạn, schema cơ sở dữ liệu và số hồ sơ có khả năng đủ điều kiện. Nếu thiếu cột trong báo cáo, đối chiếu schema đã triển khai trước khi bật. Chuỗi migration cũ trên database trống có thể thiếu `User.profile`, `IndividualApplication.applicantProfileSnapshot` và các cột quyền hiện tại của `UserRoleAssignment`. Bộ tích hợp dùng database loopback độc lập để kiểm thử schema tương ứng.
2. Sau khi có lịch triển khai, áp dụng migration `20261210010000_unit_application_amendments` để thêm cột lịch sử. Triển khai backend và frontend khi cấu hình còn tắt. Kiểm tra lại nộp hồ sơ, yêu cầu bổ sung và ghi kết luận hiện hành.
3. Thí điểm theo các mục `track:seasonId:unitId`, cách nhau bằng dấu chấm phẩy. Mã chương trình là `individual`, `collective` hoặc `white-bird`. Xác nhận đúng tài khoản cán bộ, kiểm tra bản chính thức, nhật ký và minh chứng cũ trong lịch sử.
4. Khi cần dừng, bỏ mục thí điểm tương ứng trên mọi instance. Giữ schema và phiên bản đã ghi. Duy trì backend hỗ trợ khóa phiên bản và đọc minh chứng lịch sử cho hồ sơ đã được đơn vị bổ sung.
