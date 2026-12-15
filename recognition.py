import re
import unicodedata
from datetime import date, timedelta


DATE = re.compile(r"(?<!\d)(?:(民國\s*\d{2,3}|\d{4})\s*[-/.年]\s*)?(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?:日|號)?(?!\d)")
ACTION = re.compile(r"繳交|提交|上傳|完成|報名|考試|小考|測驗|攜帶|參加|開會|回覆|練習|複習|閱讀|準備|下載|列印|填(?:寫)?表單|交(?:作業|報告|期末)|\b(?:submit|upload|bring|register|finish|prepare)\b", re.IGNORECASE)
DIRECTIVE = re.compile(r"請(?:記得|務必|於)?|記得|務必|提醒大家|別忘了|不要忘記|需要|要記得")
TASK_VERB = re.compile(r"(?:攜帶|帶上?|拿|交|繳|付|買|領|寄|還|填|確認|預約|出席|集合|打掃|更換|申請|借|處理|取|整理|聯絡|檢查)\s*[^\s，。！？:：]")
PAST_EVENT = re.compile(r"昨天|前天|上[週周]|已經|已完成|已繳交|帶過|帶來的")
RECEIPT_METADATA = re.compile(
    r"^(?:付款(?:方式|日期|時間|金額|狀態)|交易(?:日期|時間|方式|序號)|"
    r"購買日期|訂單(?:日期|編號)|合計|總計|小計)(?=\s|:|$)"
)
NEXT_WEEKDAY = r"下(?:週|周|星期|禮拜|礼拜)[一二三四五六日天]"
RELATIVE = re.compile(rf"今天|明天|後天|{NEXT_WEEKDAY}|(?:下下|本|這|下)[週周]|(?:星期|禮拜|礼拜|[週周])[一二三四五六日天]")
STATIONS = {
    "nangang": "南港", "taipei": "台北", "banqiao": "板橋", "taoyuan": "桃園",
    "hsinchu": "新竹", "miaoli": "苗栗", "taichung": "台中", "changhua": "彰化",
    "yunlin": "雲林", "chiayi": "嘉義", "tainan": "台南", "zuoying": "左營",
    "臺北": "台北", "臺中": "台中", "臺南": "台南",
}
STATION = re.compile(
    "|".join(dict.fromkeys([*STATIONS.values(), "臺北", "臺中", "臺南",
                            rf"\b(?:{'|'.join(name for name in STATIONS if name.isascii())})\b"])),
    re.IGNORECASE,
)
TICKET_TRAIN = re.compile(r"(?:車[次久]\s*(?:train)?|\btrain(?:\s*(?:no\.?|number))?)\s*[:#]?\s*(\d{1,5})(?!\d)", re.IGNORECASE)
TICKET_TIME = re.compile(r"(?<!\d)([01]?\d|2[0-3])\s*:\s*([0-5]\d)(?!\d)")
TICKET_CAR = re.compile(
    r"(?:車廂|(?<![A-Za-z])car(?:\s+no\.?)?)\s*[:#]?\s*(\d{1,2})(?![\dA-Za-z])"
    r"|(?<![\d:])(\d{1,2})\s*(?:標準[廂厢]|商務[廂厢]|車廂|car\b)", re.IGNORECASE,
)
TICKET_SEAT = re.compile(r"(?<![\dA-Za-z])(\d{1,2})\s*([A-E])(?![\dA-Za-z])", re.IGNORECASE)
TASK_DETAILS = re.compile(
    r"^(.+?)(?:\s*(?:(?<!\d)[:：]|[:：](?!\d))\s*(.+)|\s*((?=第\s*\d|習作\s*[Pp]\s*\d|[Pp]\.?\s*\d).+))$"
)


def split_task_title(text):
    match = TASK_DETAILS.fullmatch(text.strip())
    if match:
        title, after_colon, assignment = match.groups()
        return title.strip(), (after_colon or assignment).strip()
    return text, ""


def normalize_ocr_text(text):
    text = unicodedata.normalize("NFKC", text)
    return re.sub(r"(?<=[\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])", "", text)


