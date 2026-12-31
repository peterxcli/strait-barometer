import { h, $, fmt, link, tierIcon, loadJson, mountMasthead, mountFooter, showError, COMPONENT_NAMES } from './common.js';

mountMasthead('about.html');

const HOW = {
  military: (c) => `取中華民國國防部每日「中共解放軍臺海周邊海、空域動態」的四個數字。單日分數 = 100 ×（0.45 × 共機架次 ÷ ${c.militaryRef.aircraft} + 0.25 × 逾越中線架次 ÷ ${c.militaryRef.crossing} + 0.30 ×（共艦 + 公務船）÷ ${c.militaryRef.ships}），各項上限為 1。分項 = 0.7 × 最新一日 + 0.3 × 近 7 份通報平均。`,
  markets: (c) => {
    const r = c.marketRule;
    const rule = r
      ? `每次掃描會搜尋 Polymarket 的開放市場，標題同時含有${r.mustInclude.map((g) => (g.length > 1 ? `「${g.join('／')}」其中之一` : `「${g[0]}」`)).join('與')}，並含有下列任一字詞的市場會自動納入。計分字詞：${r.scoreWords.join('、')}。僅列出、不計分的字詞：${r.watchWords.join('、')}（演習、制裁這類事件經常發生，價格高不代表開戰風險高）。字詞從單字開頭比對，少於 5 個字母的需整字相符。`
      : '取 Polymarket 上標題同時提到台灣、中國與衝突相關字詞的開放市場。';
    return `${rule}計分的市場中，距到期至少 ${c.marketMinDays} 天者，把「是」的價格換算成 12 個月等值機率，再依成交量加權平均；${c.marketFullScale * 100}% 以上記為 100 分。`;
  },
  evacuation: (c) => {
    const e = c.evac;
    if (!e) return '離境指示、駐台館處公告與撤僑新聞標題合成的分數。';
    return `三種訊號各自計分後合併（分數 = 100 ×［1 −（1 − 甲）（1 − 乙）（1 − 丙）］，各項先除以 100）。甲、政府的離境指示：建議考慮離境 ${e.departure[1]}、要求離境 ${e.departure[2]}。乙、駐台館處公告：撤離類 ${e.notice.evacuation}、安全類 ${e.notice.security}，${e.noticeFullDays} 天內全額，之後到第 ${e.noticeMaxDays} 天遞減為 0。丙、近 ${e.headlineDays} 天的新聞標題：報導撤僑行動的媒體 1、2、3 家以上分別為 ${e.actionBySources.slice(1).join('、')}；演練、計畫或否認的報導每家 ${e.planPerSource}，上限 ${e.planCap}。新聞最高只到 ${e.actionBySources.at(-1)}，因為標題可能誤判，撤僑謠言也是常見的假訊息。`;
  },
  advisories: () => '把美國、英國、加拿大、日本、德國政府對台灣的旅遊警示各自換算成 0–100（最低等級為 0）。警示全文若出現離境指示，「建議考慮離境」至少算 80、「要求離境」算 100。分項 = 0.6 × 最高的一國 + 0.4 × 五國平均，所以只要有一國調升就會明顯反映。',
  news: () => '取近 24 小時中英文新聞標題，計算含有高強度用語（例如封鎖、實彈、入侵）與軍演相關用語的比例。分項 = 100 ×（1.5 × 高強度比例 + 0.6 × 軍演比例 − 0.5 × 緩和用語比例），限制在 0–100。',
  finance: () => '台股加權指數距 60 日高點的跌幅（15% 記滿）、近 5 日跌幅（8% 記滿）與新台幣近 5 日貶值幅度（3% 記滿），以 0.40 / 0.35 / 0.25 加權。',
};

