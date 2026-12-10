# AI 연결 장치 (Adapter) 안내

멘트윈의 모든 AI 호출은 `src/ai/providers/index.js`의 `complete(기능, 요청)` 하나를 거칩니다.
질문창·첨삭·상담글 코드는 어느 AI 회사를 쓰는지 모릅니다. 힌트 단계, 정답 가리기, 첨삭 형식 검사, 저장은 회사와 상관없이 멘트윈 코드에 있습니다.

## 파일 구성

| 파일 | 하는 일 |
| --- | --- |
| `src/ai/models.js` | 기능별 회사·모델·시간제한·대체 모델, 프롬프트 버전 |
| `src/ai/providers/index.js` | 공통 호출 `complete()`, 대체 모델로 다시 시도하는 규칙 |
| `src/ai/providers/anthropic.js` | Claude 연결 (현재 유일한 연결) |
| `tests/ai-adapter.js` | 연결 장치 시험 (DB 없이 실행) |

## 기능별 설정 (현재 값)

| 기능 | 모델 (환경변수) | 시간제한 | 실패 시 |
| --- | --- | --- | --- |
| tutor (질문창) | `AI_MODEL` | 25초, 같은 모델 1번 재시도 | 학생에게 안내 문구 |
| feedback (첨삭) | `AI_FEEDBACK_MODEL` → `AI_REPORT_MODEL` → `AI_MODEL` | 45초 | `AI_MODEL`로 1번 더 (시간 초과는 제외) |
| counsel (상담글) | `AI_REPORT_MODEL` → `AI_MODEL` | 45초 | `AI_MODEL`로 1번 더 |

키 오류(401)와 크레딧 부족은 다른 모델로 다시 시도하지 않고 바로 알립니다.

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
{ text, toolInput, usage: { inputTokens, outputTokens },
  provider, model, usedFallback, ms, promptVersion }
```

## 다른 AI 회사를 붙이는 순서

1. `src/ai/providers/<회사>.js`를 만들고 `anthropic.js`와 같은 4가지를 내보냅니다: `createClient`, `call`, `isFatal`, `isTimeout`.
2. `src/ai/providers/index.js`의 `PROVIDERS`에 한 줄 추가합니다.
3. `src/ai/models.js`에서 시험할 기능 하나의 `provider`·`model`만 바꿉니다.
4. `tests/ai-adapter.js`와 전체 시험을 돌리고, 같은 문제 세트로 기존 모델과 비교한 뒤 원장님 승인을 받아 배포합니다.
5. 새 회사로 학생 정보(별명·질문·사진)가 가므로, 그 회사의 데이터 보관·학습 활용·국외 이전 조건을 먼저 확인합니다.