def split_dated_clauses(line):
    matches = list(DATE.finditer(line))
    if len(matches) < 2 or matches[0].start() != 0:
        return [line]
    parts = [line[match.start():end].strip(" \t“”\"|") for match, end in
             zip(matches, [match.start() for match in matches[1:]] + [len(line)])]
    for part in parts:
        match = DATE.match(part)
        action = re.sub(r"^\s*(?:之前|以前|前(?!往))", "", part[match.end():]).strip()
        if not (ACTION.search(action) or TASK_VERB.match(action)):
            return [line]
    return parts


def extract_tasks(text, today):
    normalized = normalize_ocr_text(text)
    normalized = re.sub(r"(?<=\d),[ \t]+(?=\d)", ",", normalized)
    clauses = []
    for line in re.split(
        rf"[\n。；;！!？?]+|(?<!\d),|,(?!\d)|"
        rf"[、 ](?=(?:{RELATIVE.pattern}|另外請|也請))",
        normalized,
    ):
        line = re.sub(r"^\s*(?:[•*\-]|\d+[.)、](?!\d))\s*", "", line).strip()
        line = re.sub(r"^(?:(?:上午|下午|AM|PM)\s*)?\d{1,2}:\d{2}(?:\s+|\s*[|：:-]\s*)", "", line)
        line = re.sub(r"^(?:主管|老師|組長|班長)\s*:\s*", "", line)
        # OCR sometimes reads a chat bubble edge as stray Latin letters.
        line = re.sub(rf"^[A-Za-z]{{1,3}}[ \t]+(?={RELATIVE.pattern})", "", line)
        clauses.extend(split_dated_clauses(line))
    drafts = []
    for line in clauses:
        if RECEIPT_METADATA.match(line):
            continue
        match = DATE.search(line)
        starts_with_date = match is not None and match.start() == 0
        prescribed = DIRECTIVE.search(line) or RELATIVE.match(line) or starts_with_date
        bare_action = TASK_VERB.match(line)
        if PAST_EVENT.search(line) and not DIRECTIVE.search(line):
            continue
        if not (ACTION.search(line) or bare_action or (prescribed and TASK_VERB.search(line))):
            continue
        title = line
        if starts_with_date:
            title = re.sub(r"^\s*(?:之前|以前|前(?!往))", "", line[match.end():]).strip(" \t:：-")
        if not title:
            continue
        due = ""
        hint = ""
        if match:
            dates = notice_dates(line, today)
            if len(dates) == 1:
                due = next(iter(dates))
            else:
                hint = "請確認要使用的日期。"
        elif RELATIVE.search(line):
            due = relative_task_date(line, today)
            hint = "依今天推算，請核對訊息日期。" if due else "原文含相對日期，請選擇日期。"
            if due:
                title = re.sub(
                    rf"^(?:今天|明天|後天|{NEXT_WEEKDAY})(?:之前|以前|前(?!往))?\s*",
                    "", line,
                ).strip(" \t:：-")
                if not title:
                    continue
        title, details = split_task_title(title)
        draft = {"title": title[:200], "details": details[:1000], "due": due, "hint": hint}
        if draft not in drafts:
            drafts.append(draft)
    return drafts


def task_date(year, month, day, today):
    if year:
        if year.startswith("民國"):
            return date(1911 + int(year[2:]), month, day)
        return date(int(year), month, day)
    # Validate the month/day with a leap year before looking for its next occurrence.
    date(2000, month, day)
    first_year = today.year + ((month, day) < (today.month, today.day))
    for candidate_year in range(first_year, min(first_year + 9, 10000)):
        try:
            return date(candidate_year, month, day)
        except ValueError:
            continue
    raise ValueError("Date is outside the supported range")


def relative_task_date(line, today):
    days = {"今天": 0, "明天": 1, "後天": 2}
    matches = re.findall(rf"今天|明天|後天|{NEXT_WEEKDAY}", line)
    if len(set(matches)) != 1:
        return ""
    match = matches[0]
    if match in days:
        return (today + timedelta(days=days[match])).isoformat()
    if match.startswith("下"):
        index = "一二三四五六日".index(match[-1].replace("天", "日"))
        return (today + timedelta(days=7 - today.weekday() + index)).isoformat()
    return ""


