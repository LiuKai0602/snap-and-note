const taskStorageKey = "snap-and-note.tasks.v1";

function readLocalTasks() {
  try {
    const items = JSON.parse(localStorage.getItem(taskStorageKey) ?? "[]");
    if (!Array.isArray(items)) throw new Error();
    return items;
  } catch {
    throw new Error("目前無法讀取瀏覽器裡的待辦。");
  }
}

async function updateLocalTasks(update) {
  const write = () => {
    const items = readLocalTasks();
    const result = update(items);
    try {
      localStorage.setItem(taskStorageKey, JSON.stringify(items));
    } catch {
      throw new Error("無法將待辦儲存到瀏覽器，請確認網站資料可以寫入。");
    }
    return result;
  };
  return navigator.locks ? navigator.locks.request(taskStorageKey, write) : write();
}

function comparisonKey(value) {
  return value.normalize("NFKC").toLowerCase().replaceAll("、", ",").replace(/[\s:：。]+/g, "");
}

function taskSignatures(task) {
  const text = (task.title + "\n" + task.details).normalize("NFKC");
  const chapters = [...text.matchAll(/(?:§|章節\s*[:：]?\s*|第\s*)(\d+(?:\.\d+)+)/g)].map((match) => match[1]);
  const questions = [...text.matchAll(/(?:第\s*)?(\d+(?:\s*[,、]\s*\d+)+|\d+\s*(?=題))/g)]
    .map((match) => match[1].match(/\d+/g).join(","));
  const lines = task.details.split(/\r?\n/).map(comparisonKey).filter((line) => line.length >= 4);
  return { chapters, questions, lines };
}

function relatedLocalTasks(draft, existing) {
  if (comparisonKey(draft.title) !== comparisonKey(existing.title)) return false;
  if (draft.subject && existing.subject && draft.subject !== existing.subject) return false;
  const left = taskSignatures(draft);
  const right = taskSignatures(existing);
  const sameChapter = left.chapters.some((chapter) => right.chapters.includes(chapter));
  const sameQuestions = left.questions.some((group) => right.questions.includes(group));
  if (left.chapters.length && right.chapters.length && !sameChapter) return false;
  if (left.questions.length && right.questions.length && !sameQuestions) return false;
  return sameChapter || sameQuestions || left.lines.some((line) => right.lines.includes(line));
}

function combineTaskDetails(original, addition) {
  const lines = new Map();
  for (const line of (original + "\n" + addition).split(/\r?\n/)) {
    const key = comparisonKey(line);
    if (key && !lines.has(key)) lines.set(key, line.trim());
  }
  return [...lines.values()].join("\n");
}

function findLocalMatches(draft) {
  return readLocalTasks()
    .filter((task) => relatedLocalTasks(draft, task))
    .map((task) => ({ ...task, preview: combineTaskDetails(task.details, draft.details) }))
    .sort((a, b) => Number(Boolean(b.due && b.due === draft.due)) - Number(Boolean(a.due && a.due === draft.due)));
}

function saveLocalTasks(drafts) {
  return updateLocalTasks((items) => {
    const targets = new Set();
    let saved = 0;
    let merged = 0;
    for (const { title, details, due, subject, subjectEdited, merge } of drafts) {
      const draft = { title: title.trim(), details: details.trim(), due };
      if (typeof subject === "string") draft.subject = subject;
      if (!draft.title) throw new Error("請輸入待辦主題。");
      if (!merge) {
        const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
        items.unshift({ ...draft, id, done: false });
        saved++;
        continue;
      }

      const task = items.find((item) => item.id === merge.id);
      if (targets.has(merge.id)) throw new Error("同一筆待辦一次只能補充一張草稿，請分開儲存。");
      if (!task || ["title", "details", "due", "subject"].some((field) => task[field] !== merge.original[field])
          || !relatedLocalTasks(draft, task)) {
        const error = new Error("原待辦已更新，請重新比對後再儲存。");
        error.status = 409;
        throw error;
      }
      const combinedDetails = combineTaskDetails(task.details, draft.details);
      if (combinedDetails.length > 1000) throw new Error("補充後的內容超過 1,000 個字，請縮短草稿。");
      if (task.due && draft.due && task.due !== draft.due) {
        if (![task.due, draft.due].includes(merge.due)) throw new Error("請選擇要保留的日期。");
        task.due = merge.due;
      } else {
        task.due ||= draft.due;
      }
      task.details = combinedDetails;
      if (typeof subject === "string" && (subject || subjectEdited)) task.subject = subject;
      targets.add(task.id);
      merged++;
    }
    return { saved, merged };
  });
}

function setLocalTaskDone(id, done) {
  return updateLocalTasks((items) => {
    const task = items.find((item) => item.id === id);
    if (!task) throw new Error("找不到這筆待辦，請重新整理。");
    task.done = done;
  });
}

function removeLocalTask(id) {
  return updateLocalTasks((items) => {
    const index = items.findIndex((item) => item.id === id);
    if (index !== -1) items.splice(index, 1);
  });
}
