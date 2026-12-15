from datetime import date
from itertools import groupby
from math import atan2, degrees
from pathlib import Path
import re
from urllib.request import urlopen

import click
from flask import Flask, jsonify, render_template, request
from PIL import Image, ImageOps, UnidentifiedImageError
from tesserocr import PSM, PyTessBaseAPI

from recognition import (
    cancelled_booking,
    draft_score,
    extract_notice_drafts,
    extract_pickup_notice,
    extract_slide_tasks,
    extract_train_ticket,
    needs_chinese_retry,
    ticket_score,
)

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024
TESSDATA = Path(__file__).with_name("tessdata")
OCR_LANGUAGES = ("chi_tra", "eng")

@app.cli.command("setup-ocr")
def setup_ocr():
    """Download the recognition models once."""
    TESSDATA.mkdir(exist_ok=True)
    for language in OCR_LANGUAGES:
        model = TESSDATA / f"{language}.traineddata"
        if model.is_file():
            continue
        url = f"https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/{model.name}"
        try:
            with urlopen(url, timeout=30) as response:
                data = response.read()
            temporary = model.with_suffix(".download")
            temporary.write_bytes(data)
            temporary.replace(model)
        except OSError as error:
            raise click.ClickException(f"無法下載 {language} 辨識資料：{error}") from error
        click.echo(f"已下載 {model.name}")


def deskew_text_image(picture):
    preview = ImageOps.grayscale(picture)
    preview.thumbnail((480, 480))
    if min(preview.size) < 30:
        return picture
    histogram = preview.histogram()
    background = max(range(256), key=histogram.__getitem__)
    contrast = ImageOps.autocontrast(preview)
    if background < 128:
        contrast = ImageOps.invert(contrast)
    mask = contrast.point(lambda pixel: 255 if pixel < 110 else 0)
    ink = mask.histogram()[255]
    if not mask.width * mask.height * 0.004 < ink < mask.width * mask.height * 0.40:
        return picture

    def alignment(angle):
        rotated = mask.rotate(angle, expand=True, fillcolor=0)
        rows = rotated.resize((1, rotated.height), Image.Resampling.BOX).tobytes()
        return sum(density ** 2 for density in rows) * rotated.width ** 2

    baseline = alignment(0)
    coarse = max(range(-10, 11, 2), key=alignment)
    angle = max(range(coarse - 1, coarse + 2), key=alignment)
    if not angle or alignment(angle) < baseline * 1.12:
        return picture
    fill = picture.getpixel((0, 0))
    return picture.rotate(angle, Image.Resampling.BICUBIC, expand=True, fillcolor=fill)


def prepare_ocr_image(picture):
    gray = ImageOps.grayscale(picture)
    # Look for dark text on light screenshots while ignoring isolated dots.
    if sum(gray.histogram()[220:]) > gray.width * gray.height * 0.8:
        ink = gray.point(lambda pixel: 255 if pixel < 180 else 0)
        row_density = ink.resize((1, ink.height), Image.Resampling.BOX).tobytes()
        text_rows = [row for row, density in enumerate(row_density) if density >= 2]
        if text_rows:
            top, bottom = text_rows[0], text_rows[-1] + 1
            bounds = ink.crop((0, top, ink.width, bottom)).getbbox()
            if bounds and bottom - top <= min(120, gray.height * 0.25):
                crop = gray.crop((bounds[0], top, bounds[2], bottom))
                scale = min(4, 2300 / max(crop.size))
                crop = crop.resize((round(crop.width * scale), round(crop.height * scale)), Image.Resampling.LANCZOS)
                return ImageOps.expand(crop, border=24, fill=255), PSM.SINGLE_BLOCK
    return picture, PSM.SPARSE_TEXT