function render(d) {
  const c = d.config;
  const pct = (x) => `${Math.round(x * 100)}%`;
  $('#main').replaceChildren(h('article', { class: 'prose' },
    h('h2', {}, '這是什麼'),
    h('p', {}, '海峽晴雨表把幾種公開、可重複取得的訊號整理在同一頁，並合成一個 0 到 100 的「海峽壓力指數」。它像氣壓計：讀數告訴你現在的氣氛，不會告訴你明天會不會下雨。'),
    h('p', {}, '指數是自訂的示意性指標，沒有經過歷史事件的統計驗證，不是機率，也不是任何形式的預測或建議。'),

    h('h2', {}, '指數怎麼算'),
    h('p', {}, `${Object.keys(c.weights).length} 個分項各自換算成 0–100 分：`),
    h('div', { class: 'card' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '分項'), h('th', { scope: 'col', class: 'num' }, '權重'), h('th', { scope: 'col' }, '算法'))),
      h('tbody', {}, Object.keys(c.weights).map((k) => h('tr', {},
        h('td', { style: 'white-space:nowrap;font-weight:600' }, COMPONENT_NAMES[k]?.[0] ?? k), h('td', { class: 'num' }, pct(c.weights[k])), h('td', {}, HOW[k]?.(c) ?? '')))))),
    h('p', {}, '合成方式：', h('code', {}, `指數 = ${c.blend.weighted} × 加權平均 + ${c.blend.peak} × 最高核心分項`),
      `。核心分項指${c.core.map((k) => COMPONENT_NAMES[k]?.[0] ?? k).join('、')}；加入這一項是為了讓單一訊號的急升（例如大規模軍演當天）不會被其他平靜的分項稀釋。新聞與金融雜訊較多，不列入這一項。`),
    c.evacFloor ? h('p', {}, '撤僑通常比開戰早幾天到一兩個禮拜，所以另外設了下限：', h('code', {}, `指數 ≥ ${c.evacFloor} × 撤僑訊號`), `。撤僑訊號到 100 時，指數至少 ${c.evacFloor * 100}，直接進入最高級距。`) : null,
    h('p', {}, '某個來源連不上時，該分項沿用上一次的分數並標示「沿用舊資料」；如果從未取得過，該分項不計入，其餘權重按比例放大。'),

    h('h2', {}, '撤僑與駐台館處'),
    h('p', {}, '台灣只有少數正式大使館，多數國家由代表機構（例如美國在台協會、日本台灣交流協會）辦理領事業務，所以這裡追蹤的是三種公開訊號：'),
    h('ul', {},
      h('li', {}, h('strong', {}, '離境指示'), '：從五國警示全文判讀政府是否要自己的公民離開台灣，例如美國的 ordered／authorized departure、「leave immediately」，日本的「退避」，德國的「Ausreiseaufforderung」。「隨時準備離開」之類的準備建議與「醫療後送」不算。'),
      h('li', {}, h('strong', {}, '館處公告'), `：${(d.evacuation?.missions ?? []).map((m) => m.name).join('、') || '美國在台協會、日本台灣交流協會'}近 ${d.evacuation?.noticeDays ?? 90} 天發給本國公民的公告，依標題關鍵字標成撤離、安全、休館、天災或一般；只有撤離與安全兩類計分，每年的防空演習與一般示威通知算一般。`),
      h('li', {}, h('strong', {}, '新聞標題'), `：近 ${d.evacuation?.headlineDays ?? 14} 天標題同時提到台灣與撤僑、撤離或撤館的報導，排除外資撤離、天災救援等用法，再分成「撤僑行動」與「演練或計畫」兩類。`)),
    h('p', {}, '三者合成「撤僑訊號」分項，算法見上方表格。離境指示同時也會拉高旅遊警示分項。'),
    h('p', {}, '英國、加拿大、德國、澳洲、菲律賓等國的駐台機構沒有可供程式讀取的公告來源，目前只能透過它們本國政府的警示與新聞標題間接反映。'),

    h('h2', {}, '掃描節奏'),
    h('p', {}, '網站是純靜態頁面，資料由 GitHub Actions 定時收集。排程每 15 分鐘喚醒一次，但只有在距離上次掃描已超過目前級距的間隔時才會真的執行，所以指數越高、掃描越頻繁：'),
    h('div', { class: 'card' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '級距'), h('th', { scope: 'col' }, '指數範圍'), h('th', { scope: 'col' }, '掃描間隔'))),
      h('tbody', {}, c.tiers.map((t) => h('tr', {},
        h('td', {}, tierIcon(t.id), ' ', t.label, h('span', { style: 'color:var(--ink-2)' }, `　${t.en}`)), h('td', {}, `${t.min} – ${t.max}`), h('td', {}, fmt.interval(t.intervalMinutes))))))),
    h('p', {}, `目前指數 ${d.index.value.toFixed(1)}，${fmt.interval(d.intervalMinutes)}掃描一次。GitHub 的排程在尖峰時段可能延遲數分鐘到數十分鐘；若半數以上來源同時失敗，會在一小時內重試。`),
    d.actions ? h('p', {}, '首頁的「掃描節奏」會直接向 GitHub 查詢這個工作流程是否仍然啟用，以及排程上次被喚醒的時間。任何人也可以按「要求立即掃描」',
      d.actions.requestEndpoint
        ? '，不需要登入：按鈕把要求送到一個只會做這件事的中繼端點，由它代為啟動工作流程。要求本身不帶任何內容，也不記錄是誰按的'
        : ['：它會開啟 ', link(`https://github.com/${d.actions.repo}/issues/new?template=${d.actions.requestTemplate}`, 'GitHub 的 issue 表單'), '，送出後工作流程會重新掃描、回覆結果並關閉該 issue'],
      `。距離上次掃描不到 ${d.actions.requestCooldownMinutes} 分鐘，或已經有一輪在進行時，不會重複掃描，所以這個按鈕最多只能讓掃描變得和最高級距一樣頻繁。`) : null,

    h('h2', {}, '資料來源'),
    h('ul', {}, d.sources.map((x) => h('li', {}, link(x.url, x.name)))),
    h('p', {}, '所有資料都直接取自上述公開來源，每個數字旁都附原始連結。新聞只顯示標題並連回原始媒體。'),

    h('h2', {}, '已知限制'),
    h('ul', {},
      h('li', {}, '國防部通報一天一次，涵蓋前一日 06:00 到當日 06:00，所以軍事動態分項最多落後一天。'),
      h('li', {}, '預測市場的價格反映的是交易者的下注，成交量小的市場容易失真，接近到期的市場不列入計分。'),
      h('li', {}, '新聞分項只看標題用語，分不出「討論可能性」和「事件正在發生」。'),
      h('li', {}, '股匯市會因為與台海無關的原因大幅波動。'),
      h('li', {}, '平穩級距下一天只掃描一次，突發事件要等下一次掃描才會反映並提高頻率。'))));
  mountFooter(d);
}

loadJson('data/latest.json').then(render).catch((e) => showError($('#main'), e));
