# OCR minh chứng cho cán bộ Thành phố

## Phạm vi và quyền quyết định

Tiến trình riêng đọc các tệp của SV5T cá nhân, Tập thể SV5T và Giải thưởng 9/1 đã được đơn vị chuyển lên Thành phố. Hệ thống kiểm tra lại mùa, đơn vị, hồ sơ, vị trí kê khai và phiên bản tệp trước khi mở. Bản nháp, hồ sơ chưa chuyển và hồ sơ đã hoàn tất xét Thành phố được loại trừ.

Cán bộ tự chấm và kết luận. Trong chế độ kết nối máy chủ, AI chỉ hiển thị nhận xét theo tệp. Không có nút áp dụng Đạt hàng loạt hoặc điểm AI tổng hợp giả lập. Cán bộ vẫn mở tệp, chấm và xử lý giải trình khi OCR bị tắt, chậm hoặc lỗi.

- GPA cần điểm cả năm kèm thang điểm rõ ràng và thông tin đối chiếu. Tệp cá nhân thiếu mã sinh viên chuyển sang Cần kiểm tra thêm.
- TT02 và TT03 cần tử số và tổng số khớp với kê khai. Tỷ lệ yêu cầu lần lượt là 100% và ít nhất 20%.
- Với WB02 Truyền lửa, chỉ đối chiếu tự động khi có chức vụ, loại đơn vị và mốc thời gian đủ rõ. Các tháng trùng chỉ tính một lần. Tệp không thể chứng minh đủ 24 tháng hoặc nhiệm kỳ đang mở cần cán bộ kiểm tra.
- Một minh chứng có thể chỉ phản ánh một phần của cả tiêu chí. Cán bộ đối chiếu tất cả tệp với quy chế, đặc biệt khi nhiều hoạt động, nhiều nhiệm kỳ, chức vụ khác hoặc nội dung định tính.

## Chuẩn bị thí điểm

Mặc định tắt. Đối chiếu các migration đang chờ trước khi phát hành. `20261219010000_city_ai_jobs` tạo hàng đợi, `20261219020000_city_ai_usage_guardrails` chỉ tạo hai bảng theo dõi OCR. Dựng lại Prisma Client cùng bản mã. Không dùng `db push` để cập nhật hệ thống đang vận hành.

Dùng cùng phiên bản, cơ sở dữ liệu và các cấu hình phạm vi sau cho API và tiến trình OCR.

| Biến | Giá trị |
| --- | --- |
| `CITY_AI_ENABLED` | Chỉ `true` mới bật. |
| `CITY_AI_SEASON_ID` | ID mùa xét đang hoạt động. |
| `CITY_AI_UNIT_IDS` | ID đơn vị sơ tuyển, phân cách bằng dấu phẩy. Trống hoặc có ký tự đại diện `*` riêng lẻ sẽ vô hiệu hóa OCR. |
| `CITY_AI_APPLICATION_IDS` | Nên ghi rõ 5–10 mã hồ sơ đã được phép thí điểm, phân cách bằng dấu phẩy. Bỏ trống sẽ bao gồm cả hồ sơ cũ đủ điều kiện của các đơn vị đã chọn. |
| `CITY_AI_DAILY_MAX_CALLS` | Số lượt tối đa trong ngày, số nguyên dương tối đa 6 chữ số. |
| `CITY_AI_DAILY_BUDGET_CENTS` | Ngân sách ước tính theo cent USD mỗi ngày, từ 53 đến 999999. |

Thiếu mùa, đơn vị hoặc một trong hai hạn mức sẽ tắt OCR. Chỉ cung cấp `CITY_AI_API_KEY` qua kho bí mật cho tiến trình OCR. Dùng khóa riêng, khác `OPENAI_API_KEY` của trợ lý văn bản. Hai API văn bản thủ công `/ask` và `/dossier-summary` nằm ngoài ngân sách OCR. Không dùng chung khóa hoặc đặt khóa OCR trong biến frontend. Tiến trình cần `BACKEND_DATABASE_MODE=online`, quyền đọc kho tương ứng, `OPENAI_MODEL=gpt-5` và `OPENAI_BASE_URL=https://api.openai.com/v1`.

Kiểm tra quyền xử lý dữ liệu trước khi khởi chạy. Gọi `npm --prefix backend run city-ai:worker` ở thư mục gốc sau khi cấu hình. API không tự khởi động worker. Đối chiếu thủ công các tệp thí điểm, chi phí, độ trễ API và kết quả chấm trước khi mở rộng.

## Dữ liệu và thời hạn lưu

