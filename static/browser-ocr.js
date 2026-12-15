const tesseractBase = "https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/";
let loadEngine;
let parserWorker;
let requestId = 0;

function getEngine(status) {
  if (!loadEngine) {
    loadEngine = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `${tesseractBase}tesseract.min.js`;
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    }).then(() => globalThis.Tesseract.createWorker(["chi_tra", "eng"], 1, {
      workerPath: `${tesseractBase}worker.min.js`,
      corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@7.0.0",
      errorHandler: () => {},
      logger: (update) => {
        if (update.status === "recognizing text") {
          status.textContent = `正在辨識圖片… ${Math.round(update.progress * 100)}%`;
        }
      },
    })).catch(() => {
      loadEngine = undefined;
      throw new Error("無法載入辨識引擎，請確認網路後再試。");
    });
  }
  return loadEngine;
}

function parseText(text) {
  parserWorker ??= new Worker(new URL("./recognition-worker.js", import.meta.url));
  const worker = parserWorker;
  const id = ++requestId;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts();
  const date = ["year", "month", "day"].map((name) => parts.find((part) => part.type === name).value).join("-");
  return new Promise((resolve, reject) => {
    const reset = () => {
      clearTimeout(timeout);
      worker.removeEventListener("message", message);
      worker.removeEventListener("error", fail);
    };
    const fail = () => {
      reset();
      worker.terminate();
      if (parserWorker === worker) parserWorker = undefined;
      reject(new Error("無法載入待辦整理功能，請確認網路後再試。"));
    };
    const message = ({ data }) => {
      if (data.id !== id) return;
      if (data.error) {
        fail();
        return;
      }
      reset();
      resolve(data.result);
    };
    const timeout = setTimeout(fail, 90_000);
    worker.addEventListener("message", message);
    worker.addEventListener("error", fail);
    worker.postMessage({ id, text, today: date });
  });
}

async function prepareImage(file) {
  if (file.size > 10 * 1024 * 1024) throw new Error("圖片上傳大小上限為 10 MB。");
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const tag = (start, end) => String.fromCharCode(...header.slice(start, end));
  if (!(header[0] === 0xff && header[1] === 0xd8) &&
      !(header[0] === 0x89 && tag(1, 4) === "PNG") &&
      !(tag(0, 4) === "RIFF" && tag(8, 12) === "WEBP")) {
    throw new Error("請使用 JPG、PNG 或 WebP 圖片。");
  }

  let image;
  let imageUrl;
  try {
    try {
      image = await createImageBitmap(file);
    } catch {
      image = new Image();
      imageUrl = URL.createObjectURL(file);
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
        image.src = imageUrl;
      });
    }
  } catch {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    throw new Error("無法讀取圖片，請重新選擇。");
  }
  try {
    if (image.width * image.height > 25_000_000) throw new Error("圖片最多可使用 2,500 萬像素。");
    const scale = Math.min(1, 2400 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    image.close?.();
    if (imageUrl) URL.revokeObjectURL(imageUrl);
  }
}

// Estimate the upper and lower edges of a bright projection inside a darker photo.
function projectionBounds({ data, width, height }) {
  const bright = (x, y) => {
    const i = (y * width + x) * 4;
    return (data[i] + 2 * data[i + 1] + data[i + 2]) / 4 >= 165;
  };
  let start = 0, bestStart = 0, bestLength = 0;
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x += 4) count += bright(x, y);
    if (count * 4 < width * 0.58) start = y + 1;
    else if (y - start + 1 > bestLength) {
      bestStart = start;
      bestLength = y - start + 1;
    }
  }
  if (bestLength < height * 0.12 || bestLength > height * 0.8) return;
  const mid = bestStart + Math.floor(bestLength * 0.55);
  const points = [];
  const gap = Math.max(3, Math.round(bestLength * 0.035));
  for (let x = 0; x < width; x += Math.max(1, Math.floor(width / 96))) {
    function edge(step) {
      let last = mid;
      for (let y = mid; y >= 0 && y < height && Math.abs(y - last) <= gap; y += step) {
        if (bright(x, y)) last = y;
      }
      return last;
    }
    const top = edge(-1), bottom = edge(1);
    if (top > 0 && bottom < height - 1 && bottom - top >= bestLength * 0.75) {
      points.push({ x, top, bottom });
    }
  }
  if (points.length < 35) return;
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  function fit(key) {
    const half = Math.floor(points.length / 2);
    const slope = median(points.slice(half).map((p, i) =>
      (p[key] - points[i][key]) / (p.x - points[i].x)));
    const offset = median(points.map(p => p[key] - slope * p.x));
    return x => offset + slope * x;
  }
  const top = fit("top"), bottom = fit("bottom");
  const aligned = points.filter(p => Math.abs(p.top - top(p.x)) < gap * 2 &&
    Math.abs(p.bottom - bottom(p.x)) < gap * 2);
  if (aligned.length < points.length * 0.7) return;
  return { left: aligned[0].x, right: aligned.at(-1).x, top, bottom };
}

