# 편입영어 올인원 마스터

편입영어 시험을 한 달 앞두고 **단어 · 독해 어휘 · 문법 · 모의고사 · 취침 오디오**를 하나로 합친
단일 페이지 학습 PWA입니다. 설치 없이 브라우저에서 열고, 홈 화면에 추가하면 오프라인에서도 동작합니다.

- 라이브: https://ehd9324.github.io/transfer-master/
- 단일 파일: `편입영어_완전복합_마스터_최종판.html` (다운로드 후 열어도 그대로 동작)

## 구성

| 탭 | 내용 |
|---|---|
| 🏠 홈 | 시험 D-Day(수정 가능) · 오늘 통합 할당량(단어+문법 합산, 목표 30/50/100/150/직접) · 연속 학습일 · 4개 바로가기 · 통합 학습 현황 · 백업/복원(JSON) |
| 📚 단어 | 핵심어휘 1,852 / 독해 고빈출 560 전환 · 카드(좌우 스와이프 → 외웠어요 / ← 헷갈려요, ↩️ 되돌리기) · 퀴즈(뜻·동의어·빈칸·혼동어 59쌍·타임어택 3/5초·🔥 오답 집중 격파) · 암기표(파생어 포함, 검색·가리기·탭 확인) |
| 📘 문법 | 10단원 30개념(공식·함정·예문, ⭐북마크) · 140실전 문항(빈칸 70 + 밑줄 오류 70) · 단원별·유형별 풀이 · 타임어택 · 3단 해설(① 해석 → ② 핵심 근거 → ③ 선지별 정오 이유) · 관련 개념 바로가기 · 오답노트 |
| 📝 모의 | 하프 20문항/15분 · 실전 40문항/30분 · 어휘 동의어 40% + 논리 빈칸 35% + 실전 문법 25%(빈칸·밑줄) · OMR 점프판 · 카운트다운 · 100점 환산·소요 시간·영역별/단원별 정답률·약점 진단·회차별 추이·전 문항 해설 |
| 🎧 듣기 | 1,852 / 560 연동 · 영어 발음 → 대표 뜻 2~3개(어원·팁 제외) · 예문 함께 읽기(기본 OFF) · 취침 타이머 10/20/30/60분 · 속도 0.8/1.0/1.2x · 간격 3단계 · 🌙 취침 블랙 화면 |

## 데이터

- 어휘 1,852 + 독해 560 + 혼동어 59쌍 (검수 완료본)
- 문법 10단원 30개념 · 140문항 (전수 검증 통과본: 선지 중복·해설 누락·밑줄 마커 검사)

## 파일

```
index.html                 앱 본체(데이터 인라인, 단일 파일)
manifest.webmanifest       PWA 매니페스트
sw.js                      서비스워커 (cache: transfer-master-v1)
icon-192.png               아이콘
icon-512.png
icon-maskable-512.png
```

## 저장

학습 기록(외웠어요·헷갈림·문법 오답·모의고사 회차·D-Day·오늘 할당량)은 브라우저 `localStorage`에만
저장됩니다. 서버로 전송되지 않으며, 홈의 **통합 학습 백업 / 복원(JSON)** 으로 내보내고 되살릴 수 있습니다.

## 함께 쓰는 앱 (같은 저장소의 하위 폴더)

| 주소 | 내용 |
|---|---|
| `/kyonggi/` | **경기대 편입영어 실전** — 40문항·60분·4지선다. 동형 모의고사 3회 + 실제 기출 2026·2025·2023 120문항(공식 정답표 대조), 어휘 카드 200, 문법 24포인트 O/X 96문장, 오답 복습장·5문항 드릴·필기 오버레이·테마(기본/미색/다크) |
| `/univ-diagnosis/` | **대학별 편입영어 진단** — 인서울·수도권 22개 대학(여대 제외). 대학별 실제 문항 수·시간·영역 배점 그대로 출제. 20문항 맞춤 진단(1~4차, 회차마다 새 문항) + 실전 풀세트, 영역·유형별 강약점 진단, 시간 진단, 맞춤 처방, 누적 정확도(오차 ±%p), 애플펜슬 필기 |
| `/vocab-lab/` | 편입 어휘 실험실 |
| `/diagnosis/` | 진단 도구 |

