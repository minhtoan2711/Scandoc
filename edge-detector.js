/**
 * OpenCVEdgeDetector — Module dò viền tài liệu & nắn thẳng phối cảnh 4 góc
 * - Gọi trực tiếp OpenCV.js (không dùng jscanify)
 * - Nạp lười (lazy load) từ ./lib/opencv.js để ứng dụng mở nhanh
 * - Tự giải phóng toàn bộ cv.Mat và cv.MatVector trong try...finally tránh tràn RAM
 */
(function (global) {
    'use strict';

    const DEFAULT_CONFIG = {
        opencvSrc: './lib/opencv.js',
        loadTimeoutMs: 25000,
        detectMaxLongSide: 720,   // Thu nhỏ cạnh dài 600-800 px để dò nhanh
        minAreaRatio: 0.15,       // Diện tích tứ giác tối thiểu ~15% khung hình
        warpMaxLongSide: 2000,    // Giới hạn cạnh dài 1600-2200 px để chữ nét mà PDF nhẹ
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
        if (ordered.length !== 4) return false;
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
     * Dò 4 góc tài liệu trên canvas ảnh gốc bằng OpenCV.js:
     * Downscale (720px) -> Grayscale -> GaussianBlur -> Canny -> Dilate/MorphClose -> findContours -> approxPolyDP
     * Chọn tứ giác lồi lớn nhất >= 15% diện tích khung hình.
     *
     * @param {HTMLCanvasElement} sourceCanvas
     * @param {Object} [options]
     * @returns {Promise<{corners: Array<{x:number,y:number}>, pixelCorners: Array<{x:number,y:number}>, areaRatio: number} | null>}
     */
    async function detectDocumentCorners(sourceCanvas, options = {}) {
        const cv = await ensureOpenCV(options);
        const maxSide = options.detectMaxLongSide || DEFAULT_CONFIG.detectMaxLongSide;
        const minAreaRatio = options.minAreaRatio ?? DEFAULT_CONFIG.minAreaRatio;

        const origW = sourceCanvas.width;
        const origH = sourceCanvas.height;
        const longSide = Math.max(origW, origH);
        const scale = longSide > maxSide ? maxSide / longSide : 1;

        const detectW = Math.max(1, Math.round(origW * scale));
        const detectH = Math.max(1, Math.round(origH * scale));

        // Tạo bản tạm đã thu nhỏ để dò nhanh
        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = detectW;
        tempCanvas.height = detectH;
        const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
        tempCtx.drawImage(sourceCanvas, 0, 0, detectW, detectH);

        const minArea = detectW * detectH * minAreaRatio;

        let src = null;
        let gray = null;
        let blurred = null;
        let edges = null;
        let kernel = null;
        let dilated = null;
        let morphed = null;
        let contours = null;
        let hierarchy = null;

        try {
            src = cv.imread(tempCanvas);
            gray = new cv.Mat();
            blurred = new cv.Mat();
            edges = new cv.Mat();
            dilated = new cv.Mat();
            morphed = new cv.Mat();
            contours = new cv.MatVector();
            hierarchy = new cv.Mat();

            // 1. Chuyển xám & làm mờ giảm nhiễu
            cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
            cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);

            // 2. Dò cạnh Canny
            cv.Canny(blurred, edges, 60, 160);

            // 3. Dilate + Morphology Close để nối liền viền giấy bị đứt
            kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
            cv.dilate(edges, dilated, kernel, new cv.Point(-1, -1), 1);
            cv.morphologyEx(dilated, morphed, cv.MORPH_CLOSE, kernel);

            // 4. Tìm đường bao
            cv.findContours(morphed, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

            let bestQuad = null;
            let bestArea = 0;

            for (let i = 0; i < contours.size(); i++) {
                let cnt = null;
                let approx = null;
                try {
                    cnt = contours.get(i);
                    const area = cv.contourArea(cnt);
                    if (area < minArea || area <= bestArea) continue;

                    const peri = cv.arcLength(cnt, true);
                    approx = new cv.Mat();
                    cv.approxPolyDP(cnt, approx, 0.02 * peri, true);

                    if (approx.rows === 4 && cv.isContourConvex(approx)) {
                        const rawPts = [];
                        for (let j = 0; j < 4; j++) {
                            rawPts.push({
                                x: approx.data32S[j * 2],
                                y: approx.data32S[j * 2 + 1],
                            });
                        }
                        const ordered = orderQuadPoints(rawPts);
                        if (isValidQuad(ordered)) {
                            bestArea = area;
                            bestQuad = ordered;
                        }
                    }
                } finally {
                    if (approx) approx.delete();
                    if (cnt) cnt.delete();
                }
            }

            if (!bestQuad) {
                return null;
            }

            // Nhân ngược tỷ lệ về kích thước ảnh gốc
            const pixelCorners = bestQuad.map(p => ({
                x: Math.max(0, Math.min(origW, p.x / scale)),
                y: Math.max(0, Math.min(origH, p.y / scale)),
            }));

            const corners = pixelCorners.map(p => ({
                x: p.x / origW,
                y: p.y / origH,
            }));

            return {
                corners,
                pixelCorners,
                areaRatio: bestArea / (detectW * detectH),
            };
        } finally {
            if (src) src.delete();
            if (gray) gray.delete();
            if (blurred) blurred.delete();
            if (edges) edges.delete();
            if (kernel) kernel.delete();
            if (dilated) dilated.delete();
            if (morphed) morphed.delete();
            if (contours) contours.delete();
            if (hierarchy) hierarchy.delete();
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
