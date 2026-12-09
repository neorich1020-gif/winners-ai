// =====================================================================
// 기능별 AI 모델 설정 (한 곳에서만 관리)
//
// 멘트윈 코드의 다른 곳에는 AI 회사 이름이나 모델 이름을 적지 않는다.
// 어떤 기능이 어떤 회사의 어떤 모델을 쓸지는 이 파일과 환경변수(Render Environment)로만 정한다.
// → 모델을 바꿀 때 학생 화면·DB·학습 규칙은 건드리지 않는다.
//
// 기능(task)
//   tutor    : 학생 질문창 (힌트·풀이·사진 문제)  — 빠르고 저렴한 모델
//   feedback : 영작·풀이 첨삭 (손글씨 사진)        — 읽기 품질 우선
//   counsel  : 원장님 말투 주간 상담글            — 문장 품질 우선
//
// 환경변수 (기존 이름 그대로 사용)
//   AI_MODEL            기본 모델 (질문창, 그리고 다른 기능의 대체 모델)
//   AI_REPORT_MODEL     상담글 모델 (첨삭도 따로 정하지 않으면 이 모델)
//   AI_FEEDBACK_MODEL   첨삭 모델 (선택)
//   AI_TIMEOUT_MS / AI_MAX_RETRIES / AI_FEEDBACK_TIMEOUT_MS / AI_REPORT_TIMEOUT_MS
//
// 지금 연결된 회사(provider)는 'anthropic'(Claude) 하나뿐이다.
// 다른 회사를 붙일 때는 src/ai/providers/ 에 파일 하나를 추가하고 여기 provider 값만 바꾼다.
// =====================================================================

const DEFAULT_MODEL = 'claude-haiku-4-5-20251001';

// 프롬프트(AI에게 주는 지시문) 버전. 지시문을 고치면 날짜를 올린다.
// 모델을 바꾸기 전후 결과를 비교할 때 어떤 지시문으로 나온 답인지 구분하는 데 쓴다.
const PROMPT_VERSIONS = {
  tutor: 'tutor-2026-10-31',
  feedback: 'feedback-2026-10-31',
  counsel: 'counsel-2026-10-31',
};

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

function taskConfig(task, env = process.env) {
  const base = env.AI_MODEL || DEFAULT_MODEL;
  const report = env.AI_REPORT_MODEL || base;
  switch (task) {
    case 'tutor':
      // 25초 제한, 실패하면 같은 모델로 1번만 다시 시도 → 학생이 오래 기다리지 않게
      return { provider: 'anthropic', model: base, fallback: null,
        timeoutMs: num(env.AI_TIMEOUT_MS, 25000), maxRetries: num(env.AI_MAX_RETRIES, 1), fallbackOnTimeout: false };
    case 'feedback':
      // 45초 제한. 실패하면 기본 모델로 1번 더. 시간 초과는 학생이 너무 오래 기다리므로 바로 안내
      return { provider: 'anthropic', model: env.AI_FEEDBACK_MODEL || report, fallback: { provider: 'anthropic', model: base },
        timeoutMs: num(env.AI_FEEDBACK_TIMEOUT_MS, 45000), maxRetries: 0, fallbackOnTimeout: false };
    case 'counsel':
      // 45초 제한. 원장님 화면 작업이라 시간 초과여도 기본 모델로 1번 더
      return { provider: 'anthropic', model: report, fallback: { provider: 'anthropic', model: base },
        timeoutMs: num(env.AI_REPORT_TIMEOUT_MS, 45000), maxRetries: 0, fallbackOnTimeout: true };
    default:
      throw new Error(`알 수 없는 AI 기능: ${task}`);
  }
}

const TASKS = ['tutor', 'feedback', 'counsel'];

module.exports = { taskConfig, TASKS, PROMPT_VERSIONS, DEFAULT_MODEL };