def extract_train_ticket(text):
    normalized = normalize_ocr_text(text)
    train = TICKET_TRAIN.search(normalized)
    car = TICKET_CAR.search(normalized)
    ticket_label = re.search(r"高鐵|單程票|來回票|\bTHSR\b", normalized, re.IGNORECASE)
    if not train and car:
        train = re.search(r"車炙\s*[:#]?\s*(\d{1,5})(?!\d)[^\n]*車廂", normalized)
    if not (train or ticket_label or car):
        return None

    def stations_in(value):
        def normalize_station_word(match):
            word = match[0].lower().replace("1", "i")
            if word not in STATIONS:
                word = word.replace("g", "q") if word.replace("g", "q") in STATIONS else word
            return word

        value = re.sub(r"\b[A-Za-z][A-Za-z1]{2,}\b", normalize_station_word, value)
        names = (match.group().lower() for match in STATION.finditer(value))
        return list(dict.fromkeys(STATIONS.get(name, name) for name in names))

    lines = normalized.splitlines()
    # Prefer the printed route row; sparse OCR can put each station on its own line.
    stations = next((names for line in lines if len(names := stations_in(line)) == 2), [])
    if not stations:
        stations = stations_in(normalized)
    if len(stations) != 2:
        # A printed route row can name stations outside the built-in high-speed rail aliases.
        station_name = r"([\u4e00-\u9fff]{2,10})"
        route_row = re.compile(
            rf"^\s*{station_name}\s*\d{{1,2}}\s*:\s*\d{{2}}\s*"
            rf"(?:→|->|—|–|>|至|到|一)\s*{station_name}\s*\d{{1,2}}\s*:\s*\d{{2}}\s*$"
        )
        route_match = next((match for line in lines if (match := route_row.fullmatch(line))), None)
        if route_match:
            stations = list(route_match.groups())
    time_pairs = next((pairs for line in lines if len(pairs := TICKET_TIME.findall(line)) == 2), [])
    if not time_pairs:
        time_pairs = TICKET_TIME.findall(normalized)
    if (len(stations) != 2 and len(time_pairs) < 2) or (not (train or ticket_label) and len(time_pairs) != 2):
        return None

    due = ""
    for line in lines:
        if re.search(r"發行|開票|購票|issued", line, re.IGNORECASE):
            continue
        for match in DATE.finditer(line):
            year, month, day = match.groups()
            if year:
                try:
                    due = task_date(year, int(month), int(day), date.today()).isoformat()
                except ValueError:
                    continue
                break
        if due:
            break

    route = " → ".join(stations) if len(stations) == 2 else ""
    title = f"搭車：{route}" if route else "搭車"
    details = []
    times = [f"{int(hour):02d}:{minute}" for hour, minute in time_pairs] if len(time_pairs) == 2 else []
    if route:
        departure_station, arrival_station = stations
        details.append(f"搭乘地點：{departure_station}")
    if times:
        details.append(f"出發時間：{times[0]}")
    if route:
        details.append(f"到達地點：{arrival_station}")
    if times:
        details.append(f"抵達時間：{times[1]}")
    if train:
        details.append(f"車次：{train[1]}")
    if car:
        details.append(f"車廂：{car[1] or car[2]}")
    seat = re.search(r"座位\s*:?\s*(\d(?:[ \t]*\d)?)\s*([A-E])\b", normalized, re.IGNORECASE)
    seat = seat or TICKET_SEAT.search(normalized)
    if seat:
        details.append(f"座位：{re.sub(r'\s+', '', seat[1])}{seat[2].upper()}")
    hint = "請核對搭乘日期、時間與座位。" if due else "請補上搭乘日期，並核對時間與座位。"
    return {"title": title, "details": "\n".join(details), "due": due, "hint": hint}


PICKUP = r"(?:取貨|領貨|取件|領件|領取(?:包裹)?)"
PICKUP_DEADLINE = re.compile(
    rf"(?:最晚|最後|限期|截止)\s*{PICKUP}(?:日(?:期)?|期限)?|"
    rf"{PICKUP}\s*(?:截止(?:日(?:期)?)?|期限|最晚日期)"
)
PICKUP_STORE = re.compile(
    r"(?:7\s*-?\s*(?:ELEVEN|11)|全家(?:便利商店)?|萊爾富|OK\s*(?:超商|mart)|統一超商|蝦皮店到店|中華郵政)"
    r"\s*[-:：]?\s*[^\n，,。;；:：]{1,24}?(?:門市|郵局|店)", re.IGNORECASE
)


