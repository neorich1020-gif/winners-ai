// =====================================================================
// AI 연결 장치 (Adapter)
//
// 멘트윈의 모든 AI 호출은 여기 complete(task, 요청) 하나만 거친다.
//   - 어느 회사·모델을 쓸지: src/ai/models.js
//   - 회사별 호출 방식: src/ai/providers/<회사>.js
//   - 질문창·첨삭·상담글 코드는 회사를 모른다 (힌트 규칙·정답 가리기·저장은 그대로 멘트윈 코드)
//
// 요청 (공통 형식)
//   { system, messages:[{role:'user'|'assistant', content}], maxTokens, temperature, tool? }
//   content = 문자열 | [{type:'text', text} | {type:'image', mediaType, data(base64)}]
//   tool    = { name, description, schema }  ← 답을 정해진 JSON 모양으로 받아야 할 때
// 응답 (공통 형식)
//   { text, toolInput, usage:{inputTokens, outputTokens}, provider, model, usedFallback, ms, promptVersion }
// =====================================================================
const { taskConfig, TASKS, PROMPT_VERSIONS } = require('../models');

const PROVIDERS = { anthropic: require('./anthropic') };

// 기능마다 연결을 서버 시작 때 한 번 만든다 (기능별 시간제한·재시도 설정이 다르므로)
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

async function complete(task, req) {
  const s = setup[task];
  if (!s) throw new Error(`알 수 없는 AI 기능: ${task}`);
  const { cfg, clients } = s;
  const t0 = Date.now();
  const run = async (provider, model, usedFallback) => {
    const out = await PROVIDERS[provider].call(clients[provider], { ...req, model });
    return { ...out, provider, model, usedFallback, ms: Date.now() - t0, promptVersion: PROMPT_VERSIONS[task] };
  };
  try {
    return await run(cfg.provider, cfg.model, false);
  } catch (e) {
    const fb = cfg.fallback;
    const p = PROVIDERS[cfg.provider];
    const same = !fb || (fb.provider === cfg.provider && fb.model === cfg.model);
    if (same || p.isFatal(e) || (!cfg.fallbackOnTimeout && p.isTimeout(e))) throw e;
    console.error('[ai] 모델', cfg.model, '실패 → 기본 모델로 재시도:', e.status, String(e.message).slice(0, 200));
    return run(fb.provider, fb.model, true);
  }
}

module.exports = { complete };
