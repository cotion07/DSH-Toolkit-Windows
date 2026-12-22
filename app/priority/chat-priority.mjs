// 只计算聊天线路偏好。A、B 是固定的匿名代号，调用方负责验证积分来源和实际选路。
export const MIN_DWELL_MS = 60 * 60_000;
export const MIN_SAMPLE_GAP_MS = 5 * 60_000;
export const DEFAULT_MAX_AGE_MS = 15 * 60_000;

const timestamp = value => Number.isSafeInteger(value) && value >= 0;
const known = item => Number.isFinite(item?.points) && item.points >= 0 && timestamp(item.atMs);

// 按输入的十进制位数对齐后用整数比较，避免 301.3 − 271.17 被误判为不足 10%。
function decimal(points) {
  const [base, exponent = '0'] = String(points).split('e');
  const [whole, fraction = ''] = base.split('.');
  return { digits: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
}

function meetsThreshold(a, b) {
  const high = decimal(Math.max(a, b));
  const low = decimal(Math.min(a, b));
  const scale = Math.max(0, high.scale, low.scale);
  const units = value => value.digits * 10n ** BigInt(scale - value.scale);
  const higher = units(high);
  const gap = higher - units(low);
  return gap >= 30n * 10n ** BigInt(scale) && 10n * gap >= higher;
}

/**
 * 首次 previous 传 null，此后传上一次返回值。时间均为毫秒。
 * balances.A 和 balances.B 各为 { points, atMs }，atMs 是源数据的采样时间。
 * maxAgeMs 默认 15 分钟，恰好 15 分钟仍有效。重读缓存不能刷新采样时间。
 */
export function decideChatPriority(previous, { nowMs, maxAgeMs = DEFAULT_MAX_AGE_MS, activeSession, balances } = {}) {
  const { preferred = null, sinceMs = null, seenA = -1, seenB = -1 } = previous ?? {};
  const hold = { preferred, sinceMs, seenA, seenB, candidate: null, confirmations: 0 };
  const { A, B } = balances ?? {};
  if (!timestamp(nowMs) || !timestamp(maxAgeMs) || typeof activeSession !== 'boolean' ||
      !known(A) || !known(B)) {
    return { ...hold, reason: 'unknown' };
  }
  if (A.atMs > nowMs || B.atMs > nowMs || A.atMs < seenA || B.atMs < seenB ||
      (sinceMs !== null && nowMs < sinceMs)) {
    return { ...hold, reason: 'invalid-time' };
  }
  if (nowMs - Math.min(A.atMs, B.atMs) > maxAgeMs) {
    return { ...hold, reason: 'stale' };
  }

  const state = { ...hold, seenA: A.atMs, seenB: B.atMs };
  const leader = A.points >= B.points ? 'A' : 'B';
  const select = reason => ({ ...state, preferred: leader, sinceMs: nowMs, reason });
  if (preferred === null) {
    // 首次无分差门槛，同分选 A。已有会话而缺少历史偏好时，等会话结束再选。
    return activeSession ? { ...state, reason: 'active-session' } : select('initial');
  }

  if (!meetsThreshold(A.points, B.points)) return { ...state, reason: 'small-gap' };
  if (leader === preferred) return { ...state, reason: 'still-leading' };

  // 两个账号的采样时间都前进至少 5 分钟才算新确认。只保存最近两组有效时间。
  // 保护期内持续采样可逐步替换旧确认，长时间无新数据时必须从头确认。
  const samples = previous.candidate === leader
    ? (previous.samples ?? []).filter(([a, b]) => nowMs - Math.min(a, b) <= maxAgeMs)
    : [];
  const last = samples.at(-1);
  if (!last || (A.atMs - last[0] >= MIN_SAMPLE_GAP_MS && B.atMs - last[1] >= MIN_SAMPLE_GAP_MS)) {
    samples.push([A.atMs, B.atMs]);
    if (samples.length > 2) samples.shift();
  }
  const confirmations = samples.length;
  const pending = { ...state, candidate: leader, samples, confirmations };
  // 驻留和会话保护期内可以记录领先，偏好只在两项保护都解除时更新。
  if (activeSession) return { ...pending, reason: 'active-session' };
  if (nowMs - sinceMs < MIN_DWELL_MS) return { ...pending, reason: 'dwell' };
  if (confirmations < 2) return { ...pending, reason: 'confirming' };
  return select('confirmed');
}
