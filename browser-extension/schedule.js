const retryMs = 10*60*1000;
function localDay(now) {
  return new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
}

// Derive wall-clock times anew across browser restarts, sleep and daylight saving changes.
function dailyPlan(now, start, captured, attempted, pending) {
  const today = localDay(now);
  const at = new Date(now);
  at.setHours(22,20,0,0);
  let target = '';
  if (now>=at) {
    if (today>=start && captured!==today) target=today;
    at.setDate(at.getDate()+1);
  } else {
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate()-1);
    const missed = localDay(yesterday);
    if (missed>=start && captured!==missed && attempted!==missed) target=missed;
  }
  const next = pending || target ? Math.min(+at,+now+retryMs) : +at;
  return {target,next};
}
