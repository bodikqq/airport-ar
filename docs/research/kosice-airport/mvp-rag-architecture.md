# Рекомендований мінімальний набір (MVP) та архітектура пошуку для RAG

Дата оновлення: **29 листопада 2026 року** (версія корпусу `aerolens-rag-corpus-2.0`).
*Примітка: у межах цього завдання код RAG-пайплайна не реалізується; документ узгоджено 1:1 із полем `"mvp_priority": true` у [rag-corpus.json](rag-corpus.json) для подальшої інтеграції у стек (`FastAPI` Python 3.11 + `@aerolens/shared` TypeScript).*

---

## 1. Мінімальний набір корпусу для MVP (37 пріоритетних фрагментів)

Для стартового демо-асистента саме в **аеропорту Кошице (KSC)** відібрано **рівно 37 пріоритетних фрагментів (`"mvp_priority": true`)** із загальних **66 фрагментів** корпусу [rag-corpus.json](rag-corpus.json). Наземний міський транспорт (розклади/тарифи DPMK, сценарій доїзду до вокзалу) та другорядні деталі винесено у **Layer 2 (`"mvp_priority": false`, 29 фрагментів)**, щоб фокус MVP зосереджувався саме на терміналі й пасажирських процедурах KSC:

1. **Аеропорт KSC: термінал, зони, процедури, сервіси та контакти (7 фрагментів):**
   - `ksc-identity-contacts`, `ksc-terminal-layout-zones`, `ksc-checkin-security-passport-gates`, `ksc-cafes-zones`, `ksc-business-lounge`, `ksc-parking-p1-p2-p3`, `ksc-carriers-inventory`.
2. **Критичні FAQ KSC (5 фрагментів):**
   - `faq-ksc-arrival-time`, `faq-ksc-checkin-bagdrop-boarding`, `faq-ksc-assistance`, `faq-ksc-lost-damaged-baggage`, `faq-ksc-opening-hours-overnight`.
3. **Авіаційна безпека та особливі потреби (4 фрагменти):**
   - `security-eu-liquids-gels`, `security-eu-medicines-babyfood`, `security-eu-batteries-powerbanks`, `prm-eu-1107-booking-and-late-request`.
4. **Права пасажирів і багаж (4 фрагменти):**
   - `rights-eu261-scope-and-active-law`, `rights-eu261-cancellation-rerouting-care`, `rights-eu261-delays`, `rights-montreal-baggage-liability`.
5. **Ключові перевізники KSC (4 фрагменти — без змішування тарифів):**
   - `airline-ryanair-baggage-fares`, `airline-ryanair-checkin-boarding-deadlines`, `airline-wizz-baggage-fares`, `airline-wizz-checkin-boarding-deadlines`.
6. **Практичні пасажирські сценарії в KSC (10 фрагментів):**
   - `scenario-where-to-checkin`, `scenario-security-and-passport-control`, `scenario-find-gate-or-service`, `scenario-where-to-eat`, `scenario-flight-cancelled`, `scenario-bag-not-arrived`, `scenario-bag-damaged`, `scenario-no-boarding-pass`, `scenario-need-assistance`, `scenario-unconfirmed-service`.
7. **Обов’язкові запобіжники меж даних (3 фрагменти):**
   - `boundary-live-operational-data`, `boundary-demo-map-vs-ksc`, `gap-unconfirmed-terminal-services`.

### Layer 2 (`mvp_priority: false`, 29 фрагментів)
Додатково підключаються з того ж файлу [rag-corpus.json](rag-corpus.json): розширені правила для Austrian / SWISS / LOT / Smartwings, деталі щодо дітей/тварин у Ryanair і Wizz Air, процедура скарги до SOI, повна таблиця винятків EU261, `prm-mobility-crutches-wheelchairs-dogs` (включно з конфліктом про милиці), дані `BENZE` та `LPS SR LZKZ`, `ksc-car-rentals`, міський транспорт DPMK (роздроблений на вікна `nov2026` / `dec2026` без змішування періодів), візово-митний блок та сценарії запізнення/помилки реєстрації/автобуса.

---

## 2. Рекомендований спосіб пошуку (Retrieval) та захист від типових помилок

### Чому чистий keyword-пошук або чистий vector-пошук окремо недостатні
- **Тільки ключові слова (BM25):** не ловить українські запити над англо-/словацькомовними документами (`павербанк`, `візочок`, `паркінг`), а поточний ASCII-нормалізатор у [backend/app/mock_assistant.py](../../../backend/app/mock_assistant.py) (`[a-z0-9]+`) відкидає кирилицю й словацьку діакритику.
- **Тільки ембедінги:** легко змішують схожі за змістом правила різних перевізників (`Ryanair` vs `Wizz Air`), тарифів (`Economy Light` vs `Classic`) та часових меж (`2026-11-30` vs `2026-12-01` чи `2027-10-23`).

### Архітектура in-process гібридного пошуку (FastAPI)
1. **Крок 1 — Детермінований pre-filter за метаданими (`category`, `carrier`, `valid_from`/`valid_until`, `mvp_priority`):**
   - Фільтрувати фрагменти із `valid_until < local_date` або `valid_from > local_date` (у зоні `Europe/Bratislava`), а також чужих перевізників, якщо перевізник відомий.
   - При запитах із тригерами live-статусу («який гейт», «чи відкрито зараз», «чи вільний паркінг») примусово додавати `boundary-live-operational-data`; при фізичній навігації — `boundary-demo-map-vs-ksc`; при запитах про аптеку / Wi-Fi / банкомат / обмін / камеру схову / медпункт — `gap-unconfirmed-terminal-services`.
2. **Крок 2 — Гібридне ранжування (`BM25 Unicode` + багатомовні ембедінги + `RRF`) + фільтр синтезу:**
   - Поєднання точного матчингу назв (`Benze`, `Fénix`, `Runway 01-19`, `Taxiway Alfa`, `Business Lounge`, `ACD`, `ACC`, `PIR`, `1519 SDR`, `143/1998`) з багатомовними ембедінгами (`BAAI/bge-m3` або `intfloat/multilingual-e5-small`).
   - Обов’язково передавати в контекст генератора поля `content_nature`, `retrieval_status`, `source_url`, `retrieved_at` та `uncertainty_notes`, щоб відповідь не видавала `grounded_author_synthesis` за дослівний текст закону чи сайту KSC і не приховувала статус `частковий` / `недоступний`.
3. **Крок 3 — Сумісність із контрактом маршрутизації та місць ([places.json](places.json)):**
   - [places.json](places.json) налічує **24 семантичних кандидатів KSC** із тримовними синонімами (`UK`/`EN`/`SK`), `access_zone` (`landside`/`airside`/`airside_non_schengen`/`outdoor_landside`), `spatial_relations` і **8 записів непідтверджених сервісів**, але всі записи мають `routing_enabled: false`, `coordinates: null`, `destination_id: null`. Тому асистент **не має права** повертати `START_NAVIGATION` до реальної інженерної розмітки термінала KSC.
