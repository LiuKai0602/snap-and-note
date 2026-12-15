const byId = (id) => document.getElementById(id);
let tasks = [];
let taskLoadState = "loading";
let previewUrl;
const today = new Date();
let month = new Date(today.getFullYear(), today.getMonth(), 1);
let selectedDay = dateKey(today);

function dateKey(date) {
  const twoDigits = (value) => String(value).padStart(2, "0");
  return [date.getFullYear(), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())].join("-");
}

const localAppUrl = "http://127.0.0.1:5000/";
const browserOcr = new URLSearchParams(location.search).get("mode") === "browser";
if (browserOcr) {
  byId("upload-status").textContent = "圖片會在瀏覽器內辨識。第一次使用需要網路下載辨識資料。";
}

class LocalPreviewError extends Error {
  constructor() {
    super("請從「拍了就記」開啟此功能。");
  }
}

function showRequestError(status, error, fallback = error.message) {
  if (!(error instanceof LocalPreviewError)) {
    status.textContent = fallback;
    return;
  }

  const link = document.createElement("a");
  link.className = "open-app-link";
  link.href = localAppUrl;
  link.textContent = "開啟拍了就記";
  status.replaceChildren("目前在編輯器預覽中。", link);
}

async function api(url, options) {
  const serverMessage = "目前無法連線，請稍後再試。";
  if (location.protocol === "file:") throw new LocalPreviewError();
  const response = await fetch(url, options);
  if (!response.headers.get("content-type")?.includes("application/json")) {
    const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    if (localHost && location.port !== "5000" && response.status < 500) {
      throw new LocalPreviewError();
    }
    throw new Error(serverMessage);
  }
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || "操作失敗，請重試。");
    error.status = response.status;
    throw error;
  }
  return data;
}

byId("image").addEventListener("change", (event) => {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  const file = event.target.files[0];
  const preview = byId("preview");
  preview.hidden = !file;
  if (file) {
    previewUrl = URL.createObjectURL(file);
    preview.src = previewUrl;
  } else {
    preview.removeAttribute("src");
  }
});

function updateDraftControls() {
  const hasDrafts = byId("drafts").childElementCount > 0;
  byId("save").hidden = !hasDrafts;
  byId("draft-empty").hidden = hasDrafts;
}

// 這裡是新增的部分：比對草稿、顯示原待辦及補充預覽。
const duplicateChecks = new WeakMap();

function draftValues(row) {
  const draft = Object.fromEntries(
    ["title", "details", "due"].map((name) => [name, row.querySelector(`[name="${name}"]`).value])
  );
  const subject = row.querySelector('[name="subject"]');
  if (subject && !subject.disabled) {
    draft.subject = subject.value;
    draft.subjectEdited = subject.dataset.edited === "true";
  }
  return draft;
}

function option(value, text) {
  return new Option(text, value);
}

function showDuplicatePreview(row, matches, draft) {
  const choice = row.querySelector('[name="duplicate"]');
  const original = row.querySelector(".duplicate-original");
  const preview = row.querySelector(".duplicate-preview");
  const dateLabel = row.querySelector(".duplicate-deadline");
  const dateChoice = row.querySelector('[name="merge-due"]');
  const result = row.querySelector(".duplicate-result");
  const render = () => {
    const match = matches.find((task) => String(task.id) === choice.value);
    const compare = match || (choice.value === "" ? matches[0] : null);
    preview.hidden = !compare;
    result.hidden = !match;
    result.previousElementSibling.hidden = !match;
    dateLabel.hidden = !match || !(match.due && draft.due && match.due !== draft.due);
    dateChoice.replaceChildren();
    if (!compare) return;
    original.textContent = [compare.title, compare.subject, compare.due || "未定日期", compare.details].filter(Boolean).join("\n");
    if (!match) return;
    if (!dateLabel.hidden) {
      dateChoice.append(
        option("", "請選擇期限"),
        option(match.due, `原期限 ${match.due}`),
        option(draft.due, `新期限 ${draft.due}`)
      );
    }
    const update = () => {
      const due = dateLabel.hidden ? match.due || draft.due : dateChoice.value;
      const dateText = due || (dateLabel.hidden ? "未定日期" : "尚未選擇期限");
      const subject = draft.subject || (draft.subjectEdited ? "" : match.subject);
      result.textContent = [match.title, subject, dateText, match.preview].filter(Boolean).join("\n");
    };
    dateChoice.onchange = update;
    update();
  };
  choice.onchange = render;
  render();
}

