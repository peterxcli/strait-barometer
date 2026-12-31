# 海峽晴雨表 · Strait Barometer

**https://strait.peterxcli.dev**

以公開資料彙整台海情勢的靜態儀表板。把共軍動態、撤僑訊號、預測市場、各國旅遊警示、新聞標題與金融市場換算成一個 0–100 的「海峽壓力指數」，由 GitHub Actions 定時收集，GitHub Pages 發布。

**指數越高，掃描越頻繁。**

| 級距 | 指數 | 掃描間隔 |
| --- | --- | --- |
| 平穩 | 0–25 | 每 24 小時 |
| 留意 | 25–50 | 每 6 小時 |
| 升溫 | 50–75 | 每 1 小時 |
| 緊繃 | 75–100 | 每 15 分鐘 |

> 非官方專案。指數是自訂的示意性指標，沒有經過歷史事件的統計驗證，不是機率，也不構成任何預測或建議。

## 運作方式

```
.github/workflows/scan.yml   每 15 分鐘喚醒 → gate 判斷是否到期 → 收集 → 發布
collector/gate.mjs           讀上次掃描寫下的 nextScanAt，決定這次要不要跑
worker/scan-request.mjs      讓訪客免登入要求掃描的中繼端點（Cloudflare Worker）
collector/collect.mjs        抓資料、計分、寫出 latest.json / history.json / pla.json / exercises.json / uptime.json
collector/lib/score.mjs      計分模型與級距（純函式，有測試）
collector/markets.config.mjs  Polymarket 市場自動納入的字詞規則
collector/lib/sources.mjs    各資料來源的擷取與解析
collector/lib/exercises.mjs  軍演時間軸：維基百科條目、日期與國防部通報數字
collector/lib/evacuation.mjs 撤僑與駐台館處：離境指示判讀、館處公告、撤僑新聞標題
site/                        靜態頁面，無建置步驟、無相依套件
```

- GitHub 的 cron 不能動態改，所以排程固定每 15 分鐘觸發一次；`gate` 工作只花幾秒，沒到期就直接結束，到期才會執行後面的掃描與部署。
- 每次掃描會依當下指數寫下 `nextScanAt`，下一輪的 `gate` 就照它判斷。
- 首頁的「掃描節奏」會直接向 GitHub API 查詢這個工作流程是否仍然啟用、排程上次何時被喚醒。
- 任何人都能要求立即掃描，不需要 GitHub 帳號：首頁按鈕把要求送到 `worker/` 的中繼端點，由它以 `request: true` 啟動工作流程；距離上次掃描不到 15 分鐘或已有一輪在進行時不重複掃描（設定方式見下方「免登入的掃描要求」）。
- 沒有設定中繼端點時，按鈕改為開啟 `[scan]` issue 表單（`.github/ISSUE_TEMPLATE/scan-request.yml`），工作流程掃描後會回覆並關閉該 issue。
- 產生的資料存在 `data` 分支，`main` 只放程式碼；部署時把 `site/` 與資料合併成 Pages 產物。
- 某個來源失敗時，該分項沿用上次的分數並標示；半數以上來源失敗時，一小時內重試。

計分公式、權重與限制都寫在網站的「方法」頁，數值來自 `collector/lib/score.mjs`。

## 免登入的掃描要求

GitHub 沒有不需憑證就能啟動工作流程的方法，所以由一個 Cloudflare Worker 代持憑證。它只接受不帶內容的 POST，只會啟動這一個工作流程，並且自己先檢查冷卻時間，工作流程的 `gate` 再檢查一次。

1. 到 GitHub 建立 fine-grained personal access token：Repository access 只選這個儲存庫，權限只給 **Actions: Read and write**。
2. 部署並放入憑證（免費方案即可）：

   ```sh
   cd worker
   wrangler login
   wrangler deploy                    # 會印出 https://strait-scan-request.<帳號>.workers.dev
   wrangler secret put GITHUB_TOKEN   # 貼上第 1 步的 token
   ```

3. 把網址存成儲存庫變數，下一次掃描後首頁按鈕就會改用它：

   ```sh
   gh variable set SCAN_REQUEST_URL --body "https://strait-scan-request.<帳號>.workers.dev/"
   ```

分支出去自己架站時，記得改 `worker/wrangler.toml` 的 `REPO` 與 `ALLOWED_ORIGIN`。這個 token 外洩的最壞情況是有人能啟動、取消或停用這個儲存庫的工作流程，碰不到程式碼；到 GitHub 撤銷 token 即可讓端點失效。

## 本機執行

需要 Node 20 以上，沒有任何 npm 相依。

```sh
node --test                                   # 測試
node collector/collect.mjs --out site/data    # 抓一次真實資料
python3 -m http.server -d site 8000           # 開 http://localhost:8000
```

## 部署到自己的帳號

1. Fork 或推到自己的公開 repo。
2. Settings → Pages → Source 選 **GitHub Actions**。
3. 到 Actions 手動執行一次 **Scan and publish**，之後就會自動排程。

要調整級距或間隔，改 `collector/lib/score.mjs` 的 `TIERS`。

Polymarket 市場依標題自動納入：標題同時含 Taiwan、China（或 Chinese／PRC／PLA／Beijing）與指定字詞就會出現。字詞分成「計分」與「僅列出」兩組，改 `collector/markets.config.mjs` 即可。

軍演時間軸每次掃描自動產生（`collector/lib/exercises.mjs`）：演習清單來自中文維基百科的分類交集，日期來自 Wikidata 或條目首段，活動數字來自國防部每日通報；通報活動量達門檻但還沒有條目的日子，會先以「共軍活動高峰」列出。

撤僑與駐台館處（`collector/lib/evacuation.mjs`）追蹤三種訊號：從五國警示全文判讀的離境指示、美國在台協會與日本台灣交流協會發給本國公民的公告、以及標題同時提到台灣與撤離的新聞。三者合成「撤僑訊號」分項（權重 25%，列入核心分項）；因為撤僑通常比開戰早幾天到一兩週，另設下限：指數 ≥ 0.8 × 撤僑訊號。新聞最高只算 70 分，演練、計畫與否認的報導上限 15 分。

## 資料來源

中華民國國防部即時軍事動態、Polymarket、美國國務院、英國 FCDO、加拿大全球事務部、日本外務省（含日本台灣交流協會的領事郵件）、德國外交部、美國在台協會公告 RSS、Google 新聞 RSS、Yahoo Finance、中文維基百科與 Wikidata（軍演時間軸；條目摘要以 CC BY-SA 4.0 授權使用）。新聞只顯示標題並連回原始媒體。
