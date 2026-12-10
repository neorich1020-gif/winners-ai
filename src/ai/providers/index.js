// =====================================================================
// AI 연결 장치 (Adapter)
//
// 멘트윈의 모든 AI 호출은 여기 complete(task, 요청, 정보) 하나만 거친다.
//   - 어느 회사·모델을 쓸지: src/ai/models.js
//   - 회사별 호출 방식: src/ai/providers/<회사>.js
//   - 질문창·첨삭·상담글 코드는 회사를 모른다 (힌트 규칙·정답 가리기·저장은 그대로 멘트윈 코드)
//   - 호출 1번(재시도·대체 모델 포함)마다 사용량·추정 비용을 ai_calls 표에 기록 (src/ai/usageLog.js)
//
// 요청 (공통 형식)
//   { system, messages:[{role:'user'|'assistant', content}], maxTokens, temperature, tool? }
//   content = 문자열 | [{type:'text', text} | {type:'image', mediaType, data(base64)}]
//   tool    = { name, description, schema }  ← 답을 정해진 JSON 모양으로 받아야 할 때
// 정보
//   { academyId }  ← 학원별 사용량 집계용. 학생 이름·질문 원문은 넘기지 않는다
// 응답 (공통 형식)
//   { text, toolInput, usage, provider, model, usedFallback, attempts, requestId, ms, promptVersion }
// =====================================================================
const crypto = require('crypto');
const { taskConfig, TASKS, PROMPT_VERSIONS } = require('../models');
const pricing = require('../pricing');
const usageLog = require('../usageLog');
const { redact } = require('../../lib/redact');

const PROVIDERS = { anthropic: require('./anthropic') };
const RETRY_BASE_MS = Number(process.env.AI_RETRY_BASE_MS || 500); // 재시도 전 기다림 (0.5초 → 1초 …, 최대 4초)

// 기능마다 연결을 서버 시작 때 한 번 만든다 (기능별 시간제한이 다르므로)
const setup = {};
for (const task of TASKS) {
  const cfg = taskConfig(task);
  const clients = {};
  for (const p of [cfg.provider, cfg.fallback?.provider].filter(Boolean)) {
    if (!PROVIDERS[p]) throw new Error(`연결되지 않은 AI 회사: ${p}`);
    clients[p] ||= PROVIDERS[p].createClient(cfg);
  }
  setup[task] = { cfg, clients };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function complete(task, req, info = {}) {
  const s = setup[task];
  if (!s) throw new Error(`알 수 없는 AI 기능: ${task}`);
  const { cfg, clients } = s;
  const requestId = crypto.randomUUID(); // 이 요청의 재시도·대체 모델 시도를 모두 묶는 번호
  const t0 = Date.now();
  let attempt = 0;

  // 시도 1번: 부르고, 성공이든 실패든 기록을 남긴다
  const tryOnce = async (provider, model, isFallback) => {
    attempt += 1;
    const P = PROVIDERS[provider];
    const a0 = Date.now();
    const base = { requestId, attempt, academyId: info.academyId, task, provider, model, promptVersion: PROMPT_VERSIONS[task], isFallback };
    try {
      const out = await P.call(clients[provider], { ...req, model });
      usageLog.record({ ...base, ok: true, usage: out.usage, cost: pricing.estimate(provider, model, out.usage), latencyMs: Date.now() - a0 });
      return { ...out, provider, model, usedFallback: isFallback, attempts: attempt, requestId, ms: Date.now() - t0, promptVersion: PROMPT_VERSIONS[task] };
    } catch (e) {
      // 실패한 시도는 사용량을 알 수 없으므로 비용 '미확인' (0원으로 적지 않음)
      usageLog.record({ ...base, ok: false, errorType: P.classify(e), httpStatus: e.status, usage: null,
        cost: { costUsd: null, status: 'unknown', priceVersion: null }, latencyMs: Date.now() - a0 });
      throw e;
    }
  };

  const P = PROVIDERS[cfg.provider];
  let lastErr;
  for (let i = 0; i <= cfg.retries; i++) {
    try {
      return await tryOnce(cfg.provider, cfg.model, false);
    } catch (e) {
      lastErr = e;
      if (i === cfg.retries || !P.isRetryable(e) || P.isFatal(e)) break;
      const wait = P.retryAfterMs(e) ?? RETRY_BASE_MS * 2 ** i + Math.random() * RETRY_BASE_MS / 2;
      console.error(`[ai] ${task} ${cfg.model} 실패 → ${Math.round(Math.min(wait, 4000))}ms 뒤 다시 시도:`, P.classify(lastErr), e.status || '');
      await sleep(Math.min(wait, 4000));
    }
  }
  const fb = cfg.fallback;
  const same = !fb || (fb.provider === cfg.provider && fb.model === cfg.model);
  if (same || P.isFatal(lastErr) || (!cfg.fallbackOnTimeout && P.isTimeout(lastErr))) throw lastErr;
  console.error('[ai] 모델', cfg.model, '실패 → 기본 모델로 재시도:', lastErr.status, redact(String(lastErr.message).slice(0, 200)));
  return tryOnce(fb.provider, fb.model, true);
}

module.exports = { complete };