function projectionImage(image) {
  const context = image.getContext("2d");
  const bounds = projectionBounds(context.getImageData(0, 0, image.width, image.height));
  if (!bounds) return;
  const { left, right, top, bottom } = bounds;
  const canvas = document.createElement("canvas");
  const scale = Math.min(4, 1800 / (right - left), 2400 / (bottom(left) - top(left)));
  canvas.width = Math.round((right - left) * scale);
  canvas.height = Math.max(1, Math.round((bottom(left) - top(left)) * scale));
  const ctx = canvas.getContext("2d");
  // Straighten each column before enlarging the slide for the OCR engine.
  const strip = document.createElement("canvas");
  strip.width = right - left;
  strip.height = canvas.height;
  const columns = strip.getContext("2d");
  for (let x = left; x < right; x++) {
    columns.drawImage(image, x, top(x), 1, Math.max(1, bottom(x) - top(x)),
      x - left, 0, 1, strip.height);
  }
  ctx.drawImage(strip, 0, 0, canvas.width, canvas.height);
  strip.width = strip.height = 1;
  return canvas;
}

export async function analyzeInBrowser(file, status) {
  // A previous desktop run may still hold Python rules loaded before deployment.
  parserWorker?.terminate();
  parserWorker = undefined;
  const image = await prepareImage(file);
  status.textContent = "正在準備辨識引擎，第一次使用需要下載語言資料…";
  const engine = await getEngine(status);
  const compact = matchMedia("(pointer: coarse)").matches || navigator.deviceMemory <= 4;
  const candidates = [];
  async function read(canvas, mode, slideOnly = false) {
    await engine.setParameters({ tessedit_pageseg_mode: mode });
    const { data } = await engine.recognize(canvas);
    candidates.push({ text: data.text.trim(), confidence: data.confidence, slideOnly });
  }
  try {
    const projection = projectionImage(image);
    if (projection) {
      try {
        await read(projection, "6", true);
        // Large, enlarged glyphs can merge with nearby punctuation. Try the
        // rectified slide at a second scale while retaining the full-size read.
        if (projection.width >= 1400) {
          const smaller = document.createElement("canvas");
          smaller.width = Math.floor(projection.width / 2);
          smaller.height = Math.max(1, Math.floor(projection.height / 2));
          try {
            smaller.getContext("2d").drawImage(projection, 0, 0, smaller.width, smaller.height);
            await read(smaller, "6", true);
          } finally {
            smaller.width = smaller.height = 1;
          }
        }
      } finally {
        projection.width = projection.height = 1;
      }
    }
    await read(image, "11");
    await read(image, "6");
    // Retry faint or small print without changing the user's original photo.
    if (candidates.filter(c => !c.slideOnly).every(c => c.confidence < 75)) {
      const retry = document.createElement("canvas");
      const scale = Math.min(2, 2400 / Math.max(image.width, image.height));
      retry.width = Math.max(1, Math.round(image.width * scale));
      retry.height = Math.max(1, Math.round(image.height * scale));
      try {
        const ctx = retry.getContext("2d");
        ctx.filter = "grayscale(1) contrast(1.4)";
        ctx.drawImage(image, 0, 0, retry.width, retry.height);
        await read(retry, "6");
      } finally {
        retry.width = retry.height = 1;
      }
    }
  } finally {
    image.width = image.height = 1;
    if (compact) {
      loadEngine = undefined;
      await engine.terminate();
    }
  }
  status.textContent = "正在整理辨識文字…";
  try {
    let best, bestScore = -Infinity;
    const parsed = new Map();
    for (const { text, confidence, slideOnly } of candidates) {
      if (!parsed.has(text)) parsed.set(text, await parseText(text));
      const result = parsed.get(text);
      if (slideOnly && !result.slide) continue;
      if (result.cancelled) return result;
      // Prefer a recognized document and clear text over extra noise-derived tasks.
      const score = Number(Boolean(text)) * 1000 + Number(Boolean(result.drafts.length)) * 500
        + Number(result.structured) * 200 + confidence
        + Math.min(5, result.drafts.filter(draft => draft.due).length);
      if (score > bestScore) {
        best = result;
        bestScore = score;
      }
    }
    return best;
  } finally {
    if (compact) {
      parserWorker?.terminate();
      parserWorker = undefined;
    }
  }
}