def extract_pickup_notice(text, today):
    normalized = normalize_ocr_text(text)
    lines = normalized.splitlines()
    labeled_store = next((
        value for line in lines
        if (match := re.search(rf"{PICKUP}(?:門市|店家|地點|據點)\s*[:：]\s*([^，,。;；]{{1,40}})", line))
        and (value := match[1].strip())
    ), "")
    chain_store = PICKUP_STORE.search(normalized)
    store = labeled_store or (chain_store.group() if chain_store else "")
    due_dates = set()
    has_deadline = False
    for index, line in enumerate(lines):
        label = PICKUP_DEADLINE.search(line)
        for match in DATE.finditer(line):
            after_date = line[match.end():]
            explicit = (
                (label and label.end() <= match.start()
                 and re.fullmatch(r"[\s:：為至到]*", line[label.end():match.start()]))
                or re.match(rf"\s*(?:以|之)?前(?!往)\s*(?:至.{1,28}?)?\s*{PICKUP}", after_date)
                or (index > 0 and PICKUP_DEADLINE.fullmatch(lines[index - 1].strip(" :："))
                    and not line[:match.start()].strip())
            )
            if explicit:
                has_deadline = True
                year, month, day = match.groups()
                try:
                    due_dates.add(task_date(year, int(month), int(day), today).isoformat())
                except ValueError:
                    pass
        has_deadline |= bool(label)

    arrived = re.search(r"(?:包裹|商品|貨件).{0,18}(?:已到|已送達|可取貨|可領取)|到店通知", normalized)
    if not has_deadline and not (arrived and (store or re.search(PICKUP, normalized))):
        return None
    due = next(iter(due_dates)) if len(due_dates) == 1 else ""
    return {
        "title": f"取貨：{store}" if store else "取貨",
        "details": f"取貨地點：{store}" if store else "",
        "due": due,
        "hint": "請核對取貨地點及期限。" if due else "請確認並填寫最晚取貨日。",
    }


def notice_dates(line, today):
    dates = set()
    for match in DATE.finditer(line):
        year, month, day = match.groups()
        try:
            dates.add(task_date(year, int(month), int(day), today).isoformat())
        except ValueError:
            pass
    return dates


def labeled_rows(lines, labels):
    rows = []
    for index, line in enumerate(lines):
        if not re.search(labels, line):
            continue
        if not DATE.search(line) and index + 1 < len(lines) and DATE.match(lines[index + 1]):
            line += " " + lines[index + 1]
        rows.append(line)
    return rows


def notice_field(text, labels):
    match = re.search(rf"(?m)^[ \t]*(?:{labels})[ \t]*:[ \t]*(?:\n[ \t]*)*([^\n]+)", text)
    return match[1].strip()[:120] if match else ""


def notice_draft(title, dates, details=""):
    due = next(iter(dates)) if len(dates) == 1 else ""
    return {
        "title": title[:200],
        "details": details[:1000],
        "due": due,
        "hint": "請核對辨識結果。" if due else "請確認並填寫日期。",
    }


