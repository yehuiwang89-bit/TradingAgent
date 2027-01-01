// Prefer the dateline to timestamps, quoted prior sessions and source publication dates.
function reportDateFrom(text) {
  const header = text.split(/\n(?:#{1,4}\s*)?(?:Sources|参考来源|参考资料)\s*\n/i)[0].slice(0,1600);
  const dates = [];
  for (const match of header.matchAll(/(?<!\d)(20\d{2})\s*(?:年|[-./])\s*(\d{1,2})\s*(?:月|[-./])\s*(\d{1,2})(?:\s*日)?(?!\d)/g)) {
    const [,y,m,d] = match;
    const value = [y,m.padStart(2,'0'),d.padStart(2,'0')].join('-');
    if (!Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10)!==value) continue;
    const before = header.slice(Math.max(0,match.index-35),match.index);
    const after = header.slice(match.index+match[0].length,match.index+match[0].length+30);
    if (/(?:上次|上期|前日|前一交易日|昨日|去年|对比|自|引用|来源|参考|数据截至|发布于|新闻日期|https?:\/\/\S*)[\s:：*]*$/.test(before)) continue;
    let score = 0;
    if (/(?:研报日期|报告日期|交易日期|报告日|Report Date)[\s：:*]*$/i.test(before)) score = 4;
    else if (/^[\s（(周星期一二三四五六日天·）)]+(?:盘前|晨报|美股|盘后)|^[\s]*(?:盘前|盘后|日报|晨报)/.test(after)) score = 3;
    else if (/(?:^|\n)[\s#*]*$|(?:盘前|研报|晨报|今日为|日报|日期|交易日)[ ：:·|*]*$/.test(before)) score = 2;
    else if (match.index<140) score = 1;
    if (score) dates.push({value,score});
  }
  const best = dates.sort((a,b)=>b.score-a.score)[0];
  if (!best || dates.some(d=>d.score===best.score && d.value!==best.value)) return '';
  return best.value;
}