function checkDuplicates(row) {
  const draft = draftValues(row);
  const key = JSON.stringify(draft);
  const current = duplicateChecks.get(row);
  if (current?.key === key) return current.promise;

  const state = { key };
  duplicateChecks.set(row, state);
  const panel = row.querySelector(".duplicate");
  const status = row.querySelector(".duplicate-status");
  const action = row.querySelector(".duplicate-action");
  const choice = row.querySelector('[name="duplicate"]');
  panel.hidden = false;
  action.hidden = true;
  row.querySelector(".duplicate-preview").hidden = true;
  status.textContent = "正在比對已存待辦…";
  state.promise = Promise.resolve().then(() => findLocalMatches(draft)).then((matches) => {
    if (duplicateChecks.get(row) !== state) return matches;
    panel.hidden = !matches.length;
    action.hidden = !matches.length;
    status.textContent = "";
    choice.replaceChildren(
      option("", "請選擇處理方式"),
      option("new", "另存為新待辦"),
      ...matches.map((task) => option(task.id, `補充至 ${task.title}（${task.due || "未定日期"}）`))
    );
    showDuplicatePreview(row, matches, draft);
    return matches;
  }).catch((error) => {
    if (duplicateChecks.get(row) === state) {
      duplicateChecks.delete(row);
      status.textContent = "比對失敗。按「儲存待辦」可重新比對。";
    }
    throw error;
  });
  return state.promise;
}

function appendDraft(draft) {
  const row = byId("draft-template").content.firstElementChild.cloneNode(true);
  row.querySelector('[name="title"]').value = draft.title;
  row.querySelector('[name="details"]').value = draft.details || "";
  row.querySelector('[name="due"]').value = draft.due;
  const subject = row.querySelector('[name="subject"]');
  function updateSubject() {
    if (!subject) return;
    const { title, details } = draftValues(row);
    subject.disabled = taskKind(title, details) !== "作業";
    subject.closest("label").hidden = subject.disabled;
    if (!subject.dataset.edited) subject.value = inferTaskSubject(title);
  }
  updateSubject();
  subject?.addEventListener("change", () => {
    subject.dataset.edited = "true";
    checkDuplicates(row).catch(() => {});
  });
  const hint = row.querySelector(".hint");
  hint.hidden = !draft.hint;
  hint.textContent = draft.hint;
  row.querySelector(".remove").addEventListener("click", () => {
    row.remove();
    updateDraftControls();
  });
  byId("drafts").append(row);
  row.querySelectorAll('input, textarea').forEach((field) => {
    field.addEventListener("change", () => {
      updateSubject();
      checkDuplicates(row).catch(() => {});
    });
  });
  if (draft.title) checkDuplicates(row).catch(() => {});
  return row;
}

function renderDrafts(drafts) {
  byId("drafts").replaceChildren();
  drafts.forEach(appendDraft);
  updateDraftControls();
}

function addManualDraft(text = "") {
  const [firstLine = ""] = text.split(/\r?\n/, 1);
  const title = Array.from(firstLine).slice(0, 100).join("");
  const details = title === text ? "" : Array.from(text).slice(0, 500).join("");
  const row = appendDraft({ title, details, due: "", hint: "" });
  updateDraftControls();
  row.querySelector('[name="title"]').focus();
}

byId("add-draft")?.addEventListener("click", () => addManualDraft());
byId("draft-from-text")?.addEventListener("click", () => {
  const source = byId("raw-text");
  const selected = source.value.slice(source.selectionStart, source.selectionEnd).trim();
  if (!selected) {
    byId("upload-status").textContent = "請先選取要加入待辦的文字。";
    source.focus();
    return;
  }
  addManualDraft(selected);
});

byId("upload").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const body = new FormData(form);
  const status = byId("upload-status");
  byId("analyze").disabled = true;
  byId("image").disabled = true;
  byId("save").disabled = true;
  byId("raw").hidden = true;
  byId("draft-status").textContent = "";
  status.textContent = "正在辨識圖片…";
  try {
    const result = browserOcr
      ? await (await import("./browser-ocr.js")).analyzeInBrowser(body.get("image"), status)
      : await api("/api/analyze", { method: "POST", body });
    const { text, drafts } = result;
    byId("raw").hidden = !text;
    const rawText = byId("raw-text");
    if (rawText instanceof HTMLTextAreaElement) rawText.value = text;
    else rawText.textContent = text;
    renderDrafts(drafts);
    status.textContent = drafts.length ? `找到 ${drafts.length} 筆待辦草稿。`
      : text ? "已讀到文字，可從辨識原文選取一段建立待辦。" : "沒有辨識到文字，請試試較清晰的圖片，或手動新增草稿。";
  } catch (error) {
    showRequestError(status, error);
  } finally {
    byId("analyze").disabled = false;
    byId("image").disabled = false;
    byId("save").disabled = false;
  }
});