def extract_other_notices(text, today):
    normalized = normalize_ocr_text(text)
    lines = [line.strip() for line in normalized.splitlines() if line.strip()]

    return_label = r"(?:退換貨|退貨|換貨|退刷)\s*(?:期限|截止(?:日期)?|最晚日期|有效期)"
    return_rows = [line for line in lines if re.search(return_label, line)
                   or re.search(r"\d\s*(?:日|號)?\s*前.{0,6}(?:退換貨|退貨|換貨)", line)]
    trailing_deadlines = re.findall(
        rf"{return_label}[ \t]*:?[ \t]*\n*\s*((?:\d{{4}}[-/.年]\s*)?\d{{1,2}}\s*[-/.月]\s*\d{{1,2}})",
        normalized,
    )
    if return_rows or trailing_deadlines:
        dates = notice_dates("\n".join(return_rows), today)
        dates.update(notice_dates("\n".join(trailing_deadlines), today))
        return [notice_draft("確認是否退換貨", dates, "\n".join(return_rows))]

    if re.search(r"購買日期|交易日期|付款方式|訂單編號|收據", normalized):
        validity_rows = labeled_rows(lines, r"^(?!(?:使用|兌換|優惠|保固|保存))[^:]{0,8}(?:有效期(?:限)?|期限|截止)")
        validity_rows = [row for row in validity_rows if not re.search(r"優惠|保固|保存|兌換|付款", row)]
        dates = notice_dates("\n".join(validity_rows), today)
        if len(dates) == 1:
            draft = notice_draft("確認收據期限", dates, "\n".join(validity_rows))
            draft["hint"] = "請核對原圖，確認這是退換貨期限或其他期限。"
            return [draft]

    loan_label = r"應還(?:日期|日)?|還書(?:期限|日期|日)|歸還(?:期限|日期|日)|到期日"
    loan_rows = labeled_rows(lines, loan_label)
    if loan_rows and (re.search(r"圖書館|借閱|應還|還書", normalized)):
        common_dates = notice_dates("\n".join(loan_rows), today)
        book_rows = [line for line in lines if re.search(r"《[^》]+》|^(?:書名|題名)\s*:", line)]
        drafts = []
        for line in book_rows:
            books = re.findall(r"《([^》]+)》", line)
            if not books:
                books = [re.split(loan_label, line.split(":", 1)[1])[0].strip()]
            row_dates = notice_dates(re.split(loan_label, line, maxsplit=1)[-1], today) if re.search(loan_label, line) else set()
            drafts.extend(notice_draft(f"還書：{book}", row_dates or common_dates) for book in books if book)
        return drafts or [notice_draft("還書", common_dates)]

    if re.search(r"團購|團訂|訂餐|訂購表單|截單|收單截止", normalized):
        clauses = [part.strip() for part in re.split(r"[\n。;]+|(?<!\d),|,(?!\d)", normalized) if part.strip()]
        order_rows = labeled_rows(clauses, r"截單|收單|(?:訂購|下單|報單|訂餐)(?:截止|期限)|截止.{0,4}(?:訂購|下單|訂餐)")
        meal_rows = labeled_rows(clauses, r"取餐|領餐|領取餐點|拿餐")
        drafts = []
        if order_rows:
            order_text = "\n".join(order_rows)
            drafts.append(notice_draft("填寫團購訂單", notice_dates(order_text, today), order_text))
        if meal_rows:
            meal_text = "\n".join(meal_rows)
            drafts.append(notice_draft("領取餐點", notice_dates(meal_text, today), meal_text))
        if drafts:
            return drafts

    booking_form = (
        notice_field(normalized, r"店點|門市|店家|預約地點")
        and notice_field(normalized, r"服務人員|設計師|預約人員")
        and re.search(r"日期\s*/\s*時間\s*:", normalized)
    )
    if not cancelled_booking(normalized) and (booking_form or re.search(
        r"預約(?:成功|確認|完成)|(?:已|成功)預約|預約(?:日期|時間)|掛號(?:成功|完成|確認)", normalized
    )):
        schedule = [line for line in lines if re.search(r"預約|時段|看診|門診|報到|到店|到診", line)
                    and not re.search(r"建立時間|通知時間|下單時間|取消期限", line)]
        appointment_date = notice_dates("\n".join(schedule), today)
        if not appointment_date:
            appointment_date = notice_dates("\n".join(
                line for line in lines if not re.search(r"建立|下單|取消期限|通知時間", line)
            ), today)
        times = list(dict.fromkeys(
            f"{int(hour):02d}:{minute}" for hour, minute in TICKET_TIME.findall("\n".join(schedule))
        ))
        if not times:
            times = list(dict.fromkeys(
                f"{int(hour):02d}:{minute}" for line in lines
                if DATE.search(line) and not re.search(r"建立|下單|取消期限|通知時間", line)
                for hour, minute in TICKET_TIME.findall(line)
            ))
        service = notice_field(normalized, r"預約項目|服務項目|服務|項目|科別")
        if not service and booking_form:
            service = next((line for line in lines if re.match(r"^[【\[]", line)), "")
        location = notice_field(normalized, r"預約地點|報到地點|地點|店點|門市|店家|診所|院所|地址")
        staff = notice_field(normalized, r"服務人員|設計師|預約人員")
        details = []
        if len(times) == 1:
            details.append(f"預約時間：{times[0]}")
        if location:
            details.append(f"預約地點：{location}")
        if staff:
            details.append(f"服務人員：{staff}")
        return [notice_draft(f"預約：{service}" if service else "預約", appointment_date, "\n".join(details))]
    return []


