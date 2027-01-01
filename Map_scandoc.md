# Bản đồ dự án: scandoc

Ứng dụng quét tài liệu & ghép PDF chạy trực tiếp trên trình duyệt (100% phía người dùng, không gửi dữ liệu lên máy chủ).

## 1. Cấu trúc thư mục dự án
- `index.html`: Giao diện chính và toàn bộ luồng nhập ảnh, sắp xếp trang, bộ lọc màu/đen trắng, kính lúp kéo tay 4 góc, xuất ảnh/PDF.
- `edge-detector.js`: Module tách riêng xử lý tự bắt viền tài liệu và nắn thẳng phối cảnh 4 góc bằng OpenCV.js theo cơ chế nạp lười (chỉ tải khi cần để mở ứng dụng nhanh).
- `lib/`: Thư mục chứa thư viện nội bộ kèm giấy phép gốc:
  - `opencv.js` và `LICENSE-opencv.txt` (OpenCV 4.10.0)
  - `jspdf.umd.min.js` và `LICENSE-jspdf.txt` (jsPDF 2.5.1)
- `Map_scandoc.md`: Bản đồ dự án này (đồng bộ lên thư mục `GOOGLE ANTIGRAVITY` trên Google Drive, không đồng bộ `.git`).

## 2. Thanh tiêu đề trên cùng
- **Chuyển chế độ toàn cục (Ghép PDF gốc / Chế độ Scan):** Nằm ở giữa thanh trên cùng (trên điện thoại nằm đầu danh sách trang). Chọn giữ nguyên ảnh gốc không cắt lọc, hoặc tự động tẩy nền trắng khi thêm ảnh mới.
- **Chụp ảnh:** Mở camera điện thoại/máy tính để thêm trang.
- **Thêm ảnh:** Chọn một hoặc nhiều ảnh từ máy cùng lúc.
- **Xuất PDF:** Mở hộp thoại chọn tên file, khổ giấy (tự động / A4 dọc / A4 ngang) và mức nén (Nhẹ / Cân bằng / Nét cao) để tải PDF.

## 3. Cột trái — Danh sách trang (trên điện thoại nằm phía dưới)
- Hiển thị ảnh thu nhỏ các trang đã thêm cùng số thứ tự và tên bộ lọc đang áp dụng.
- **Nút mũi tên Lên / Xuống:** Đổi vị trí trang trong file PDF.
- **Nút Xóa từng trang / Xóa hết:** Bỏ trang khỏi danh sách.

## 4. Màn hình chính — Chỉnh sửa trang đang chọn
- **Khi chưa có ảnh:** Hiện màn hình chào với 2 nút chụp camera / chọn nhiều ảnh; đồng thời hỗ trợ kéo thả nhiều ảnh hoặc dán bằng phím tắt Ctrl+V.
- **Thanh công cụ phía trên khung ảnh:**
  - **Bộ lọc & Xem trước:** Xem kết quả sau cắt và chỉnh bộ lọc.
  - **Cắt & Nắn 4 góc:** Mở khung 4 góc kéo tay kèm kính lúp phóng to điểm neo; bắt đầu nạp ngầm OpenCV.js ở nền mà không làm đơ giao diện.
  - **Xoay trái 90° / Xoay phải 90°:** Xoay ảnh trang hiện tại.
  - **Lưu ảnh:** Tải riêng trang đang xem về máy dưới dạng ảnh JPG.

## 5. Thanh điều khiển phía dưới — Chế độ Bộ lọc & Xem trước
- **4 nút bộ lọc:** Gốc (Không lọc), Tẩy nền (Giữ màu bút/dấu mộc), Đen trắng sắc nét, Xám tài liệu (xử lý trực tiếp bằng Canvas/JS thuần).
- **Áp dụng cho tất cả trang:** Sao chép bộ lọc và mức kéo hiện tại sang toàn bộ danh sách trang.
- **2 thanh trượt:** Ngưỡng trắng và Đậm nét / Tương phản.

## 6. Thanh điều khiển phía dưới — Chế độ Cắt & Nắn 4 góc
- **Tự bắt viền:** Gọi module `edge-detector.js` nạp lười `lib/opencv.js`, thu nhỏ bản tạm để dò nhanh viền giấy, chọn tứ giác lồi lớn nhất (tối thiểu ~15% khung hình) và sắp xếp chuẩn 4 góc Trên-Trái, Trên-Phải, Dưới-Phải, Dưới-Trái. Nếu mất mạng, chưa tải được thư viện hoặc không thấy viền rõ ràng, ứng dụng tự quay về khung 4 góc mặc định để kéo tay.
- **Đặt lại 4 góc:** Đưa 4 điểm neo về sát mép ảnh.
- **Bỏ qua cắt (Giữ nguyên):** Giữ nguyên ảnh gốc không cắt viền và quay về màn hình xem trước.
- **Xác nhận cắt:** Nắn phẳng phối cảnh bằng OpenCV.js khi đã sẵn sàng (tự dự phòng về thuật toán JS thuần nếu OpenCV chưa nạp), giới hạn cạnh dài tối đa 2000 px để chữ nét mà PDF nhẹ, đồng thời tự giải phóng bộ nhớ OpenCV sau mỗi lần xử lý.