byId("draft-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const rows = [...byId("drafts").children];
  const status = byId("draft-status");
  byId("save").disabled = true;
  byId("analyze").disabled = true;
  try {
    const comparisons = await Promise.all(rows.map((row) => checkDuplicates(row)));
    const drafts = rows.map((row, index) => {
      const draft = draftValues(row);
      const matches = comparisons[index];
      if (!row.isConnected || duplicateChecks.get(row)?.key !== JSON.stringify(draft)) {
        throw new Error("草稿已修改，請確認後再儲存。");
      }
      if (!matches.length) return draft;
      const selection = row.querySelector('[name="duplicate"]').value;
      if (selection === "new") return draft;
      const match = matches.find((task) => String(task.id) === selection);
      if (!match) throw new Error(`請為「${draft.title}」選擇補充或另存。`);
      const { title, details, due, subject } = match;
      const selected = row.querySelector('[name="merge-due"]').value;
      if (due && draft.due && due !== draft.due && !selected) {
        throw new Error(`請選擇「${draft.title}」要保留的期限。`);
      }
      return { ...draft, merge: { id: match.id, original: { title, details, due, subject }, due: selected } };
    });
    const { saved, merged } = await saveLocalTasks(drafts);
    renderDrafts([]);
    status.textContent = [
      saved ? `新增 ${saved} 筆待辦` : "",
      merged ? `補充 ${merged} 筆待辦` : "",
    ].filter(Boolean).join("，") + "。";
    loadTasks();
  } catch (error) {
    status.textContent = error.message;
    if (error.status === 409) {
      for (const row of rows) {
        duplicateChecks.delete(row);
        checkDuplicates(row).catch(() => {});
      }
    }
  } finally {
    byId("save").disabled = false;
    byId("analyze").disabled = false;
  }
});

function loadTasks(completedId) {
  const status = byId("task-status");
  try {
    tasks = readLocalTasks();
    taskLoadState = "ready";
    status.textContent = tasks.length ? "" : "目前沒有待辦。";
    renderTasks(completedId);
    renderCalendar();
  } catch (error) {
    taskLoadState = "error";
    status.textContent = error.message;
    renderSelectedDay();
  }
}

function inferTaskSubject(title) {
  return [
    [/數學|微積分|代數|幾何|統計|機率|\b(?:mathematics|math|calculus|algebra|geometry|statistics|eigenvalues?|taylor series|trigonometric functions?)\b/i, "數學"],
    [/國文|國語|作文/, "國文"],
    [/英文|英語/, "英文"],
    [/物理/, "物理"],
    [/化學/, "化學"],
    [/生物/, "生物"],
    [/歷史/, "歷史"],
    [/地理/, "地理"],
    [/公民/, "公民"],
    [/程式|資訊/, "資訊"],
  ].find(([pattern]) => pattern.test(title))?.[1] || "";
}

function taskKind(title, details = "") {
  const patterns = [
    [/考試|測驗|期中考|期末考|小考/, "考試"],
    [/報告/, "報告"],
    [/作業|功課|習作|練習|題目|\b(?:homework|assignment|problem set)\b/i, "作業"],
  ];
  if (/^(?:回家作業|作業\s*[:：]|課後作業)/.test(title)) return "作業";
  return patterns.find(([pattern]) => pattern.test(title))?.[1]
    || patterns.find(([pattern]) => pattern.test(details))?.[1];
}

function taskCategory(task) {
  const subject = task.subject ?? inferTaskSubject(task.title);
  const kind = taskKind(task.title, task.details);
  return subject ? subject + (kind || "待辦") : kind || "其他待辦";
}