SLIDE_HOMEWORK_HEADING = re.compile(
    r"^(?:回家作業|課後(?:作業|練習)|本週作業|作業(?=\s*[:：])|(?:homework|assignment|problem set)\b)",
    re.IGNORECASE,
)
SLIDE_EXERCISE = re.compile(
    r"^(?:[•*\-]|\d+[.)、])?\s*(?:(?:自行練習|習題|演練|練習|題號).*?"
    r"(?:第\s*|[:：][^\d\n]{0,8}|[Pp]\.?\s*)\d|"
    r"(?:practice\s+)?(?:exercises?|problems?|questions?)\b\s*[:#]?\s*\d|"
    r"(?:pp?\.|pages?)\s*\d+|#\s*\d+)",
    re.IGNORECASE,
)
SLIDE_INSTRUCTIONS = re.compile(r"^以.*練習$")
SLIDE_DEADLINE = r"^(?:(?:作業\s*)?(?:截止(?:日期)?|期限|繳交日期|交件日期)|[Dd]ue(?: [Dd]ate)?\b|[Dd]eadline\b)"
SLIDE_TOPIC = re.compile(r"^(?:主題|單元|課程|topic|unit|lesson|course)\s*:\s*(.+)", re.IGNORECASE)


def slide_lines(text):
    lines = []
    for line in normalize_ocr_text(text).splitlines():
        line = line.strip().lstrip("口□☐▪ ").strip()
        line = re.sub(r"^[0OQ]\s*(?=[自目習以])", "", line)
        # Small slide bullets may be read as box-shaped Chinese characters.
        line = re.sub(r"^[品白器]\s*(?=自行練習|習題演練|以.*練習$)", "", line)
        line = re.sub(r"^目行練習", "自行練習", line)
        if line:
            lines.append(line)
    return lines


def slide_homework_topic(lines, heading):
    explicit = SLIDE_HOMEWORK_HEADING.match(heading)
    tail = heading[explicit.end():].strip()
    # A damaged section number can still be followed by a legible English topic.
    inline = re.fullmatch(r"[§$\d.\s]+\s+([A-Za-z].*)", tail)
    if inline:
        return inline[1].rstrip(":")
    if tail.startswith((":", "—", "–", "-")):
        topic = tail[1:].strip()
        if topic and not DATE.search(topic):
            return topic
    for line in lines:
        match = SLIDE_TOPIC.match(line)
        if match:
            return match[1].strip()

    index = lines.index(heading)
    if index:
        previous = lines[index - 1].strip()
        if (0 < len(previous) <= 100 and re.match(r"^[A-Za-z\u4e00-\u9fff]", previous)
                and not DATE.search(previous) and not ACTION.search(previous)
                and not SLIDE_EXERCISE.search(previous) and not re.search(SLIDE_DEADLINE, previous)):
            return previous
    return ""


def extract_slide_tasks(text, today):
    lines = slide_lines(text)
    headings = [i for i, line in enumerate(lines) if SLIDE_HOMEWORK_HEADING.search(line)]
    if not headings:
        return []
    if len(headings) == 1:
        return slide_assignment(lines, today)
    drafts = []
    for start, end in zip([0, *headings[1:]], [*headings[1:], len(lines)]):
        block = lines[start:end]
        drafts.extend(slide_assignment(block, today) or extract_tasks("\n".join(block), today))
    return drafts


