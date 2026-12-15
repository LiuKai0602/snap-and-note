const pyodideBase = "https://cdn.jsdelivr.net/pyodide/v0.27.7/full/";
let parser;

async function loadParser() {
  importScripts(`${pyodideBase}pyodide.js`);
  const source = await fetch(new URL("../recognition.py", self.location.href), { cache: "no-cache" });
  if (!source.ok) throw new Error("Recognition rules could not load");
  const python = await loadPyodide({ indexURL: pyodideBase });
  python.runPython(await source.text());
  python.runPython("import json");
  return python;
}

self.onmessage = async ({ data }) => {
  try {
    parser ??= loadParser();
    const python = await parser;
    python.globals.set("browser_text", data.text);
    python.globals.set("browser_today", data.today);
    const result = python.runPython("json.dumps(classify_text(browser_text, date.fromisoformat(browser_today)))");
    self.postMessage({ id: data.id, result: JSON.parse(result) });
  } catch {
    self.postMessage({ id: data.id, error: "無法載入待辦整理功能，請確認網路後再試。" });
  }
};
