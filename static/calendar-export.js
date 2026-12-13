function escapeCalendarText(value) {
  return value.replaceAll("\\", "\\\\").replace(/\r\n?|\n/g, "\\n")
    .replaceAll(";", "\\;").replaceAll(",", "\\,");
}

function foldCalendarLine(line) {
  const encoder = new TextEncoder();
  let folded = "";
  let bytes = 0;
  for (const character of line) {
    const size = encoder.encode(character).length;
    if (bytes + size > 75) {
      folded += "\r\n ";
      bytes = 1;
    }
    folded += character;
    bytes += size;
  }
  return folded;
}

function calendarUtc(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function calendarEventDates(task) {
  const description = task.details || "";
  const clock = "((?:[01]\\d|2[0-3]):[0-5]\\d)";
  const isTrain = task.title.startsWith("搭車");
  const startLabel = isTrain ? "出發(?:時間)?" : "預約時間";
  const startTime = /^(搭車|預約)/.test(task.title)
    ? description.match(new RegExp(`(?:^|\\n)${startLabel}[：:]\\s*${clock}(?!\\d)`))
    : null;
  const arrival = isTrain && description.match(new RegExp(`(?:^|\\n|　)抵達(?:時間)?[：:]\\s*${clock}(?!\\d)`));
  if (!startTime) {
    const nextDay = new Date(`${task.due}T00:00:00Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    return {
      allDay: true,
      start: task.due.replaceAll("-", ""),
      end: calendarUtc(nextDay).split("T")[0],
    };
  }

  const start = new Date(`${task.due}T${startTime[1]}:00+08:00`);
  if (!arrival || arrival[1] === startTime[1]) {
    return {
      allDay: false,
      start: calendarUtc(start),
      end: calendarUtc(new Date(start.getTime() + 30 * 60_000)),
    };
  }
  const end = new Date(`${task.due}T${arrival[1]}:00+08:00`);
  if (end < start) end.setUTCDate(end.getUTCDate() + 1);
  return { allDay: false, start: calendarUtc(start), end: calendarUtc(end) };
}

function googleCalendarUrl(task) {
  const { allDay, start, end } = calendarEventDates(task);
  const url = new URL("https://calendar.google.com/calendar/r/eventedit");
  url.search = new URLSearchParams({
    action: "TEMPLATE",
    text: task.title,
    details: task.details || "",
    dates: `${start}/${end}`,
  });
  if (!allDay) {
    url.searchParams.set("stz", "Asia/Taipei");
    url.searchParams.set("etz", "Asia/Taipei");
  }
  return url.href;
}

function calendarEventLines(task) {
  const { allDay, start, end } = calendarEventDates(task);
  const dateType = allDay ? ";VALUE=DATE" : "";
  return [
    "BEGIN:VEVENT",
    `UID:${escapeCalendarText(String(task.id))}@snap-and-note`,
    `DTSTAMP:${calendarUtc(new Date())}`,
    `SUMMARY:${escapeCalendarText(task.title)}`,
    `DESCRIPTION:${escapeCalendarText(task.details || "")}`,
    `DTSTART${dateType}:${start}`,
    `DTEND${dateType}:${end}`,
    "END:VEVENT",
  ];
}

function buildCalendarFile(tasks) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0",
    "PRODID:-//Snap and Note//Calendar Export//ZH-TW", "CALSCALE:GREGORIAN",
    ...tasks.flatMap(calendarEventLines), "END:VCALENDAR"];
  return lines.map(foldCalendarLine).join("\r\n") + "\r\n";
}

async function exportCalendarEvents(tasks, period, shareFile = false) {
  const file = new File([buildCalendarFile(tasks)], `snap-and-note-${period}.ics`, {
    type: "text/calendar",
  });
  const share = { files: [file] };
  if (shareFile && navigator.canShare?.(share)) {
    try {
      await navigator.share(share);
      return "shared";
    } catch (error) {
      if (error.name === "AbortError") return "cancelled";
    }
  }

  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return "downloaded";
}