def slide_assignment(lines, today):
    heading = next((line for line in lines if SLIDE_HOMEWORK_HEADING.search(line)), "")
    exercises = [line for line in lines if SLIDE_EXERCISE.search(line)]
    if not heading or not exercises:
        return []
    topic = slide_homework_topic(lines, heading)
    course = next((line for line in lines if re.fullmatch(
        r"(?:微積分|Calculus(?:\s+(?:[IVX]+|\d+))?)", line, re.IGNORECASE
    )), "")
    title = f"作業：{topic}" if topic else ("微積分作業" if course else "回家作業")
    chapter = re.search(r"[§$]\s*(\d{1,2}\.\d+)\b|作業\s*8\s*(\d{1,2}\.\d+)\b", heading)
    if chapter:
        topic_tail = heading[chapter.end():].lstrip(" :-").rstrip()
        if topic_tail and not DATE.search(topic_tail):
            topic = topic_tail
            next_index = lines.index(heading) + 1
            if topic.endswith(":") and next_index < len(lines) and re.fullmatch(
                    r"[A-Za-z][A-Za-z -]{0,70}", lines[next_index]):
                topic += " " + lines[next_index]
        title = f"作業：§{chapter[1] or chapter[2]}" + (f" {topic}" if topic else "")
    notes = [line for line in lines if SLIDE_INSTRUCTIONS.search(line)]
    deadline_rows = labeled_rows(lines, SLIDE_DEADLINE)
    dates = notice_dates("\n".join(deadline_rows), today)
    details = []
    for line in exercises:
        line = re.sub(r"(?<=\d),\s*(?=\d)", ", ", line)
        details.append(line.replace("演題演練", "習題演練"))
    homework = {
        "title": title[:200],
        "details": "\n".join(dict.fromkeys([*details, *notes]))[:1000],
        "due": next(iter(dates)) if len(dates) == 1 else "",
        "hint": "",
    }
    other_lines = (
        line for line in lines
        if not (SLIDE_HOMEWORK_HEADING.search(line) or SLIDE_EXERCISE.search(line)
                or SLIDE_INSTRUCTIONS.search(line) or SLIDE_TOPIC.search(line)
                or re.search(SLIDE_DEADLINE, line))
    )
    return [homework, *extract_tasks("\n".join(other_lines), today)]


def cancelled_booking(text):
    return bool(re.search(
        r"(?m)^\s*(?:(?:這筆|本次|您的)?(?:預約|掛號)(?:狀態\s*:)?\s*"
        r"(?:已(?:成功)?取消|取消成功|已(?:失效|作廢))|已取消\s*(?:此筆|本次)?(?:預約|掛號))",
        normalize_ocr_text(text),
    ))


def extract_notice_drafts(text, today):
    if cancelled_booking(text):
        return True, []
    structured = extract_slide_tasks(text, today) or extract_other_notices(text, today)
    return (True, structured) if structured else (False, extract_tasks(text, today))


def draft_score(structured, drafts):
    return bool(drafts), structured, len(drafts), sum(bool(draft["due"]) for draft in drafts)


def ticket_score(draft):
    if not draft:
        return 0
    fields = ("車次：", "搭乘地點：", "出發時間：", "車廂：", "座位：")
    return 1 + bool(draft["due"]) + sum(field in draft["details"] for field in fields)


def needs_chinese_retry(text, drafts, today):
    if not drafts:
        return True
    if re.search(r"[\u4e00-\u9fff].*\b[A-Z]{3,}\b", text):
        return True
    if re.search(r"團購|團訂|截單|借閱|購買日期|付款方式|退換貨", normalize_ocr_text(text)):
        return len(notice_dates(text, today)) > len({draft["due"] for draft in drafts if draft["due"]})
    return False


def classify_text(text, today):
    if cancelled_booking(text):
        return {"text": text, "drafts": [], "cancelled": True, "structured": True}
    special = extract_train_ticket(text) or extract_pickup_notice(text, today)
    if special:
        return {"text": text, "drafts": [special], "structured": True}
    slides = extract_slide_tasks(text, today)
    if slides:
        return {"text": text, "drafts": slides, "structured": True, "slide": True}
    drafts = extract_other_notices(text, today)
    structured = bool(drafts)
    if not drafts:
        drafts = extract_tasks(text, today)
    return {"text": text, "drafts": drafts, "structured": structured}
