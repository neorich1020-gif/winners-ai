# AI 사용량·비용 기록 (ai_calls)

AI를 한 번 부를 때마다(재시도·대체 모델 포함) `ai_calls` 표에 1줄을 남깁니다.
학원별·기능별·모델별·일별·월별 비용을 이 표에서 집계합니다.

## 원칙

- **재시도 비용 포함**: 재시도는 SDK가 아니라 연결 장치(`src/ai/providers/index.js`)가 직접 하므로, 시도 하나하나가 기록됩니다.
- **중복 집계 없음**: 같은 요청의 시도는 `request_id`로 묶이고, `(request_id, attempt)`가 같은 줄은 다시 저장되지 않습니다.
- **미확인은 0원이 아님**: 사용량을 알 수 없는 시도(실패·시간 초과)나 단가표에 없는 모델은 `cost_usd = NULL`, `cost_status = 'unknown'`으로 남깁니다.
- **개인정보 없음**: 질문·답변 원문, 학생 이름·연락처·사진, 오류 원문, API 키는 저장하지 않습니다. 학원 ID와 숫자만 저장합니다.
- **학습 기능 우선**: 기록은 기다리지 않고 뒤에서 저장합니다. 저장이 실패해도 학생 질문·첨삭은 그대로 진행되고, 경고 로그만 10분에 한 번 남깁니다.

## 표 구조

| 컬럼 | 형식 | 목적 |
| --- | --- | --- |
| id | BIGSERIAL | 줄 번호 |
| request_id | UUID | 요청 고유 ID (재시도·대체 모델을 묶음) |
| attempt | SMALLINT | 1 = 첫 시도, 2 이상 = 재시도·대체 모델 |
| academy_id | UUID | 학원 ID (학원별 분리·집계) |
| task | TEXT | 기능: tutor(질문창), feedback(첨삭), counsel(상담글) |
| provider, model | TEXT | AI 공급자와 모델명 |
| prompt_version | TEXT | 프롬프트 버전 (`src/ai/models.js`) |
| is_fallback | BOOLEAN | 대체 모델로 부른 시도인지 |
| ok | BOOLEAN | 성공 여부 |
| error_type | TEXT | 오류 종류: timeout, auth, billing, not_found, rate_limit, overloaded, server, bad_request, network, other |
| http_status | SMALLINT | 오류 상태 번호 |
| input_tokens, output_tokens | INTEGER | 입력·출력 토큰 (NULL = 모름) |
| cache_write_tokens, cache_read_tokens | INTEGER | 캐시 쓰기·읽기 토큰 |
| usage_extra | JSONB | 공급자별 추가 사용량 (숫자·짧은 값만, 예: service_tier) |
| cost_usd | NUMERIC(12,6) | 추정 비용(달러). NULL = 미확인 |
| cost_status | TEXT | estimated(추정함) 또는 unknown(미확인) |
| price_version | TEXT | 적용한 단가표 버전 (`src/ai/pricing.js`) |
| latency_ms | INTEGER | 응답 시간 |
| created_at | TIMESTAMPTZ | 요청 일시 |

- 인덱스: `(request_id, attempt)` 고유, `(academy_id, created_at)` 학원별 기간 집계, `(created_at)` 보관기간 삭제.
- 학원 분리: 다른 표와 같은 `tenant_isolation` 정책(RLS). 웹 요청 계정은 자기 학원 줄을 **조회만** 할 수 있고, 쓰기·삭제는 스케줄러 계정만 합니다.
- 재시도 횟수 = 같은 `request_id`의 줄 수 − 1.

## 예상 저장 용량

시험 DB에 2만 줄을 넣어 재 보니 인덱스를 포함해 **1줄에 약 350바이트**였습니다.

| 사용 규모 | 하루 호출 | 400일 보관 시 |
| --- | --- | --- |
| 시범 1개 반 (20명 × 하루 5회) | 약 100 | 약 14 MB |
| 위너스학원 전체 (70명 × 하루 5회) | 약 350 | 약 50 MB |
| 학원 10곳 | 약 3,000 | 약 420 MB → 월별 요약표로 옮기고 원본은 짧게 보관 필요 |

## 보관 기간과 삭제

- 기본 **400일(약 13개월)**: 작년 같은 달과 비교할 수 있는 최소 기간입니다.
- 매일 새벽 3시 30분 기존 파기 작업에서 함께 삭제합니다. `AI_CALLS_RETENTION_DAYS`로 바꿀 수 있고, 최소 31일입니다.
- 학원이 탈퇴해 `academies`에서 지워지면 그 학원 기록도 함께 지워집니다(`ON DELETE CASCADE`).
- 개인정보가 없어 학생 삭제 요청의 대상은 아니지만, 학원 ID로 묶여 있으므로 학원 단위 삭제는 위와 같이 됩니다.

## 집계

원장 화면용 API: `GET /api/director/ai-usage?from=YYYY-MM-DD&to=YYYY-MM-DD&by=day|month|task|model` (원장만).

반환 값: 요청 수, 실패 요청 수, 시도 수, 재시도 수, 대체 모델 수, 토큰 합계, 추정 비용 합계, 비용 미확인 시도 수, 평균 응답 시간.
모델별로 볼 때는 대체 모델로 넘어간 요청이 두 모델에 모두 잡힐 수 있습니다. 시도는 겹치지 않습니다.

## 마이그레이션과 되돌리기

- 추가: 서버가 시작할 때 `db/migrations.sql`이 `CREATE TABLE IF NOT EXISTS`로 표를 만듭니다. 기존 표·데이터는 바꾸지 않습니다.
- 되돌리기: 이전 버전 코드로 되돌린 뒤 `DROP TABLE ai_calls;`. 이전 코드는 이 표를 쓰지 않아 표가 남아 있어도 문제없습니다.
- 시험(2026-12-11): 기존 데이터가 든 DB에 적용 → 학원·반·학생·질문 기록 지문 동일, 두 번 시작해도 동일, 표 삭제 후 이전 버전 시작 정상.