Tiến trình gửi nguyên tệp và nhãn tiêu chí cố định qua API. Bản thân tài liệu có thể chứa dữ liệu cá nhân. Tên tệp, nội dung kê khai, tên người và MSSV không được chèn thêm vào lời nhắc. Hệ thống đối chiếu tại máy chủ và chỉ lưu thông tin có cấu trúc cùng nhận xét do mã nguồn tạo. Không lưu nguyên phản hồi, tệp gốc, đường dẫn ký sẵn hoặc khóa API trong kết quả AI. Cấu hình `store: false` vẫn cần đi kèm kiểm tra [chính sách dữ liệu của nhà cung cấp](https://developers.openai.com/api/docs/guides/your-data).

Sau 30 ngày, API ẩn kết quả. Lần quét toàn bộ kế tiếp của worker xóa nội dung kết quả đã hết hạn trên bảng OCR, giữ khóa để tránh gửi lại cùng tệp. Khi tiến trình bị dừng lâu, việc dọn dữ liệu chờ tới lần chạy kế tiếp. Hạn chế quyền đọc bảng và xử lý riêng bản sao lưu, bộ nhớ đệm cũ nếu còn trên máy chủ. Các API đọc bộ nhớ đệm và OCR trực tiếp cũ đã ngừng phục vụ.

## Hạn mức và theo dõi

Tối đa hai tác vụ cùng lúc. Tệp tối đa 15 MiB, hỗ trợ PDF, JPEG, PNG và WebP. Kiểm tra PDF trong tiến trình riêng, bỏ qua tệp lỗi, mã hóa hoặc quá 10 trang. Giới hạn này chỉ áp dụng cho AI. Tệp gốc vẫn được giữ nguyên.

PostgreSQL giữ chỗ theo ngày Việt Nam cho tất cả loại hồ sơ và tiến trình dùng chung database. Cùng một tệp ở hai mục kê khai có thể cần hai lượt đối chiếu. Đổi kết quả chấm hoặc chỉ tăng số phiên bản hồ sơ không gây gửi lại tệp. Khi thay đổi phiên bản quy tắc OCR, kết quả cũ không được tái sử dụng.

Mỗi lượt tạm giữ 525.000 micro-USD theo [giá chuẩn GPT-5](https://developers.openai.com/api/docs/models/gpt-5) và giới hạn 400.000 token đầu vào cùng 2.500 token đầu ra. Sau khi nhận số token hợp lệ, hệ thống tính lại phần đã dùng và trả phần dư. Khi chắc chắn chưa gọi dịch vụ, hệ thống trả cả lượt và tiền tạm giữ. Khi mất kết nối hoặc thiếu dữ liệu tính phí, khoản tạm giữ được giữ nguyên. Số ước tính có thể khác hóa đơn. Kiểm tra lại đơn giá trước khi bật và khi nhà cung cấp thay đổi giá.

Tiến trình quét khi khởi động, kiểm tra đợt chuyển mới khoảng mỗi phút khi bận và lùi dần đến 10 phút khi rảnh. Đối chiếu toàn bộ mỗi 6 giờ. Mỗi tệp tối đa ba lượt tự động và một lượt thử lại thủ công. Lỗi dịch vụ làm hàng đợi tạm dừng 5 phút trước lượt thử tự động tiếp theo. Tác vụ mất kết nối có thể được nhận lại sau 3 phút và phát sinh phí nếu dịch vụ đã nhận tệp.

Các truy vấn chỉ đọc sau giúp đối chiếu số tác vụ, chi phí gồm cả khoản đang giữ và lần hoạt động gần nhất của worker.

```sql
SELECT "seasonId", "unitId", track, status, count(*) AS jobs, max("updatedAt") AS last_update
FROM "CityAiJob"
GROUP BY "seasonId", "unitId", track, status
ORDER BY 1, 2, 3, 4;

SELECT day, reservations, measured, "inputTokens", "outputTokens",
       "costMicros" / 1000000.0 AS reserved_and_estimated_usd
FROM "CityAiDailyUsage" ORDER BY day DESC LIMIT 7;

SELECT "scopeId", "lastSeenAt" FROM "CityAiWorkerState" ORDER BY "lastSeenAt" DESC;
```

Chỉ cán bộ Thành phố có phiên hợp lệ được đọc `GET /api/v2/city-ai/:track/:applicationId` và thử lại qua `POST /api/v2/city-ai/:track/:applicationId/retry` với nội dung rỗng. Ba giá trị `track` là `INDIVIDUAL`, `COLLECTIVE`, `WHITE_BIRD`. Khi còn tác vụ chờ, `pauseReason` có thể báo hết hạn mức (`BUDGET`), dịch vụ gián đoạn (`PROVIDER`) hoặc không thấy worker cùng cấu hình hoạt động trong 15 phút (`WORKER`).

## Tạm dừng

Gửi SIGTERM cho các tiến trình OCR và cho phép các tác vụ đang chạy hoàn thành. Đặt `CITY_AI_ENABLED=false` rồi nạp lại cấu hình cả API và worker. Chỉ tắt ở API sẽ không dừng một worker đang chạy riêng. Giữ bảng để bảo toàn hạn mức trong ngày và kết quả đã có. Không cần hoàn tác chấm điểm hoặc di chuyển tệp.
