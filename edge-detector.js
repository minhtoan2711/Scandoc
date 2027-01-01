/**
 * OpenCVEdgeDetector — Module dò viền tài liệu & nắn thẳng phối cảnh 4 góc
 * - Gọi trực tiếp OpenCV.js (không dùng jscanify)
 * - Nạp lười (lazy load) từ ./lib/opencv.js để ứng dụng mở nhanh
 * - Kết hợp nhánh phân ngưỡng Otsu (gộp chữ/bảng thành khối liền) + Canny, dùng RETR_EXTERNAL
 * - Tự giải phóng toàn bộ cv.Mat và cv.MatVector trong try...finally tránh tràn RAM
 */
(function (global) {
    'use strict';

    const DEFAULT_CONFIG = {
        opencvSrc: './lib/opencv.js',
        loadTimeoutMs: 25000,
        detectMaxLongSide: 720,   // Thu nhỏ cạnh dài 600-800 px để dò nhanh
        minAreaRatio: 0.15,       // Bỏ qua contour quá nhỏ (<15% khung hình)
        maxAreaRatio: 0.98,       // Bỏ qua contour chiếm gần trọn khung hình (>98%)
        warpMaxLongSide: 2000,    // Giới hạn cạnh dài 1600-2200 px để chữ nét mà PDF nhẹ
        approxEpsilons: [0.02, 0.025, 0.03, 0.035, 0.04, 0.05],
    };

    let loadPromise = null;
    let isLoaded = false;

    function isOpenCVReady() {
        return Boolean(
            global.cv &&
            typeof global.cv.Mat === 'function' &&
            typeof global.cv.getPerspectiveTransform === 'function' &&
            typeof global.cv.warpPerspective === 'function'
        );
    }

    function waitForRuntime(resolve, reject, timeoutMs) {
        if (isOpenCVReady()) {
            isLoaded = true;
            resolve(global.cv);
            return;
        }

        const startTime = Date.now();
        let settled = false;

        const finish = (err) => {
            if (settled) return;
            settled = true;
            clearInterval(timer);
            if (err) {
                loadPromise = null;
                reject(err);
            } else {
                isLoaded = true;
                resolve(global.cv);
            }
        };

        // OpenCV.js có thể khởi tạo qua callback onRuntimeInitialized
        if (global.cv && typeof global.cv === 'object') {
            const prevInit = global.cv.onRuntimeInitialized;
            global.cv.onRuntimeInitialized = function () {
                if (typeof prevInit === 'function') prevInit();
                finish(null);
            };
        }

        const timer = setInterval(() => {
            if (isOpenCVReady()) {
                finish(null);
            } else if (Date.now() - startTime > timeoutMs) {
                finish(new Error('Quá thời gian khởi tạo OpenCV.js'));
            }
        }, 50);
    }

    /**
     * Nạp lười OpenCV.js từ đường dẫn tương đối ./lib/opencv.js.
     * Nếu lỗi mạng hoặc thiếu file sẽ reject để giao diện tự quay về kéo tay.
     */
    function ensureOpenCV(options = {}) {
        if (isLoaded && isOpenCVReady()) {
            return Promise.resolve(global.cv);
        }
        if (loadPromise) {
            return loadPromise;
        }

        const src = options.opencvSrc || DEFAULT_CONFIG.opencvSrc;
        const timeoutMs = options.loadTimeoutMs || DEFAULT_CONFIG.loadTimeoutMs;

        loadPromise = new Promise((resolve, reject) => {
            if (isOpenCVReady()) {
                isLoaded = true;
                resolve(global.cv);
                return;
            }

            const existingScript = document.querySelector(`script[data-opencv-loader="true"]`);
            if (existingScript) {
                waitForRuntime(resolve, reject, timeoutMs);
                return;
            }

            const script = document.createElement('script');
            script.src = src;
            script.async = true;
            script.defer = true;
            script.dataset.opencvLoader = 'true';

            const timeoutId = setTimeout(() => {
                loadPromise = null;
                script.remove();
                reject(new Error('Tải ./lib/opencv.js quá lâu (có thể mất mạng hoặc thiếu file).'));
            }, timeoutMs);

            script.onload = () => {
                clearTimeout(timeoutId);
                // Một số bản OpenCV.js gán window.cv là Promise
                if (global.cv && typeof global.cv.then === 'function') {
                    global.cv.then((resolvedCv) => {
                        global.cv = resolvedCv;
                        isLoaded = true;
                        resolve(global.cv);
                    }).catch((err) => {
                        loadPromise = null;
                        reject(err);
                    });
                } else {
                    waitForRuntime(resolve, reject, timeoutMs);
                }
            };

            script.onerror = () => {
                clearTimeout(timeoutId);
                loadPromise = null;
                script.remove();
                reject(new Error('Không tìm thấy hoặc không tải được ./lib/opencv.js.'));
            };

            document.head.appendChild(script);
        });

        return loadPromise;
    }

    /**
     * Sắp xếp 4 đỉnh theo thứ tự chuẩn:
     * [Trên-Trái (TL), Trên-Phải (TR), Dưới-Phải (BR), Dưới-Trái (BL)]
     */
    function orderQuadPoints(points) {
        const sums = points.map(p => p.x + p.y);
        const diffs = points.map(p => p.y - p.x);

        const tl = points[sums.indexOf(Math.min(...sums))];
        const br = points[sums.indexOf(Math.max(...sums))];
        const tr = points[diffs.indexOf(Math.min(...diffs))];
        const bl = points[diffs.indexOf(Math.max(...diffs))];

        return [tl, tr, br, bl];
    }

    /**
     * Kiểm tra 4 điểm sắp xếp tạo thành tứ giác không bị suy biến / chồng chéo
     */
    function isValidQuad(ordered, minDist = 12) {
        if (!ordered || ordered.length !== 4) return false;
        const unique = new Set(ordered.map(p => `${Math.round(p.x)}_${Math.round(p.y)}`));
        if (unique.size < 4) return false;
        for (let i = 0; i < 4; i++) {
            const a = ordered[i];
            const b = ordered[(i + 1) % 4];
            if (Math.hypot(b.x - a.x, b.y - a.y) < minDist) return false;
        }
        return true;
    }

    /**
     * Đọc danh sách điểm {x, y} từ cv.Mat dạng contour/approx/hull (CV_32SC2)
     */
    function readContourPoints(mat) {
        const pts = [];
        for (let j = 0; j < mat.rows; j++) {
            pts.push({
                x: mat.data32S[j * 2],
                y: mat.data32S[j * 2 + 1],
            });
        }
        return pts;
    }

    /**
     * Tính 4 góc của hình chữ nhật xoay nhỏ nhất (minAreaRect)
     */
    function getRotatedRectCorners(cv, rect) {
        if (cv.RotatedRect && typeof cv.RotatedRect.points === 'function') {
            return cv.RotatedRect.points(rect).map(p => ({ x: p.x, y: p.y }));
        }
        const cx = rect.center.x;
        const cy = rect.center.y;
        const hw = rect.size.width / 2;
        const hh = rect.size.height / 2;
        const rad = (rect.angle * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const local = [
            { x: -hw, y: -hh },
            { x: hw, y: -hh },
            { x: hw, y: hh },
            { x: -hw, y: hh },
        ];
        return local.map(p => ({
            x: cx + p.x * cos - p.y * sin,
            y: cy + p.x * sin + p.y * cos,
        }));
    }

    /**
     * Thử xấp xỉ đa giác thành tứ giác lồi qua nhiều mức epsilon (0.02..0.05 * chu vi).
     */
    function tryApproxQuad(cv, contourMat, epsilons) {
        const peri = cv.arcLength(contourMat, true);
        if (peri <= 0) return null;

        for (let k = 0; k < epsilons.length; k++) {
            let approx = null;
            try {
                approx = new cv.Mat();
                cv.approxPolyDP(contourMat, approx, epsilons[k] * peri, true);
                if (approx.rows === 4 && cv.isContourConvex(approx)) {
                    const ordered = orderQuadPoints(readContourPoints(approx));
                    if (isValidQuad(ordered)) {
                        return ordered;
                    }
                }
            } finally {
                if (approx) approx.delete();
            }
        }
        return null;
    }

    /**
     * Trích xuất tứ giác tốt nhất từ 1 contour lớn nhất:
     * 1) approxPolyDP nhiều mức epsilon (0.02 -> 0.05)
     * 2) Fallback sang convexHull (approxPolyDP trên hull, hoặc lấy 4 cực trị TL/TR/BR/BL)
     * 3) Fallback sang minAreaRect
     */
    function extractQuadFromContour(cv, cnt, epsilons) {
        // 1. Thử xấp xỉ trực tiếp
        const directQuad = tryApproxQuad(cv, cnt, epsilons);
        if (directQuad) {
            return { quad: directQuad, quality: 3, fit: 'poly' };
        }

        // 2. Fallback sang convexHull
        let hull = null;
        try {
            hull = new cv.Mat();
            cv.convexHull(cnt, hull, false, true);
            const hullPolyQuad = tryApproxQuad(cv, hull, epsilons);
            if (hullPolyQuad) {
                return { quad: hullPolyQuad, quality: 2, fit: 'hull' };
            }

            if (hull.rows >= 4) {
                const extremeQuad = orderQuadPoints(readContourPoints(hull));
                if (isValidQuad(extremeQuad)) {
                    return { quad: extremeQuad, quality: 1, fit: 'hull_extremes' };
                }
            }
        } finally {
            if (hull) hull.delete();
        }

        // 3. Fallback sang minAreaRect
        const rect = cv.minAreaRect(cnt);
        const rectCorners = orderQuadPoints(getRotatedRectCorners(cv, rect));
        if (isValidQuad(rectCorners)) {
            return { quad: rectCorners, quality: 1, fit: 'minAreaRect' };
        }

        return null;
    }

    /**
     * Tìm đường bao ngoài lớn nhất hợp lệ từ mặt nạ nhị phân (Otsu hoặc Canny)
     * bằng cv.RETR_EXTERNAL để tránh bắt nhầm khung bảng/chữ bên trong trang.
     */
    function findBestQuadFromMask(cv, mask, imgArea, minAreaRatio, maxAreaRatio, epsilons, methodName) {
        const minArea = imgArea * minAreaRatio;
        const maxArea = imgArea * maxAreaRatio;

        let contours = null;
        let hierarchy = null;

        try {
            contours = new cv.MatVector();
            hierarchy = new cv.Mat();

            // Chỉ lấy đường bao ngoài cùng
            cv.findContours(mask, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

            // Lưu chỉ số & diện tích các contour hợp lệ (15% <= diện tích <= 98%)
            const candidates = [];
            for (let i = 0; i < contours.size(); i++) {
                let cnt = null;
                try {
                    cnt = contours.get(i);
                    const area = cv.contourArea(cnt);
                    if (area >= minArea && area <= maxArea) {
                        candidates.push({ index: i, area });
                    }
                } finally {
                    if (cnt) cnt.delete();
                }
            }

            if (candidates.length === 0) return null;

            // Ưu tiên xét từ vùng bao lớn nhất trở xuống
            candidates.sort((a, b) => b.area - a.area);

            let bestResult = null;
            const maxChecks = Math.min(candidates.length, 6);

            for (let k = 0; k < maxChecks; k++) {
                const cand = candidates[k];
                let cnt = null;
                try {
                    cnt = contours.get(cand.index);
                    const extracted = extractQuadFromContour(cv, cnt, epsilons);
                    if (!extracted) continue;

                    const areaRatio = cand.area / imgArea;
                    const current = {
                        quad: extracted.quad,
                        areaRatio,
                        quality: extracted.quality,
                        fit: extracted.fit,
                        method: methodName,
                    };

                    // Ưu tiên tứ giác lồi trực tiếp từ approxPolyDP nếu tìm thấy
                    if (
                        !bestResult ||
                        current.quality > bestResult.quality ||
                        (current.quality === bestResult.quality && current.areaRatio > bestResult.areaRatio)
                    ) {
                        bestResult = current;
                    }

                    // Nếu vùng lớn nhất đã ra tứ giác lồi đẹp (quality 3) thì chọn ngay
                    if (bestResult.quality === 3) {
                        return bestResult;
                    }
                } finally {
                    if (cnt) cnt.delete();
                }
            }

            return bestResult;
        } finally {
            if (contours) contours.delete();
            if (hierarchy) hierarchy.delete();
        }
    }

    /**
     * Dò 4 góc tài liệu trên canvas ảnh gốc bằng OpenCV.js:
     * - Thu nhỏ ảnh tạm (cạnh dài 720px) để dò nhanh
     * - Nhánh 1 (Otsu): GaussianBlur -> threshold(BINARY + OTSU) -> MORPH_CLOSE (gộp chữ/bảng thành khối liền)
     * - Nhánh 2 (Canny): GaussianBlur -> Canny -> dilate -> MORPH_CLOSE
     * - Dùng cv.RETR_EXTERNAL, loại bỏ contour <15% hoặc >98% diện tích
     * - Thử approxPolyDP nhiều mức epsilon (0.02..0.05), fallback sang convexHull / minAreaRect
     * - Sắp xếp [TL, TR, BR, BL] và nhân ngược đúng tỷ lệ (scaleX, scaleY) về ảnh gốc
     *
     * @param {HTMLCanvasElement} sourceCanvas
     * @param {Object} [options]
     * @returns {Promise<{corners: Array<{x:number,y:number}>, pixelCorners: Array<{x:number,y:number}>, areaRatio: number, method: string, fit: string} | null>}
     */
    async function detectDocumentCorners(sourceCanvas, options = {}) {
        const cv = await ensureOpenCV(options);
        const maxSide = options.detectMaxLongSide || DEFAULT_CONFIG.detectMaxLongSide;
        const minAreaRatio = options.minAreaRatio ?? DEFAULT_CONFIG.minAreaRatio;
        const maxAreaRatio = options.maxAreaRatio ?? DEFAULT_CONFIG.maxAreaRatio;
        const epsilons = options.approxEpsilons || DEFAULT_CONFIG.approxEpsilons;

        const origW = sourceCanvas.width;
        const origH = sourceCanvas.height;
        if (!origW || !origH) return null;

        const longSide = Math.max(origW, origH);
        const uniformScale = longSide > maxSide ? maxSide / longSide : 1;

        const detectW = Math.max(1, Math.round(origW * uniformScale));
        const detectH = Math.max(1, Math.round(origH * uniformScale));
        const scaleX = detectW / origW;
        const scaleY = detectH / origH;
        const imgArea = detectW * detectH;

        // Tạo bản tạm đã thu nhỏ để dò nhanh
        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = detectW;
        tempCanvas.height = detectH;
        const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
        tempCtx.drawImage(sourceCanvas, 0, 0, detectW, detectH);

        let src = null;
        let gray = null;
        let blurred = null;
        let otsu = null;
        let otsuKernel = null;
        let otsuClosed = null;
        let edges = null;
        let edgeKernel = null;
        let dilated = null;
        let cannyClosed = null;

        try {
            src = cv.imread(tempCanvas);
            gray = new cv.Mat();
            blurred = new cv.Mat();

            // Chuyển xám & làm mờ giảm nhiễu chung cho cả 2 nhánh
            cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
            cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);

            // Nhánh 1: Phân ngưỡng Otsu + MORPH_CLOSE gộp chữ/bảng bên trong tờ giấy thành khối liền
            otsu = new cv.Mat();
            otsuClosed = new cv.Mat();
            otsuKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9));
            cv.threshold(blurred, otsu, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
            cv.morphologyEx(otsu, otsuClosed, cv.MORPH_CLOSE, otsuKernel, new cv.Point(-1, -1), 2);

            const otsuResult = findBestQuadFromMask(
                cv,
                otsuClosed,
                imgArea,
                minAreaRatio,
                maxAreaRatio,
                epsilons,
                'otsu'
            );

            // Nhánh 2: Canny + dilate + MORPH_CLOSE (song song / dự phòng khi nền gần sáng với giấy)
            edges = new cv.Mat();
            dilated = new cv.Mat();
            cannyClosed = new cv.Mat();
            edgeKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
            cv.Canny(blurred, edges, 60, 160);
            cv.dilate(edges, dilated, edgeKernel, new cv.Point(-1, -1), 1);
            cv.morphologyEx(dilated, cannyClosed, cv.MORPH_CLOSE, edgeKernel);

            const cannyResult = findBestQuadFromMask(
                cv,
                cannyClosed,
                imgArea,
                minAreaRatio,
                maxAreaRatio,
                epsilons,
                'canny'
            );

            // Chọn kết quả tốt nhất giữa Otsu và Canny
            let best = null;
            if (otsuResult && cannyResult) {
                if (otsuResult.quality !== cannyResult.quality) {
                    best = otsuResult.quality > cannyResult.quality ? otsuResult : cannyResult;
                } else {
                    // Cùng độ đẹp: ưu tiên Otsu khi diện tích tương đương hoặc lớn hơn (bắt sát mép giấy)
                    best = otsuResult.areaRatio >= cannyResult.areaRatio * 0.9 ? otsuResult : cannyResult;
                }
            } else {
                best = otsuResult || cannyResult;
            }

            if (!best) {
                return null;
            }

            // Nhân ngược đúng tỷ lệ riêng X/Y về kích thước ảnh gốc
            const pixelCorners = best.quad.map(p => ({
                x: Math.max(0, Math.min(origW, p.x / scaleX)),
                y: Math.max(0, Math.min(origH, p.y / scaleY)),
            }));

            const corners = pixelCorners.map(p => ({
                x: p.x / origW,
                y: p.y / origH,
            }));

            return {
                corners,
                pixelCorners,
                areaRatio: best.areaRatio,
                method: best.method,
                fit: best.fit,
            };
        } finally {
            if (src) src.delete();
            if (gray) gray.delete();
            if (blurred) blurred.delete();
            if (otsu) otsu.delete();
            if (otsuKernel) otsuKernel.delete();
            if (otsuClosed) otsuClosed.delete();
            if (edges) edges.delete();
            if (edgeKernel) edgeKernel.delete();
            if (dilated) dilated.delete();
            if (cannyClosed) cannyClosed.delete();
        }
    }

    /**
     * Nắn phẳng ảnh theo 4 góc bằng OpenCV getPerspectiveTransform + warpPerspective.
     * Giới hạn cạnh dài tối đa (mặc định 2000px) để chữ nét mà file PDF vẫn nhẹ.
     *
     * @param {HTMLCanvasElement} srcCanvas
     * @param {Array<{x:number,y:number}>} srcPts - 4 điểm pixel [TL, TR, BR, BL]
     * @param {Object} [options]
     * @returns {HTMLCanvasElement}
     */
    function warpPerspective(srcCanvas, srcPts, options = {}) {
        if (!isOpenCVReady()) {
            throw new Error('OpenCV.js chưa sẵn sàng để nắn phẳng ảnh.');
        }
        const cv = global.cv;
        const maxLongSide = options.warpMaxLongSide || DEFAULT_CONFIG.warpMaxLongSide;
        const ordered = orderQuadPoints(srcPts);

        // Tính kích thước đích dựa trên chiều dài thực các cạnh
        const topW = Math.hypot(ordered[1].x - ordered[0].x, ordered[1].y - ordered[0].y);
        const botW = Math.hypot(ordered[2].x - ordered[3].x, ordered[2].y - ordered[3].y);
        const leftH = Math.hypot(ordered[3].x - ordered[0].x, ordered[3].y - ordered[0].y);
        const rightH = Math.hypot(ordered[2].x - ordered[1].x, ordered[2].y - ordered[1].y);

        let outW = Math.max(100, Math.round(Math.max(topW, botW)));
        let outH = Math.max(100, Math.round(Math.max(leftH, rightH)));

        // Giới hạn cạnh dài khoảng 1600-2200px (mặc định 2000px)
        const longSide = Math.max(outW, outH);
        if (longSide > maxLongSide) {
            const ratio = maxLongSide / longSide;
            outW = Math.max(100, Math.round(outW * ratio));
            outH = Math.max(100, Math.round(outH * ratio));
        }

        let src = null;
        let dst = null;
        let srcTri = null;
        let dstTri = null;
        let M = null;

        try {
            src = cv.imread(srcCanvas);
            dst = new cv.Mat();

            srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
                ordered[0].x, ordered[0].y,
                ordered[1].x, ordered[1].y,
                ordered[2].x, ordered[2].y,
                ordered[3].x, ordered[3].y,
            ]);

            dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
                0, 0,
                outW - 1, 0,
                outW - 1, outH - 1,
                0, outH - 1,
            ]);

            M = cv.getPerspectiveTransform(srcTri, dstTri);
            cv.warpPerspective(
                src,
                dst,
                M,
                new cv.Size(outW, outH),
                cv.INTER_LINEAR,
                cv.BORDER_CONSTANT,
                new cv.Scalar(255, 255, 255, 255)
            );

            const outCanvas = document.createElement('canvas');
            outCanvas.width = outW;
            outCanvas.height = outH;
            cv.imshow(outCanvas, dst);
            return outCanvas;
        } finally {
            if (src) src.delete();
            if (dst) dst.delete();
            if (srcTri) srcTri.delete();
            if (dstTri) dstTri.delete();
            if (M) M.delete();
        }
    }

    global.OpenCVEdgeDetector = {
        ensureOpenCV,
        isReady: isOpenCVReady,
        detectDocumentCorners,
        warpPerspective,
        orderQuadPoints,
        DEFAULT_CONFIG,
    };
})(window);
