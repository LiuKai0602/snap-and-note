# 拍了就記

上傳照片或截圖，把圖片裡的資訊整理成可編輯的待辦，再從月曆查看或加入手機行事曆。專案使用 Flask、Pillow 和 Tesseract OCR，不需要 AI API 金鑰。

## 可以辨識哪些圖片

- 公告、群組訊息、作業投影片。多項交辦可分成多筆；作業科目可手動調整。
- 高鐵車票和預約通知。可帶入搭乘或預約日期、時間及讀到的地點。
- 取貨通知、團購、借閱單，以及寫有退換貨期限的收據。

支援 JPG、PNG、WebP，每次最多 10 MB。辨識結果可以先修改再儲存；漏掉的文字可從「查看辨識原文」選取後建立草稿。像「明天」和「下週五」會以辨識當天推算，舊截圖請核對訊息的發送日期。

## 本機啟動

建議使用 64 位元 Python 3.12。在專案目錄依序執行：

```sh
python -m venv .venv
```

Windows PowerShell 啟用方式：

```powershell
.\.venv\Scripts\Activate.ps1
```

macOS 或 Linux 啟用方式：

```sh
source .venv/bin/activate
```

接著安裝套件、下載繁中和英文辨識模型並啟動網站：

```sh
python -m pip install -r requirements.txt
python -m flask --app main setup-ocr
python main.py
```

開啟 <http://127.0.0.1:5000/>。模型已下載時，`setup-ocr` 會略過現有檔案。

## 上傳 GitHub 和建立公開網址

把本專案的程式檔放在新 GitHub 儲存庫的根目錄，讓 `main.py`、`requirements.txt` 和 `render.yaml` 並排。用 Git 上傳時，`.gitignore` 會排除本機資料庫、先前的對話紀錄、套件和模型目錄。若用 GitHub 網頁手動上傳，請只上傳程式與設定檔，或使用已整理的上傳包。

GitHub 儲存庫用來存放程式碼。要讓大家由公開網址使用圖片辨識，登入 [Render](https://dashboard.render.com/)，建立 Blueprint 並選擇 GitHub 儲存庫。Render 會讀取 `render.yaml`、安裝套件、下載模型並啟動 Flask，再提供可分享的 `onrender.com` 網址。[Render Blueprint 說明](https://render.com/docs/infrastructure-as-code)

## 資料如何儲存

待辦和勾選狀態儲存在各自瀏覽器的網站資料中。換瀏覽器、裝置或網址時，清單會各自獨立。上傳的圖片會送到執行 Flask 的伺服器做 OCR，應用程式不另外保留圖片。月曆上可逐筆開啟 Google 日曆活動頁，或下載 Apple 行事曆可匯入的 `.ics`。

## 檔案結構

- `main.py`：Flask 路由、圖片前處理、OCR 和待辦擷取。
- `templates/index.html`、`static/style.css`：首頁和樣式。
- `static/app.js`：上傳、草稿、清單和月曆操作。
- `static/task-store.js`：瀏覽器待辦儲存與重複比對。
- `static/calendar-export.js`：Google 日曆連結與 iCalendar 匯出。
- `requirements.txt`、`.python-version`、`render.yaml`：套件和部署設定。
