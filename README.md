# 鋼琴陪練師

從五線譜跟彈、分手練習、循環小節，再以連彈評測找出需要重練的音符。

[開啟網頁版](https://enoooch0921.github.io/piano-practice-coach/)

## 匯入與練習

使用「匯入樂譜」選取或拖放 MIDI（`.mid`、`.midi`）、MusicXML（`.musicxml`、`.xml`）或壓縮 MusicXML（`.mxl`）。OrbKord 匯出的標準 MIDI 可在瀏覽器轉成雙譜表練習譜。MIDI 的音符會對齊到拍點，建議先試聽並確認左右手分譜。讀取後可試聽開頭、編輯曲名，再儲存到這個瀏覽器的「我的樂譜」。清除網站資料會清除匯入的樂譜和練習紀錄。

網頁版可用螢幕琴鍵或 Web MIDI 做逐音練習與連彈評測，也可用麥克風在瀏覽器做逐音練習。MIDI 與麥克風需瀏覽器支援和授權。

## 在本機使用照片、PDF 與錄音批改

需要 Node.js 22、Python 3.11 和 FFmpeg。首次掃描可能需要下載 homr 模型。

```sh
python3.11 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.txt
npm ci --prefix frontend
./start.sh
```

前端位於 `http://localhost:3000`，Python API 位於 `http://localhost:8000`。GitHub Pages 發布靜態前端，照片與 PDF 辨識、聲學錄音批改和伺服器複音模型由本機 Python API 提供。

鋼琴取樣和內建樂譜出處見 [素材來源](frontend/public/credits.txt)。
