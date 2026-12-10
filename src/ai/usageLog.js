// =====================================================================
// AI 사용량·비용 기록 (ai_calls 표)
//
// - AI를 한 번 부를 때마다(재시도·대체 모델 포함) 1줄. 같은 요청은 request_id로 묶는다.
// - (request_id, attempt)가 겹치면 저장하지 않는다 → 같은 시도가 두 번 집계되지 않음
// - 저장하는 것: 학원 ID, 기능, 회사·모델, 프롬프트 버전, 토큰 수, 추정 비용, 응답 시간, 성공 여부, 오류 종류
// - 저장하지 않는 것: 질문·답변 원문, 학생 이름·연락처·사진, 오류 원문 메시지, API 키
// - 기록이 실패해도 학생 기능은 멈추지 않는다: 기다리지 않고(fire-and-forget) 뒤에서 저장, 오류는 삼킨다
// =====================================================================
const { batchPool } = require('../lib/db');
const { redact } = require('../lib/redact');

const pending = new Set();
const MAX_PENDING = 200;          // DB가 느릴 때 메모리가 계속 늘지 않게, 넘치면 기록을 포기(학생 기능 우선)
let dropped = 0, lastWarn = 0;

function warn(msg) {
  const now = Date.now();
  if (now - lastWarn < 10 * 60e3) return; // 같은 경고를 10분에 한 번만
  lastWarn = now;
  console.error('[ai-usage] 기록 실패(학습 기능은 계속 동작):', redact(msg), dropped ? `(누락 ${dropped}건)` : '');
}

const int = (n) => (Number.isInteger(n) && n >= 0 ? n : null);

function record(row) {
  try {
    if (pending.size >= MAX_PENDING) { dropped++; warn('대기 중인 기록이 너무 많음'); return; }
    const u = row.usage || {};
    const p = batchPool.query(
      `INSERT INTO ai_calls (request_id, attempt, academy_id, task, provider, model, prompt_version, is_fallback,
         ok, error_type, http_status, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, usage_extra,
         cost_usd, cost_status, price_version, latency_ms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       ON CONFLICT (request_id, attempt) DO NOTHING`,
      [row.requestId, row.attempt, row.academyId || null, row.task, row.provider, row.model, row.promptVersion || null, !!row.isFallback,
        !!row.ok, row.errorType || null, Number.isInteger(row.httpStatus) ? row.httpStatus : null,
        int(u.inputTokens), int(u.outputTokens), int(u.cacheWriteTokens), int(u.cacheReadTokens),
        u.extra && Object.keys(u.extra).length ? JSON.stringify(u.extra) : null,
        row.cost.costUsd, row.cost.status, row.cost.priceVersion, Math.max(0, Math.round(row.latencyMs || 0))],
    ).catch((e) => { dropped++; warn(e.message); });
    pending.add(p);
    p.finally(() => pending.delete(p));
  } catch (e) { dropped++; warn(e.message); }
}

// 시험·종료 시: 대기 중인 기록이 다 저장될 때까지 기다림
const flush = () => Promise.allSettled([...pending]);
const stats = () => ({ pending: pending.size, dropped });

module.exports = { record, flush, stats };