function celebrateCompletion(item) {
  if (!window.matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
  const heading = document.querySelector(".task-heading")?.getBoundingClientRect();
  const anchor = heading && heading.top > 60 && heading.bottom < innerHeight
    ? heading : item.getBoundingClientRect();
  const layer = document.createElement("div");
  layer.className = "task-fireworks";
  layer.setAttribute("aria-hidden", "true");
  const center = Math.max(70, Math.min(innerHeight - 70, anchor.top));
  for (const [index, fraction] of [0.48, 0.22, 0.78].entries()) {
    for (let ray = 0; ray < 16; ray++) {
      const spark = document.createElement("i");
      const angle = ray * Math.PI / 8 + index;
      const radius = ray % 2 ? 38 : 64;
      spark.style.left = `${anchor.left + anchor.width * fraction}px`;
      spark.style.top = `${center + (index === 0 ? -14 : 12)}px`;
      spark.style.setProperty("--x", `${Math.cos(angle) * radius}px`);
      spark.style.setProperty("--y", `${Math.sin(angle) * radius}px`);
      spark.style.animationDelay = `${index * 155}ms`;
      layer.append(spark);
    }
  }
  document.body.append(layer);
  setTimeout(() => layer.remove(), 1450);
}

function renderTasks(completedId) {
  const container = byId("tasks");
  document.querySelector(".task-fireworks")?.remove();
  const count = byId("task-count");
  const progress = byId("task-progress");
  if (count && progress) {
    const completed = tasks.filter(task => task.done).length;
    count.textContent = `已完成 ${completed} / ${tasks.length}`;
    progress.style.width = tasks.length ? `${completed / tasks.length * 100}%` : "0%";
  }
  const groups = new Map();
  container.replaceChildren();
  for (const task of tasks) {
    const category = taskCategory(task);
    if (!groups.has(category)) {
      const section = document.createElement("section");
      const heading = document.createElement("h4");
      const list = document.createElement("ul");
      heading.textContent = category;
      section.append(heading, list);
      container.append(section);
      groups.set(category, list);
    }
    const list = groups.get(category);
    const item = document.createElement("li");
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    const title = document.createElement("span");
    title.className = "task-title";
    const description = document.createElement("span");
    const due = document.createElement("small");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(task.done);
    item.classList.toggle("done", checkbox.checked);
    if (checkbox.checked && completedId !== undefined && task.id === completedId) {
      item.classList.add("just-completed");
    }
    title.textContent = task.title;
    due.textContent = task.due || "未定日期";
    due.className = "task-due";
    checkbox.addEventListener("change", async () => {
      checkbox.disabled = true;
      try {
        await setLocalTaskDone(task.id, checkbox.checked);
        loadTasks(checkbox.checked ? task.id : undefined);
      } catch (error) {
        checkbox.checked = Boolean(task.done);
        byId("task-status").textContent = error.message;
      } finally {
        checkbox.disabled = false;
      }
    });
    description.append(due, title);
    if (task.details) {
      const details = document.createElement("small");
      details.className = "task-details";
      details.textContent = task.details;
      description.append(details);
    }
    label.append(checkbox, description);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "task-remove";
    remove.textContent = "移除";
    remove.setAttribute("aria-label", `移除待辦「${task.title}」`);
    remove.addEventListener("click", async () => {
      if (!window.confirm(`確定要移除「${task.title}」嗎？`)) return;
      remove.disabled = true;
      checkbox.disabled = true;
      try {
        await removeLocalTask(task.id);
        loadTasks();
        refreshDraftMatches();
      } catch (error) {
        byId("task-status").textContent = error.message;
      } finally {
        remove.disabled = false;
        checkbox.disabled = false;
      }
    });
    item.append(label, remove);
    list.append(item);
  }
  const lastChecked = container.querySelector(".just-completed");
  if (lastChecked && tasks.every(task => task.done)) celebrateCompletion(lastChecked);
}

// 這裡是新增的部分：在同一頁面下方顯示月曆。
function renderCalendar(animate = false) {
  const calendar = byId("calendar");
  calendar.classList.toggle("calendar-refresh", animate);
  calendar.replaceChildren();
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  byId("month").textContent = `${year} 年 ${monthIndex + 1} 月`;

  for (const weekday of "日一二三四五六") {
    const label = document.createElement("span");
    label.className = "weekday";
    label.textContent = weekday;
    calendar.append(label);
  }
  for (let i = 0; i < month.getDay(); i++) calendar.append(document.createElement("span"));

  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  for (let day = 1; day <= lastDay; day++) {
    const key = dateKey(new Date(year, monthIndex, day));
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "day";
    cell.classList.toggle("current", key === dateKey(today));
    cell.setAttribute("aria-pressed", String(key === selectedDay));
    cell.append(day);
    for (const task of tasks.filter((item) => item.due === key)) {
      const badge = document.createElement("span");
      badge.className = task.done ? "badge done" : "badge";
      badge.textContent = task.title;
      cell.append(badge);
    }
    cell.addEventListener("click", () => {
      calendar.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
      selectedDay = key;
      cell.setAttribute("aria-pressed", "true");
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        cell.animate(
          [{ scale: 1 }, { scale: 1.05, backgroundColor: "#ffb27b26" }, { scale: 1 }],
          { duration: 280, easing: "ease-out" }
        );
      }
      renderSelectedDay();
    });
    calendar.append(cell);
  }
  renderSelectedDay();
}