def projection_images(picture):
    gray = ImageOps.grayscale(picture)
    bright = gray.point(lambda pixel: 255 if pixel >= 155 else 0)
    rows = bright.resize((1, bright.height), Image.Resampling.BOX).tobytes()
    bands = [list(group) for is_bright, group in groupby(
        range(gray.height), lambda row: rows[row] >= 155
    ) if is_bright]
    if not bands:
        return
    band = max(bands, key=len)
    if not gray.height * 0.12 <= len(band) <= gray.height * 0.75:
        return

    top = band[0]
    crop = gray.crop((0, top, gray.width, band[-1] + 1))
    left, right = gray.width // 4, gray.width * 3 // 4
    start = max(0, top - gray.height // 20)
    end = min(gray.height, top + gray.height // 20)
    edges = []
    for x in (left, right):
        stripe = bright.crop((x, start, x + 1, end)).tobytes()
        edge = next((i for i in range(len(stripe) - 10) if stripe[i:i + 10] == b"\xff" * 10), None)
        edges.append(edge)
    if all(edge is not None for edge in edges) and left < right:
        tilt = degrees(atan2(edges[1] - edges[0], right - left))
        if 1 <= abs(tilt) <= 12:
            deskewed = crop.rotate(round(tilt / 2), Image.Resampling.BICUBIC, fillcolor=255)
            yield deskewed.point(lambda pixel: 255 if pixel >= 165 else 0)
    yield crop.point(lambda pixel: 255 if pixel >= 145 else 0)


@app.get("/")
def index():
    return render_template("index.html")


@app.errorhandler(413)
def too_large(_error):
    return jsonify(error="圖片上傳大小上限為 10 MB。"), 413


@app.post("/api/analyze")
def analyze():
    upload = request.files.get("image")
    if not upload or not upload.filename:
        return jsonify(error="請先選擇圖片。"), 400
    try:
        with Image.open(upload.stream) as image:
            if image.format not in {"JPEG", "PNG", "WEBP"} or image.width * image.height > 25_000_000:
                return jsonify(error="請使用不超過 2,500 萬像素的 JPG、PNG 或 WebP 圖片。"), 400
            picture = ImageOps.exif_transpose(image).convert("RGB")
            picture.thumbnail((2400, 2400))
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        return jsonify(error="無法讀取圖片，請重新選擇。"), 400

    if not all((TESSDATA / f"{language}.traineddata").is_file() for language in OCR_LANGUAGES):
        return jsonify(error="缺少辨識資料，請執行 python -m flask --app main setup-ocr。"), 503
    today = date.today()
    try:
        picture = deskew_text_image(picture)
        picture, page_mode = prepare_ocr_image(picture)
        with PyTessBaseAPI(path=str(TESSDATA), lang="+".join(OCR_LANGUAGES), psm=page_mode) as ocr:
            if page_mode == PSM.SPARSE_TEXT:
                ocr.SetPageSegMode(PSM.SINGLE_BLOCK)
                slides = []
                for projection in projection_images(picture):
                    ocr.SetImage(projection)
                    slide_text = ocr.GetUTF8Text().strip()
                    slide_drafts = extract_slide_tasks(slide_text, today)
                    if slide_drafts:
                        slides.append((len(slide_drafts), slide_drafts[0]["details"].count("\n"),
                                       ocr.MeanTextConf(), slide_text, slide_drafts))
                if slides:
                    _, _, _, slide_text, slide_drafts = max(slides, key=lambda result: result[:3])
                    return jsonify(text=slide_text, drafts=slide_drafts)
                ocr.SetPageSegMode(page_mode)
            ocr.SetImage(picture)
            text = ocr.GetUTF8Text().strip()
            if cancelled_booking(text):
                return jsonify(text=text, drafts=[])
            ticket = extract_train_ticket(text)
            if page_mode == PSM.SPARSE_TEXT and (
                (ticket and ticket_score(ticket) < 7)
                or (not ticket and re.search(r"車\s*(?:次|廂)|座\s*位", text))
            ):
                # Reading complete rows helps recover route, date, and seating as a unit.
                ocr.SetPageSegMode(PSM.SINGLE_BLOCK)
                ocr.SetImage(picture)
                second_text = ocr.GetUTF8Text().strip()
                if cancelled_booking(second_text):
                    return jsonify(text=second_text, drafts=[])
                second_ticket = extract_train_ticket(second_text)
                if ticket_score(second_ticket) > ticket_score(ticket):
                    text, ticket = second_text, second_ticket
            pickup = extract_pickup_notice(text, today) if not ticket else None
            notice = ticket or pickup
            if notice:
                return jsonify(text=text, drafts=[notice])
            structured, drafts = extract_notice_drafts(text, today)
            if page_mode == PSM.SPARSE_TEXT:
                # These receipts and confirmations often place field values beside labels.
                ocr.SetPageSegMode(PSM.SINGLE_BLOCK)
                ocr.SetImage(picture)
                row_text = ocr.GetUTF8Text().strip()
                if cancelled_booking(row_text):
                    return jsonify(text=row_text, drafts=[])
                row_structured, row_drafts = extract_notice_drafts(row_text, today)
                if row_drafts and draft_score(row_structured, row_drafts) >= draft_score(structured, drafts):
                    text, structured, drafts = row_text, row_structured, row_drafts
        if needs_chinese_retry(text, drafts, today):
            # Short Chinese labels can be mistaken for Latin letters in bilingual OCR.
            with PyTessBaseAPI(path=str(TESSDATA), lang="chi_tra", psm=PSM.SINGLE_BLOCK) as reader:
                reader.SetImage(picture)
                chinese_text = reader.GetUTF8Text().strip()
                if cancelled_booking(chinese_text):
                    return jsonify(text=chinese_text, drafts=[])
                chinese_structured, chinese_drafts = extract_notice_drafts(chinese_text, today)
                if draft_score(chinese_structured, chinese_drafts) > draft_score(structured, drafts):
                    text, drafts = chinese_text, chinese_drafts
    except RuntimeError:
        return jsonify(error="無法執行文字辨識，請確認語言資料完整。"), 503
    return jsonify(text=text, drafts=drafts)


if __name__ == "__main__":
    app.config["TEMPLATES_AUTO_RELOAD"] = True
    app.run()
