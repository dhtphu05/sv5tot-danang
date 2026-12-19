# OCR chạy nền cho thẩm định Thành phố

## Phạm vi

Tiến trình riêng xử lý minh chứng của SV5T cá nhân, Tập thể SV5T và Giải thưởng 9/1. Hồ sơ phải thuộc danh sách đã chuyển của đơn vị còn hoạt động, đúng mùa đang mở và còn ở vòng Thành phố. Bản nháp, hồ sơ chờ trường chuyển và hồ sơ đã kết thúc thẩm định được loại trừ. Cán bộ vẫn xem và chấm hồ sơ được khi AI chưa chạy hoặc gặp lỗi.

API dùng phiên đăng nhập của cán bộ Thành phố đang hoạt động. `GET /api/v2/city-ai/:track/:applicationId` chỉ đọc tiến độ và kết quả đúng phiên bản. `POST /api/v2/city-ai/:track/:applicationId/retry` nhận nội dung rỗng, chỉ đưa tệp lỗi hiện tại trở lại hàng đợi. Giá trị `track` là `INDIVIDUAL`, `COLLECTIVE` hoặc `WHITE_BIRD`. Hai API này không nhận đường dẫn tệp từ trình duyệt.

## Bật thử nghiệm

Mặc định tắt. Bật tiến trình với khóa thật sẽ gửi tệp và thông tin đối chiếu đến dịch vụ OCR đã cấu hình và có thể phát sinh chi phí cho cả hồ sơ cũ. Kiểm tra quyền xử lý dữ liệu, hạn mức và số hồ sơ của đơn vị thí điểm trước khi bật.

1. Đối chiếu lịch sử migration với cơ sở dữ liệu đích. Xem xét riêng mọi migration khác đang chờ. Migration `20261219010000_city_ai_jobs` chỉ tạo bảng `CityAiJob`, các ràng buộc và chỉ mục cho bảng này. Tạo lại Prisma Client khi dựng bản phát hành.
2. Dùng cùng bản mã, cấu hình PostgreSQL và phạm vi bên dưới cho API và tiến trình OCR. Tiến trình chạy từ thư mục `backend`, nhận biến môi trường từ trình quản lý tiến trình hoặc `backend/.env`. Cần `BACKEND_DATABASE_MODE=online`, quyền đọc kho R2 tương ứng, `OPENAI_API_KEY` và mô hình hỗ trợ ảnh, PDF và đầu ra có cấu trúc. Giữ khóa trong kho bí mật.
3. Đặt `CITY_AI_ENABLED=true`, `CITY_AI_SEASON_ID` bằng ID mùa xét và `CITY_AI_UNIT_IDS` bằng ID đơn vị thí điểm. Có thể nhập nhiều ID cách nhau bằng dấu phẩy. **Bỏ trống danh sách đơn vị sẽ bao gồm toàn bộ đơn vị trong mùa.**
4. Khởi chạy một tiến trình riêng bằng `npm --prefix backend run city-ai:worker` ở thư mục gốc. API không tự khởi chạy tiến trình này. Kiểm tra nhật ký đợt quét và số lượng tệp đã xử lý trước khi mở rộng.
5. Mở hồ sơ với tài khoản Thành phố. Kiểm tra tiến độ, kết quả từng tệp, trạng thái chấm và quyền giải trình. Khi tính năng tắt hoặc đơn vị ngoài phạm vi, API trả `enabled: false`. Mở trang thẩm định ở chế độ backend không tự quét toàn bộ minh chứng.

## Theo dõi

Tiến trình kiểm tra đợt chuyển mới và cập nhật mỗi phút. Nó đối chiếu lại toàn bộ hồ sơ trong phạm vi khi khởi động và mỗi 30 phút. Mỗi khóa gồm hồ sơ, vị trí kê khai, phiên bản tệp và nội dung đối chiếu. Thay đổi điểm chấm hoặc số phiên bản hồ sơ đơn thuần không buộc đọc lại tệp. Kết quả cũ có khóa khác sẽ không hiển thị cho tệp mới.

Tối đa hai tệp chạy đồng thời. Tệp hỗ trợ gồm PDF, JPEG, PNG và WebP tối đa 15 MiB. Khi một tệp lỗi, hệ thống thử tối đa ba lần, các lần sau cách 30 giây và 2 phút. Tác vụ gián đoạn có thể được nhận lại sau khi hết hạn giữ chỗ 3 phút. Nếu tiến trình dừng sau khi nhà cung cấp nhận tệp và trước khi ghi kết quả, lần thử sau có thể phát sinh thêm chi phí. Khi dịch vụ bị giới hạn, từ chối xác thực hoặc mất kết nối, hàng đợi của mùa tạm nghỉ 5 phút. Nếu lỗi kéo dài, dừng tiến trình và kiểm tra cấu hình.

Truy vấn chỉ đọc dưới đây thống kê tác vụ, bao gồm cả phiên bản cũ. Số này không phải số hồ sơ.

```sql
SELECT "seasonId", "unitId", track, status, count(*) AS files, max("updatedAt") AS last_update
FROM "CityAiJob"
GROUP BY "seasonId", "unitId", track, status
ORDER BY 1, 2, 3, 4;
```

Bảng chứa kết quả OCR có thể có dữ liệu cá nhân. Hạn chế quyền đọc và áp dụng quy trình lưu giữ dữ liệu của mùa xét. Bảng không lưu nội dung tệp gốc, URL ký sẵn hoặc khóa API. Hàng đợi không ghi vào hồ sơ, minh chứng, giải trình hoặc kết quả chấm.

## Tạm dừng

Gửi SIGTERM cho tiến trình OCR và cho phép các tác vụ đang chạy hoàn thành. Đặt `CITY_AI_ENABLED=false` rồi nạp lại cấu hình API để ẩn tính năng. Giữ bảng để có thể khởi động lại với kết quả đã lưu. Nếu API vẫn bật trong khi tiến trình dừng, các tệp chưa xử lý sẽ tiếp tục hiện đang chờ.