각 하위 앱의 서비스워커는 그 폴더 범위(`/transfer-master/<앱>/`)에서만 동작하며, 루트 서비스워커는 건드리지 않습니다.

## 🎼 배경음악 음원 출처 (memorization 앱)

`/memorization/`의 집중 사운드 중 **클래식**·**잔잔한 로파이** 테마에 쓰는 음원 목록입니다.
새로 넣은 클래식 11곡은 위키미디어 공용(Wikimedia Commons)의 연주를 64kbps 모노 mp3로 줄여 담았습니다.
작곡가는 모두 퍼블릭 도메인이고, 아래 표기된 연주 라이선스를 따릅니다.

| 곡 | 연주 | 라이선스 | 원본 |
|---|---|---|---|
| 짐노페디 1번 (사티) | 마이클 로크 (기타) | 퍼블릭 도메인 | [Commons](https://commons.wikimedia.org/wiki/File:Satie_Gymnopedie_No_1_performed_by_Michael_Laucke.flac) |
| 짐노페디 3번 (사티) | 마이클 로크 (기타) | 퍼블릭 도메인 | [Commons](https://commons.wikimedia.org/wiki/File:Satie_Gymnopedie_No_3_performed_by_Michael_Laucke.flac) |
| 달빛 / Clair de Lune (드뷔시) | 익명 피아노 (1905년 출판본) | 퍼블릭 도메인 | [Commons](https://commons.wikimedia.org/wiki/File:Clair_de_Lune_by_Claude_Debussy_(1905,_piano_solo).opus) |
| 월광 소나타 1악장 (베토벤) | 폴 핏먼, Musopen | 퍼블릭 도메인 | [Commons](https://commons.wikimedia.org/wiki/File:Ludwig_van_Beethoven_-_sonata_no._14_in_c_sharp_minor_%27moonlight%27,_op._27_no._2_-_i._adagio_sostenuto.ogg) |
| G선상의 아리아 (바흐) | 미 공군 밴드 Air Force Strings | 퍼블릭 도메인 | [Commons](https://commons.wikimedia.org/wiki/File:Air_-_Air_Force_Strings_-_United_States_Air_Force_Band.mp3) |
| 전주곡 1번 다장조 BWV 846 (바흐) | 이시자카 기미코 (피아노) | CC0 1.0 | [Commons](https://commons.wikimedia.org/wiki/File:Kimiko_Ishizaka_-_Bach_-_Well-Tempered_Clavier,_Book_1_-_01_Prelude_No._1_in_C_major,_BWV_846.ogg) |
| 아침 / Morning Mood (그리그) | Musopen Symphony Orchestra | 퍼블릭 도메인 | [Commons](https://commons.wikimedia.org/wiki/File:Musopen_-_Morning.ogg) |
| 트로이메라이 (슈만) | Musopen | 퍼블릭 도메인 | [Commons](https://commons.wikimedia.org/wiki/File:Robert_Schumann_-_scenes_from_childhood,_op._15_-_vii._dreaming.ogg) |
| 캐논 (파헬벨) | 케빈 맥클라우드 | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0) | [Commons](https://commons.wikimedia.org/wiki/File:Canon_in_D_Major_(ISRC_USUAN1100301).mp3) |
| 헝가리 무곡 1번 (브람스) | 미 공군 밴드 Strolling Strings | 퍼블릭 도메인 | [Commons](https://commons.wikimedia.org/wiki/File:Hungarian_Dance_No._1_-_Strolling_Strings_-_United_States_Air_Force_Band.mp3) |
| 왈츠 Op.39 15번 (브람스) | eldüendesüarez (피아노) | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | [Commons](https://commons.wikimedia.org/wiki/File:Brahms_-_Waltz_in_A-flat_Op-39_No-15_(Piano_Performance_by_eld%C3%BCendes%C3%BCarez).wav) |

- `잔잔한 로파이` 6곡은 이 앱을 위해 새로 만든 곡입니다(자유롭게 사용).
- 기존 `클래식` 10곡(모차르트·쇼팽·비발디)과 나머지 테마 곡은 이전에 넣은 음원입니다.
- 앱 안에서도 🎧 → **음원 출처**에서 같은 목록을 볼 수 있습니다.
