# AI 연결 장치 (Adapter) 안내

멘트윈의 모든 AI 호출은 `src/ai/providers/index.js`의 `complete(기능, 요청)` 하나를 거칩니다.
질문창·첨삭·상담글 코드는 어느 AI 회사를 쓰는지 모릅니다. 힌트 단계, 정답 가리기, 첨삭 형식 검사, 저장은 회사와 상관없이 멘트윈 코드에 있습니다.

## 파일 구성

| 파일 | 하는 일 |
| --- | --- |
| `src/ai/models.js` | 기능별 회사·모델·시간제한·대체 모델, 프롬프트 버전 |
| `src/ai/providers/index.js` | 공통 호출 `complete()`, 대체 모델로 다시 시도하는 규칙 |
| `src/ai/providers/anthropic.js` | Claude 연결 (현재 유일한 연결) |
| `src/ai/pricing.js` | 추정 비용용 단가표 (버전 이름 포함) |
| `src/ai/usageLog.js` | 호출마다 사용량·비용 기록 (`docs/AI_USAGE.md`) |
| `tests/ai-adapter.js` | 연결 장치 시험 (DB 없이 실행) |
| `tests/ai-usage.js` | 사용량 기록 시험 (시험 DB) |
| `tests/ai-live.js` | 실제 API 검증 (키가 있는 시험 환경에서만, 비용 발생) |

## 기능별 설정 (현재 값)

| 기능 | 모델 (환경변수) | 시간제한 | 실패 시 |
| --- | --- | --- | --- |
| tutor (질문창) | `AI_MODEL` | 25초, 시간 초과·과부하·서버 오류면 같은 모델로 1번 재시도 | 학생에게 안내 문구 |
| feedback (첨삭) | `AI_FEEDBACK_MODEL` → `AI_REPORT_MODEL` → `AI_MODEL` | 45초 | `AI_MODEL`로 1번 더 (시간 초과는 제외) |
| counsel (상담글) | `AI_REPORT_MODEL` → `AI_MODEL` | 45초 | `AI_MODEL`로 1번 더 |

키 오류(401)와 크레딧 부족은 다른 모델로 다시 시도하지 않고 바로 알립니다.
재시도는 SDK가 아니라 연결 장치가 직접 합니다(SDK `maxRetries: 0`). 그래서 재시도 한 번 한 번이 사용량 기록에 남습니다.

