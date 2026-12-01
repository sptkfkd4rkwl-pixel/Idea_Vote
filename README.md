# 💡 Idea Vote — 익명 아이디어 워크숍 & 실시간 투표 웹앱

워크숍이나 회의에서 참가자들이 로그인 없이 6자리 참여 코드만으로 자유롭게 아이디어를 익명 제출하고, 좋아요 투표를 통해 공감도가 높은 아이디어를 실시간으로 확인할 수 있는 Firebase 기반 웹 애플리케이션입니다.

- **배포 URL**: https://idea-vote-eunchae-26.web.app
- **상세 기획서**: [`Idea_Vote_PRD.md`](./Idea_Vote_PRD.md)

---

## ✨ 주요 기능

### 진행자 (Host)
- **Google 계정 로그인**: Firebase Authentication (`GoogleAuthProvider`) 기반 실제 Google OAuth 로그인
- **워크숍 관리**: 워크숍 생성·수정·삭제, 중복되지 않는 6자리 참여 코드 및 QR 코드 자동 생성
- **진행 상태 제어**: `대기 중` → `진행 중` → `일시 중지` → `종료됨` 상태 전환
- **단계별 잠금 제어**: 아이디어 제출 잠금 / 좋아요 투표 잠금 개별 토글
- **실시간 관리 및 발표 화면**:
  - 전체 아이디어 수, 총 좋아요 수, `LIVE` 상태 표시
  - 인기순(동점 시 최신순 우선) / 최신순 정렬 및 1~3위 강조 카드
  - 특정 아이디어 강조 표시 및 부적절한 아이디어 삭제
  - 대형 스크린용 **발표 화면(전체 화면)** 모드 지원 (`ESC` 키로 종료)
- **결과 내보내기**: 순위, 아이디어, 좋아요 수, 제출 시간을 UTF-8 BOM CSV 파일로 다운로드

### 참가자 (Participant)
- **로그인 없는 간편 입장**: 6자리 참여 코드 입력 또는 QR 코드 링크(`?code=XXXXXX`)로 바로 참여 (내부적으로 Firebase Anonymous Auth 자동 사용)
- **완전 익명성**: 익명 UID만 사용하여 작성자 신원 비공개
- **아이디어 제출**: 최대 300자 입력, 실시간 글자 수 카운터, 빈 내용 및 연속 제출(2초 쿨다운) 방지
- **좋아요 투표**: Firestore 트랜잭션 기반 좋아요 / 좋아요 취소 및 동일 아이디어 중복 투표 방지
- **실시간 동기화**: Cloud Firestore `onSnapshot` 리스너를 통해 모든 기기 간 실시간 반영

---

## 📁 프로젝트 구조

```text
Idea_Vote_PRD/
├── index.html              # 메인 HTML (참가자 입장, 진행자 로그인/대시보드/발표 화면, 모달)
├── styles.css              # 모바일 우선 반응형 UI 및 발표 화면 스타일시트
├── qrcode.js               # 외부 의존성 없는 오프라인 Canvas QR 코드 생성기
├── firebase-config.js      # Firebase 프로젝트 SDK 설정
├── app.js                  # Firebase Auth & Cloud Firestore 실시간 연동 로직
├── firebase.json           # Firebase Auth / Firestore / Hosting 설정
├── firestore.rules         # Cloud Firestore 보안 규칙
├── firestore.indexes.json  # Cloud Firestore 복합 인덱스 설정
├── .firebaserc             # Firebase 프로젝트 별칭 설정
├── Idea_Vote_PRD.md        # 제품 요구사항 정의서 (PRD)
└── README.md               # 프로젝트 안내 문서
```

---

## 🚀 배포 및 실행

- **라이브 웹앱**: [https://idea-vote-eunchae-26.web.app](https://idea-vote-eunchae-26.web.app)
- **로컬 테스트**: `npx -y firebase-tools@latest serve` 또는 로컬 정적 서버로 실행 (`localhost`에서 Google 로그인 팝업 테스트 가능)
