// =====================================================================
// AI 호출 단가표 (추정 비용 계산용)
//
// - 단위: 미국 달러(USD) / 100만 토큰
// - 출처: https://platform.claude.com/docs/en/about-claude/pricing (2026-12-11 확인)
// - 단가가 바뀌면 PRICE_VERSION을 새 날짜로 올리고 표를 고친다.
//   이미 저장된 기록은 그때의 버전 이름(price_version)과 토큰 수를 함께 갖고 있어 나중에 다시 계산할 수 있다.
// - 표에 없는 모델·업체는 비용을 0이 아니라 '미확인(unknown)'으로 남긴다.
// - 이 금액은 추정치다. 실제 청구액은 각 회사 콘솔(Billing)이 기준이다.
// =====================================================================
const PRICE_VERSION = 'anthropic-2026-12-11';

// [모델 이름(앞부분), 입력, 캐시 쓰기 5분, 캐시 쓰기 1시간, 캐시 읽기, 출력, 긴 프롬프트 단가?]
const ANTHROPIC = [
  ['claude-haiku-4-5', 1, 1.25, 2, 0.10, 5],
  ['claude-haiku-5-5', 0.10, 0.125, 0.20, 0.01, 0.50, { overTokens: 100000, prices: [0.50, 0.625, 1, 0.05, 2.50] }],
  ['claude-sonnet-4-5', 3, 3.75, 6, 0.30, 15], // 2026-11-30 공식 API 종료(호출 시 404). 과거 기록 계산용으로 남김
  ['claude-sonnet-4-6', 3, 3.75, 6, 0.30, 15],
  ['claude-sonnet-5', 2, 2.50, 4, 0.20, 10],
  ['claude-sonnet-5-5', 2, 2.50, 4, 0.10, 10],
  ['claude-opus-5-5', 4, 5, 8, 0.20, 20],
].sort((a, b) => b[0].length - a[0].length); // 긴 이름부터 맞춰 봄 (sonnet-5-5 가 sonnet-5 보다 먼저)

function findPrice(provider, model) {
  if (provider !== 'anthropic' || !model) return null;
  return ANTHROPIC.find(([p]) => model === p || model.startsWith(p + '-')) || null;
}

const isCount = (n) => Number.isInteger(n) && n >= 0;

// usage: { inputTokens, outputTokens, cacheWriteTokens, cacheWrite1hTokens, cacheReadTokens }
// 반환: { costUsd: 숫자 | null, status: 'estimated' | 'unknown', priceVersion }
function estimate(provider, model, usage) {
  const row = findPrice(provider, model);
  if (!row || !usage || !isCount(usage.inputTokens) || !isCount(usage.outputTokens)) {
    return { costUsd: null, status: 'unknown', priceVersion: row ? PRICE_VERSION : null };
  }
  const cw = usage.cacheWriteTokens || 0, cw1h = Math.min(usage.cacheWrite1hTokens || 0, cw), cr = usage.cacheReadTokens || 0;
  let [, inp, w5, w1h, read, out, long] = row;
  const promptTokens = usage.inputTokens + cw + cr; // 캐시 포함 전체 입력 길이 (긴 프롬프트 단가 판단)
  if (long && promptTokens > long.overTokens) [inp, w5, w1h, read, out] = long.prices;
  const usd = (usage.inputTokens * inp + (cw - cw1h) * w5 + cw1h * w1h + cr * read + usage.outputTokens * out) / 1e6;
  return { costUsd: Math.round(usd * 1e6) / 1e6, status: 'estimated', priceVersion: PRICE_VERSION };
}

module.exports = { estimate, findPrice, PRICE_VERSION };
