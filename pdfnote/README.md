# PDF 필기 노트 (pdfnote)

태블릿 가로 모드 우선 PDF 필기 PWA. 데이터는 기기 브라우저(IndexedDB)에만 저장됩니다.

## 진행 상태
- [x] 2단계: PDF 열기 · range 읽기 · 가상 스크롤 · 확대/축소 · 페이지 이동 · 썸네일 · 빠른 스크롤바 · 최근 문서
- [x] 3단계: 필기 도구(펜·형광펜·지우개·올가미·메모) · 펜 전용 모드 · 자동저장 · 실행 취소 100단계
- [x] 4단계: 검색 · 목차 · 북마크 · 필기한 페이지 목록 · 필기 포함 PDF 저장(80MB 초과 시 필기 페이지만 권장) · JSON 백업 · PWA · 설치 버튼
- [ ] 5단계: 종합 시험

## 성능 확인
주소 끝에 `#debug`를 붙이면 첫 페이지 표시 시간과 살아 있는 캔버스 수가 왼쪽 아래에 보입니다.

## 포함 라이브러리 (vendor/)
| 라이브러리 | 출처 | 버전 | 라이선스 | 위치 |
|---|---|---|---|---|
| PDF.js (pdfjs-dist, legacy 빌드) | https://github.com/mozilla/pdf.js | 6.2.108 | Apache-2.0 | vendor/pdfjs/ (cmaps·standard_fonts·wasm·iccs 포함) |
| pdf-lib | https://github.com/Hopding/pdf-lib | 1.17.1 | MIT | vendor/pdf-lib.min.js |
| perfect-freehand 방식 | https://github.com/steveruizok/perfect-freehand | 자체 재작성 | MIT(원본) | js/freehand.js — 원본 파일 대신 같은 원리(손떨림 보정·필압별 굵기·둥근 끝)를 작게 다시 씀 |

legacy 빌드는 구형 안드로이드 크롬에서도 동작하도록 선택했습니다.

## 단축키(PC)
Ctrl+F 검색 · B 북마크 · V 보기 · P 펜 · H 형광펜 · E 지우개(한 번 더: 부분/선 단위) · L 올가미 · T 메모 · G 페이지 이동
Ctrl+Z 실행 취소 · Ctrl+Y 다시 실행 · Delete 선택 삭제 · Ctrl+휠 확대

## 배포·갱신
- 주소: https://jhfafa2010.github.io/my-to-do-app/pdfnote/ (바꾸지 말 것 — 바꾸면 저장된 필기가 안 보임)
- 코드를 고치면 sw.js의 CACHE_VERSION을 올린 뒤 올리기 → 앱을 닫았다 열면 반영
- 백업 JSON에는 PDF 원본이 없음. 복원 후 같은 PDF를 다시 열면 필기가 자동으로 붙음
