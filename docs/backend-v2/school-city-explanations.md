# Giải trình từng minh chứng tại cổng Thành Đoàn

## Cách dùng

- Cán bộ Thành phố mở đúng minh chứng trên màn hình thẩm định, chọn **Yêu cầu giải trình**, nhập câu hỏi và gửi. Kiểm tra đơn vị nhận và hạn trả lời trước khi gửi. Ghi chú chấm vẫn là thao tác riêng.
- Cán bộ của đơn vị đã chuyển hồ sơ vào **Giải trình**. Tab **Cần giải trình** gom các yêu cầu theo hồ sơ. Chọn một yêu cầu, xem bản gốc, nhập câu trả lời bằng chữ rồi gửi. Các tab **Đã gửi**, **Đã xử lý** và **Quá hạn** dùng để tra cứu. Nội dung chưa gửi được giữ khi chuyển mục trong phiên. Tải lại trang có thể mất phần đang soạn.
- Thành phố mở **Cần xem phản hồi** để đối chiếu đúng tệp, ghi nhận kết quả xử lý và đóng từng yêu cầu. Nếu hết hạn mà đơn vị chưa phản hồi, Thành phố ghi nhận điều này rồi xử lý trên bản gốc. Thao tác đóng giữ nguyên điểm và lịch sử. Chỉ hồ sơ còn yêu cầu chưa xử lý bị chặn kết luận.
- Luồng này chỉ dành cho vai trò đang hoạt động CITY_OFFICER và SCHOOL_OFFICER thuộc đơn vị phụ trách. Không cho gửi thêm tệp hoặc sửa minh chứng. Người lập hồ sơ không nhận được nội dung trao đổi.

## Kiểm tra trước khi bật

1. Đối chiếu schema thực tế với Prisma và chạy [truy vấn chỉ đọc](../../backend/prisma/queries/school_city_explanations_preflight.sql) bằng tài khoản chỉ đọc. Đối chiếu từng đợt chuyển, gồm cả đợt chuyển thêm. So sánh recorded với selected. Kiểm tra missing_source, missing_student_snapshot, newer_history và old_supplement. Nếu có chênh lệch, thiếu bản nộp hoặc còn yêu cầu bổ sung cũ, tạm giữ phạm vi đó ngoài đợt thí điểm để đối soát. Không tự hủy hoặc chuyển yêu cầu cũ. Cột missing_staff_workspace có thể bao gồm hồ sơ lần đầu chấm. Máy chủ chỉ tạo bản ghi chấm khi cán bộ lưu và đã có bản nộp hợp lệ.
2. Đối chiếu mùa hoạt động, quyền cán bộ, đơn vị của lô, T05 thực tế và lịch trả lời. T03 trong truy vấn chỉ phục vụ đối soát lịch chuyển. Cửa sổ giải trình riêng cần được cấu hình phù hợp với thời gian chấm, độc lập với T01, T03 và T04.
3. Khi đã được duyệt triển khai, áp dụng migration `20261219000000_school_city_explanations` rồi triển khai API và giao diện với `SCHOOL_CITY_EXPLANATIONS='[]'`. Migration thêm kiểu trạng thái, bảng riêng và các chỉ mục. Giữ nguyên hồ sơ, lô chuyển, tệp và kết quả cũ. Không dùng lệnh đồng bộ schema tự động cho cơ sở dữ liệu đang vận hành.
4. Bật thử một phạm vi thống nhất trên mọi tiến trình API. Xác nhận luồng hỏi, xem tệp, phản hồi, đóng, lưu điểm và kết luận hồ sơ khác trong cùng đợt. Theo dõi lỗi và thời gian tải danh sách. Mở rộng sau khi đối chiếu số hồ sơ, liên kết tệp, kết quả và nhật ký.

## Cấu hình

`SCHOOL_CITY_EXPLANATIONS` là mảng JSON. Mỗi phần tử gồm `seasonId`, `track` (INDIVIDUAL, COLLECTIVE hoặc WHITE_BIRD), `unitIds` là mảng mã đầu mối lô chuyển, `opensAt` và `closesAt` theo ISO 8601 có múi giờ, ví dụ `+07:00`. Máy chủ nhận từ thời điểm mở đến trước thời điểm đóng. Để nhận hết ngày, đặt giờ đóng bằng 00 giờ ngày kế tiếp. Cấu hình sai hoặc lặp cùng mùa, chương trình và đơn vị sẽ tắt phạm vi giải trình. Kiểm tra cấu hình trước khi thay đổi.

Sau khi mở, luồng yêu cầu bổ sung minh chứng cũ ở cấp Thành phố bị khóa trong phạm vi đã bật. Hạn phản hồi của mỗi yêu cầu là mốc sớm hơn giữa hạn ghi khi tạo và hạn cấu hình hiện tại. Hết hạn vẫn cho Thành phố xử lý các yêu cầu tồn.

Khi cần dừng nhận yêu cầu và phản hồi mới, đặt `SCHOOL_CITY_EXPLANATIONS_PAUSED=true` và giữ nguyên danh sách phạm vi. Cán bộ vẫn xem được lịch sử và Thành phố có thể xử lý câu trả lời hoặc yêu cầu đã quá hạn. Xóa phạm vi khỏi cấu hình sẽ ẩn hộp thư và bỏ kiểm tra yêu cầu tồn của phạm vi đó. Không xóa phạm vi khi còn yêu cầu cần xử lý.