function calendarSelection() {
  const wholeMonth = byId("export-scope")?.value === "month";
  const period = wholeMonth ? selectedDay.slice(0, 7) : selectedDay;
  const due = tasks.filter(task => wholeMonth
    ? task.due?.startsWith(period + "-") : task.due === period);
  return { period, wholeMonth, due: due.sort((a, b) => a.due.localeCompare(b.due)) };
}

async function exportSelection(events, period, share) {
  const status = byId("calendar-export-status");
  try {
    const outcome = await exportCalendarEvents(events, period, share);
    if (outcome === "cancelled") return;
    status.textContent = (outcome === "shared" ? "已分享" : "已產生") +
      `含 ${events.length} 筆事件的行事曆檔。iPhone 可用「郵件」開啟 .ics 附件並確認加入；Google 日曆可在電腦版「設定 → 匯入和匯出」匯入。`;
  } catch {
    status.textContent = "匯出失敗，請再試一次。";
  }
}

byId("export-scope")?.addEventListener("change", renderSelectedDay);
for (const id of ["download-calendar", "share-calendar"]) {
  byId(id)?.addEventListener("click", () => {
    const { due, period } = calendarSelection();
    if (due.length) exportSelection(due, period, id === "share-calendar");
  });
}

function renderSelectedDay() {
  const { due, period, wholeMonth } = calendarSelection();
  const message = {
    loading: "正在載入待辦…",
    error: "待辦資料目前無法載入。",
    ready: "沒有安排待辦。",
  };
  const summary = byId("day-tasks");
  const status = byId("calendar-export-status");
  const list = byId("day-events");
  if (!status || !list || typeof googleCalendarUrl !== "function" || typeof exportCalendarEvents !== "function") {
    const titles = due.map((task) => `${task.done ? "✓ " : ""}${task.title}`).join("、");
    summary.textContent = `${selectedDay}　${titles || message[taskLoadState]}`;
    return;
  }
  summary.textContent = `${period}　${due.length ? `${due.length} 筆事項` : message[taskLoadState]}`;
  byId("download-calendar").disabled = !due.length;
  byId("share-calendar").hidden = !navigator.canShare?.({files: [new File([""], "calendar.ics", {type: "text/calendar"})]});
  byId("share-calendar").disabled = !due.length;
  status.textContent = due.length ? "Google 日曆請逐筆開啟並按「儲存」。若手機只開啟月曆首頁，可長按連結，複製後貼到瀏覽器網址列。" : "";
  list.replaceChildren();
  list.hidden = due.length === 0;
  for (const task of due) {
    const item = document.createElement("li");
    const title = document.createElement("span");
    title.textContent = `${wholeMonth ? task.due + "　" : ""}${task.done ? "✓ " : ""}${task.title}`;
    const actions = document.createElement("div");
    actions.className = "calendar-actions";

    const google = document.createElement("a");
    google.className = "calendar-export";
    google.href = googleCalendarUrl(task);
    google.target = "_blank";
    google.rel = "noopener noreferrer";
    google.textContent = "在 Google 日曆開啟事件";

    const apple = document.createElement("button");
    apple.type = "button";
    apple.className = "calendar-export";
    apple.textContent = "Apple 行事曆（.ics）";
    apple.addEventListener("click", () => exportSelection([task], task.due, true));
    actions.append(google, apple);
    item.append(title, actions);
    list.append(item);
  }
}

function changeMonth(offset) {
  month = new Date(month.getFullYear(), month.getMonth() + offset, 1);
  selectedDay = dateKey(month);
  renderCalendar(true);
}

byId("previous").addEventListener("click", () => changeMonth(-1));
byId("next").addEventListener("click", () => changeMonth(1));
byId("today").addEventListener("click", () => {
  month = new Date(today.getFullYear(), today.getMonth(), 1);
  selectedDay = dateKey(today);
  renderCalendar(true);
});

const calendarSection = byId("calendar-section");
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    calendarSection.classList.add("calendar-in-view");
    observer.disconnect();
  }, { rootMargin: "0px 0px -24px 0px" });
  observer.observe(calendarSection);
}

renderCalendar();
loadTasks();
function refreshDraftMatches() {
  for (const row of byId("drafts").children) {
    duplicateChecks.delete(row);
    checkDuplicates(row).catch(() => {});
  }
}
window.addEventListener("storage", (event) => {
  if (event.key !== null && event.key !== taskStorageKey) return;
  loadTasks();
  refreshDraftMatches();
});
