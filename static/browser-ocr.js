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
  try {
    image = await createImageBitmap(file);
  } catch {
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
    image.close();
  }
}

function draftScore(result) {
  return (result.structured && result.drafts.length ? 1000 : 0)
    + result.drafts.length * 10
    + result.drafts.filter((draft) => draft.due).length;
}

export async function analyzeInBrowser(file, status) {
  const image = await prepareImage(file);
  status.textContent = "正在準備辨識引擎，第一次使用需要下載語言資料…";
  const engine = await getEngine(status);
  await engine.setParameters({ tessedit_pageseg_mode: "11" });
  const first = await engine.recognize(image);
  let result = await parseText(first.data.text.trim());
  if (result.cancelled) return result;
  await engine.setParameters({ tessedit_pageseg_mode: "6" });
  const second = await engine.recognize(image);
  const alternative = await parseText(second.data.text.trim());
  if (alternative.cancelled || draftScore(alternative) > draftScore(result) || !result.text) {
    result = alternative;
  }
  return result;
}