> 주의 (2026-12-11 확인): `render.yaml`의 `AI_REPORT_MODEL=claude-sonnet-4-5`는 2026-11-30에 공식 API에서 종료됐습니다. 호출하면 404가 나고 `AI_MODEL`(Haiku)로 대체됩니다. 대체 권장 모델은 `claude-sonnet-5-5`이며, 바꾸기 전에 실제 첨삭 시험이 필요합니다. ([모델 종료 안내](https://platform.claude.com/docs/en/about-claude/model-deprecations))

## 공통 형식

요청
```
{ system, maxTokens, temperature,
  messages: [{ role: 'user' | 'assistant', content }],
  tool?: { name, description, schema } }
content = 문자열 | [{ type: 'text', text } | { type: 'image', mediaType, data(base64) }]
```

응답
```
{ text, toolInput,
  usage: { inputTokens, outputTokens, cacheWriteTokens, cacheWrite1hTokens, cacheReadTokens, extra },
  provider, model, usedFallback, attempts, requestId, ms, promptVersion }
```

호출 정보 (세 번째 인자)
```
{ academyId }   ← 학원별 사용량 집계용. 학생 이름·원문은 넘기지 않음
```

## 다른 AI 회사를 붙이는 순서

1. `src/ai/providers/<회사>.js`를 만들고 `anthropic.js`와 같은 7가지를 내보냅니다: `createClient`, `call`, `isFatal`, `isTimeout`, `isRetryable`, `classify`, `retryAfterMs`.
2. `src/ai/providers/index.js`의 `PROVIDERS`에 한 줄 추가합니다.
3. `src/ai/models.js`에서 시험할 기능 하나의 `provider`·`model`만 바꿉니다.
4. `tests/ai-adapter.js`와 전체 시험을 돌리고, 같은 문제 세트로 기존 모델과 비교한 뒤 원장님 승인을 받아 배포합니다.
5. 새 회사로 학생 정보(별명·질문·사진)가 가므로, 그 회사의 데이터 보관·학습 활용·국외 이전 조건을 먼저 확인합니다.

## OpenAI·Gemini 확장 검토 (2026-12-11, 구현하지 않음)

**결론: 질문창·첨삭·상담글 코드, DB, 학생 화면은 고칠 필요가 없습니다.** 공급자 파일 1개, 단가표, 설정 몇 줄만 더하면 됩니다.
다만 답의 품질은 같은 문제 세트로 비교해 보기 전에는 알 수 없고, 아래 표의 차이를 연결 파일 안에서 맞춰야 합니다.
공급자별 API 형식은 기억에 의존한 요약이므로, 실제 연결할 때 각 회사의 최신 문서로 다시 확인해야 합니다.

| 공통 형식 | Claude (현재) | OpenAI | Gemini |
| --- | --- | --- | --- |
| system | `system` | system(또는 developer) 메시지 | `systemInstruction` |
| 역할 | user / assistant | user / assistant | user / model |
| 사진 `{type:'image', mediaType, data}` | base64 image 블록 | data URL 이미지 | `inlineData {mimeType, data}` |
| 정해진 형식 `tool` | tool_use + tool_choice | 함수 호출 또는 구조화 출력(JSON Schema) | functionDeclarations + 함수 호출 강제 또는 responseSchema |
| maxTokens | max_tokens | 최대 출력 토큰 (모델에 따라 이름 다름) | maxOutputTokens |
| 사용량 | 입력·출력·캐시 쓰기·읽기 | 입력·출력, 캐시 토큰이 입력에 포함되어 따로 빼야 함, 추론 토큰 | 입력·출력·캐시·생각(thought) 토큰 |

### 공통 인터페이스 점검 결과

| 항목 | 상태 | 필요한 일 |
| --- | --- | --- |
| 요청 형식 (지시문·대화·사진·정해진 형식) | 충분 | 공급자 파일에서 변환만 |
| 응답 형식 (글·정해진 형식 답·사용량) | 충분 | 캐시 토큰 의미를 공통 형식(입력 = 캐시 제외)에 맞춰 변환 |
| 첨삭 결과 형식(JSON Schema) | 보완 필요 | 일부 공급자의 엄격 모드는 모든 속성 필수, 추가 속성 금지, `maxItems` 미지원 등. 공급자 파일에서 스키마를 변환하고, 서버의 기존 형식 검사는 유지 |
| 질문창 판정 태그([HINT] 등) | 품질 확인 필요 | 형식은 공급자와 무관하지만 모델이 태그를 지키는 비율이 다를 수 있음. 비교 시험 필수 |
| 오류 분류·재시도 | 충분 | 공급자별 `classify`·`isRetryable`·`isFatal` 작성 |
| 단가·비용 기록 | 충분 | `pricing.js`에 공급자 표 추가. 표에 없으면 자동으로 '미확인' |
| 원장 화면 오류 문구 | 보완 필요 | `src/server.js`의 안내(ANTHROPIC_API_KEY, Claude 크레딧)가 Claude 기준. 공급자 이름을 받아 쓰게 약 10줄 수정 |
| 시험 | 보완 필요 | 기존 시험은 Claude SDK를 가짜로 바꿔 끼움. 새 공급자도 같은 방식의 가짜 응답 시험 추가 |
| 개인정보 | 사전 확인 필요 | 학생 별명·질문·사진이 새 회사로 전송됨. 데이터 보관·학습 활용·국외 이전 조건 확인과 고지 검토 |

### 예상 수정 범위 (공급자 1곳당)

| 파일 | 변경 | 분량 |
| --- | --- | --- |
| `src/ai/providers/<회사>.js` | 새로 | 약 100줄 |
| `src/ai/providers/index.js` | `PROVIDERS`에 1줄 | 1줄 |
| `src/ai/pricing.js` | 단가 행 추가 | 5~10줄 |
| `src/ai/models.js` | 시험할 기능의 provider·model, 키 환경변수 | 2~5줄 |
| `src/server.js` | 원장 화면 오류 문구를 공급자 기준으로 | 약 10줄 (첫 확장 때 한 번) |
| `tests/` | 가짜 응답 시험 + 실제 비교 시험 | 약 150줄 |
| 질문창·첨삭·상담글·DB·학생 화면 | 없음 | 0 |

공급자 1곳당 연결 1~2일, 같은 문제 세트 비교 시험 1~2일로 예상합니다.
자동 전환(한 회사가 멈추면 다른 회사로)은 공급자를 하나 더 붙인 뒤 `models.js`의 `fallback`에 그 회사를 적으면 되는 구조입니다. 개인정보 조건과 비용 한도를 확인한 뒤에만 켭니다.
