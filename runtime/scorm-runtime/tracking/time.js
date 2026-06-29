export function formatScormTime(totalSeconds) {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
    throw new RangeError('SCORM session time requires a non-negative number of seconds');
  }
  const hundredthsTotal = Math.round(totalSeconds * 100);
  const wholeSeconds = Math.floor(hundredthsTotal / 100);
  const hundredths = hundredthsTotal % 100;
  const hh = Math.floor(wholeSeconds / 3600);
  const mm = Math.floor((wholeSeconds % 3600) / 60);
  const ss = wholeSeconds % 60;
  const base = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  return hundredths ? `${base}.${String(hundredths).padStart(2, '0')}` : base;
}

export function formatIsoDuration(totalSeconds) {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
    throw new RangeError('ISO duration requires a non-negative number of seconds');
  }
  const hundredthsTotal = Math.round(totalSeconds * 100);
  const wholeSeconds = Math.floor(hundredthsTotal / 100);
  const hundredths = hundredthsTotal % 100;
  const hh = Math.floor(wholeSeconds / 3600);
  const mm = Math.floor((wholeSeconds % 3600) / 60);
  const ss = wholeSeconds % 60;
  let out = 'PT';
  if (hh) out += `${hh}H`;
  if (mm) out += `${mm}M`;
  if (ss || hundredths || out === 'PT') {
    const secondsValue = hundredths
      ? `${ss}.${String(hundredths).padStart(2, '0').replace(/0+$/, '')}`
      : String(ss);
    out += `${secondsValue}S`;
  }
  return out;
}
