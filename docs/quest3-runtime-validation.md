# Quest 3 Mixed-Reality Runtime Validation

> **Статус: PARTIALLY VERIFIED — user report, 2026-11-28.** Користувач
> підтвердив запуск AR у Meta Quest Browser, видимий passthrough і floor marker
> та стабільність маркера при повороті голови. Точні версії, діагностичні
> значення, вимір дрейфу та повний lifecycle ще не записані. Issue #3
> залишається **OPEN**; emulator і автоматичні тести не замінюють device evidence.

## 1. Межі та правила доказів

Перевіряється лише `xr-spike`: gesture-driven `immersive-ar`, passthrough,
reference space, початкова pose, пасивний floor marker, життєвий цикл сесії,
recovery після відмови та microphone permission. Навігація, floor map, route
rendering, QR і Unity поза межами issue.

Доказом для фізичних критеріїв є фактичне спостереження на Quest 3, заповнений
рядок evidence table, версії Browser/OS і, за можливості, screenshot або відео з
видимим реальним середовищем та маркером. Порожні клітинки не можна заповнювати
припущеннями. Якщо значення не вдалося отримати, треба явно записати причину та
залишити статус **NOT VERIFIED**.

## 2. Зафіксовані версії

| Компонент | Значення | Джерело / статус |
| --- | --- | --- |
| App package | `aerolens-xr-spike@0.1.0` | `xr-spike/package.json` |
| IWSDK | `@iwsdk/core@1.1.0` | `package.json`, `package-lock.json` |
| IWSDK Vite plugin | `@iwsdk/vite-plugin-dev@1.1.0` | `package.json`, `package-lock.json` |
| Three.js alias | `three` → `super-three@0.185.0` | `package.json`, `package-lock.json` |
| UIKit dependencies | `@pmndrs/uikit`, `-horizon`, `-lucide` усі `1.0.74` | `package.json`, `package-lock.json` |
| Vite | `7.1.4` | `package.json`, `package-lock.json` |
| TypeScript | `5.9.3` | `package.json`, `package-lock.json` |
| Vitest | `4.1.10` | `package.json`, `package-lock.json` |
| Lockfile | `lockfileVersion: 3` | `xr-spike/package-lock.json` |
| Node.js | `>=20.19.0 <21 \|\| >=22.12.0 <23 \|\| >=24.0.0` | `package.json` |
| Meta Quest Browser | **NOT VERIFIED / unknown** | Записати build під час device test |
| Quest OS / firmware | **NOT VERIFIED / unknown** | Записати версію під час device test |
| Meta WebXR runtime | **NOT VERIFIED / unknown** | Не виводити з desktop або emulator |
| Фактичний reference space | **NOT VERIFIED / unknown** | Визначити в активній AR-сесії |
| Passthrough blend на пристрої | **NOT VERIFIED / unknown** | Перевірити візуально та записати UI `Blend` |

Версії SDK/Vite у таблиці взяті з pinned dependencies. Версії runtime на шоломі
не можна вивести з цих файлів; вони мають бути отримані з UI Quest 3 під час
тесту. Точний шлях до відповідних системних екранів залежить від версії OS і в
цьому середовищі не підтверджений.

## 3. Evidence table

Нижче розділено підтвердження користувача, часткові спостереження та ще не
проведені перевірки. Screenshot/відео не надано; текстове підтвердження в чаті
не містить точних числових значень або версій.

| ID | Критерій | Статус | Фактичне спостереження | Артефакт доказу | Тестувальник / дата |
| --- | --- | --- | --- | --- | --- |
| D1 | Browser і headset/OS versions записані | **NOT VERIFIED** | | | |
| D2 | HTTPS app відкривається на шоломі; secure context підтверджено | **PARTIAL / user-reported** | Сторінка відкрилася через Wi-Fi; після виправлення CSS AR запустився. Статус сертифіката і показник HTTPS окремо не записані. | Текстове повідомлення в чаті | Користувач / 2026-11-28 |
| D3 | Реальний світ/passthrough видно в активній AR | **PASS / user-reported** | Користувач підтвердив успішний вхід у AR, видиму реальну кімнату й віртуальний маркер. | Текстове повідомлення в чаті | Користувач / 2026-11-28 |
| D4 | Reference space і floor tracking придатні для перевірки | **NOT VERIFIED** | | | |
| D5 | Floor marker лишається на виміряному checkpoint під час стояння | **PARTIAL / user-reported** | Маркер видно на підлозі й він лишається на місці при повороті голови; checkpoint і числовий drift не виміряні. | Текстове повідомлення в чаті | Користувач / 2026-11-28 |
| D6 | Маркер стабільний під час 360° повороту та обходу | **PARTIAL / user-reported** | Поворот голови перевірено; повний 360° поворот та обхід із вимірюванням ще не підтверджені. | Текстове повідомлення в чаті | Користувач / 2026-11-28 |
| D7 | Head pose оновлюється під час руху | **NOT VERIFIED** | | | |
| D8 | Controller count/pose доступні та оновлюються | **NOT VERIFIED** | | | |
| D9 | Відмова в дозволі дає recovery/non-XR fallback, не blank screen | **NOT VERIFIED** | | | |
| D10 | Exit і re-enter працюють без перезавантаження сторінки | **NOT VERIFIED** | | | |
| D11 | Microphone permission smoke test проходить, потік зупиняється | **NOT VERIFIED** | | | |

Emulator smoke test, typecheck і build можна вести окремо як інженерні
перевірки, але **не можна** переносити їхні результати в D1–D11 як device
evidence.

## 4. Передумови фізичного тесту

1. Використовуйте заряджений Meta Quest 3, свіжий Meta Quest Browser і
   зафіксуйте точні версії Browser та Quest OS/firmware.
2. Підготуйте безпечну, добре освітлену ділянку підлоги. Перевірте межі Quest і
   не виконуйте тест у небезпечній зоні.
3. Наклейте або позначте на підлозі контрольний checkpoint і підготуйте рулетку
   для вимірювання горизонтального зміщення.
4. Підключіть комп'ютер і Quest 3 до однієї локальної мережі. Відкрийте TCP
   `8081` лише в локальному firewall; не публікуйте dev server у публічний
   інтернет і не додавайте сторонній тунель.
5. У `xr-spike/` виконайте `npm ci && npm run dev`. Сервер слухає
   `0.0.0.0:8081`; Vite/IWSDK генерує HTTPS-сертифікат у `.iwsdk/https/` з SAN
   для localhost, loopback і non-internal IPv4-адрес.
6. Відкрийте на шоломі `https://<LAN_IP>:8081/?runtime=1` і прийміть попередження
   локального development certificate для цієї адреси, як описано в
   [офіційній інструкції IWSDK](https://iwsdk.dev/guides/02-testing-experience.html).
7. Перевірте `HTTPS: так` і `WebXR AR: так`, потім фактичний вхід в AR. Сам факт
   прийняття certificate warning не доводить, що secure context або XR працюють.

## 5. Покроковий тест

### D1–D2: версії та HTTPS launch

1. У Quest 3 знайдіть і запишіть точні версії Browser та OS/firmware. Запишіть
   також фактичний шлях, де їх було знайдено.
2. Запустіть dev server і відкрийте саме Network URL `https://<LAN_IP>:8081/?runtime=1`
   у Meta Quest Browser.
3. Прийміть попередження локального development certificate, якщо воно
   з’явиться. До входу в AR перевірте HTTPS-адресу та діагностику
   `HTTPS: так` і `WebXR AR: так`; запишіть фактичний статус сертифіката.
4. Зробіть screenshot екрана з версіями та/або URL/діагностикою. Не вважайте
   `localhost`, desktop browser або IWER emulator доказом D1–D2.

**Приймання:** версії записані; сторінка відкривається через HTTPS у secure
context; certificate warning локального dev-сервера та його прийняття
задокументовані; немає blank screen.

### D3–D4: passthrough, floor space і вхід у сесію

1. Натисніть **«Увійти в AR»**. Це має бути безпосередній user gesture.
2. Дозвольте просторовий трекінг/камеру, якщо Browser покаже запит.
3. Запишіть station: `phase`, `Reference`, `Tracking`, `Blend`, `Controllers`.
4. Подивіться на реальний світ: UI має бути видимим поверх passthrough. Чорний
   або повністю opaque фон є спостереженням, а не припустимим passthrough.
5. Запишіть, чи runtime повідомив `local-floor`. Якщо показано `local`, це
   degraded fallback: pose може бути usable, але floor alignment недостовірний.

**Приймання:** AR-сесія стартує після gesture; реальний світ видно; фактичний
reference space і blend mode записані. Для trusted floor alignment очікується
`local-floor`; `local` не приймається як floor evidence.

### D5–D6: checkpoint drift та 360° walk

1. Після появи floor marker позначте на фізичній підлозі центр маркера.
   Запишіть початкове положення.
2. Не рухаючись, поспостерігайте 30–60 секунд. Запишіть будь-яке зміщення
   маркера відносно позначки та `Tracking`/`Reference`.
3. Повільно поверніться на 360° і зупиніться. Перевірте, чи маркер повернувся до
   того самого фізичного checkpoint.
4. Обійдіть маркер по безпечній траєкторії, поверніться до позначки та
   виміряйте горизонтальне відхилення рулеткою. Запишіть максимальне
   відхилення, напрямок, приблизну тривалість і всі reset/втрати tracking.
5. Якщо був reference reset, запишіть момент і не продовжуйте вважати маркер
   calibrated: поточний adapter вимагає exit/re-enter.

**Приймання:** маркер видимий, не стрибає під час 360° повороту та обходу, а
виміряне відхилення й будь-які обмеження явно записані. Числовий tolerance у
issue не заданий; рішення про достатність для demo має ухвалити команда після
фактичного вимірювання.

### D7–D8: head і controller pose

1. Увійдіть в AR і дочекайтеся `Tracking: valid` та `pose valid`.
2. Повільно нахиліться, підніміть голову і зробіть кроки. Перевірте, що head
   XYZ у діагностиці змінюються узгоджено з рухом.
3. Візьміть контролери та рухайте ними. Перевірте кількість контролерів і
   відсутність помилки/зависання.
4. Запишіть, чи є controller `targetRay`/`grip` pose. Поточний UI показує
   controller count і head pose, але не всі controller pose деталі; для
   глибшої перевірки потрібен окремий test harness або console evidence, який у
   цьому репозиторії не наданий.

**Приймання:** head pose оновлюється; controller pose перевірені не лише за
кількістю source, а за фактичним `targetRay`/`grip` evidence. Якщо повну pose
неможливо зняти поточним UI, D8 не можна позначати PASS: треба зафіксувати
обмеження та додати test harness/console evidence.

### D9: rejection і recovery

1. Почніть з чистого/reset стану дозволів сайту. Точний шлях reset у Meta Quest
   Browser залежить від версії та має бути записаний.
2. Натисніть **«Увійти в AR»** і відхиліть запит просторового трекінгу/камери.
3. Перевірте, що UI показує зрозумілу причину й recovery-крок, звичайна
   сторінка залишається видимою, а не виникає blank screen.
4. Відновіть дозвіл у налаштуваннях сайту, якщо це можливо, і повторіть вхід.
   Якщо Browser не дозволяє скинути deny у цій сесії, запишіть це обмеження.

**Приймання:** denial приводить до actionable error/fallback; після дозволеного
відновлення можна повторити вхід, або обмеження runtime явно задокументоване.

### D10: exit і re-enter

1. В активній AR-сесії натисніть **«Завершити AR»**.
2. Перевірте, що UI перейшов у `ended`, сторінка не зникла, а дії відновлення
   доступні.
3. Натисніть **«Увійти знову»** без перезавантаження сторінки. Дозвольте запит,
   якщо він з'явиться.
4. Повторіть вихід через системне керування Quest/Browser і знову увійдіть.
5. Запишіть, чи нова сесія має новий lifecycle, чи marker знову розміщується
   від першої валідної pose, і чи не залишилися controllers/reference від
   попередньої сесії.

**Приймання:** exit і re-enter працюють без reload; після повторного входу немає
застарілої pose, маркер не вважається автоматично calibrated, blank screen не
виникає.

### D11: microphone smoke test

1. Натисніть **«Перевірити»** біля мікрофона. Запит має бути лише після цього
   gesture.
2. Дозвольте доступ і перевірте успішне повідомлення. Потік має одразу
   зупинитися; це не voice capture.
3. Повторіть із відмовою та перевірте actionable error.
4. Запишіть, чи Browser показав permission prompt усередині активної XR-сесії
   або лише у 2D UI; це важливе обмеження для майбутнього voice flow.

**Приймання:** без gesture запиту немає; успішний тест не залишає активний
медіапотік; denial дає зрозумілу помилку.

### Non-device fallback

Окремо від D1–D11 перевірте звичайний desktop browser та `localhost` emulator:
відсутність `navigator.xr`, unsupported `immersive-ar`, world boot failure і
звичайний non-XR стан не повинні давати blank screen. Це лише engineering
smoke test, не доказ passthrough, floor space, HTTPS на Quest або pose quality.

## 6. Відомі спостереження з коду та лімітації

- `iwsdk.config.json` задає `referenceSpace.type: local-floor`,
  `required: false` і fallback `local`; `SessionRuntime` послідовно запитує
  `local-floor`, потім `local`.
- `evaluatePoseValidity` вважає `local` даним лише для діагностики:
  `poseUsable: true`, але `floorAligned: false` і `canCalibrateRoute: false`.
- У `local` floor marker використовує оцінену підлогу `head.y - 1.6 m`, тому
  це degraded режим, не підстава для навігаційної калібровки.
- Reference reset переводить adapter у reset/invalid до завершення сесії;
  повторна калібровка вимагає exit/re-enter.
- `environmentBlendMode` є metadata. `additive`/`alpha-blend` не доводить, що
  користувач реально бачить passthrough; потрібне фізичне спостереження.
- IWSDK Vite plugin генерує локальний development certificate. Для фізичного
  шолома офіційний сценарій передбачає прийняття попередження браузера.
- Поточний UI показує head XYZ, reference, tracking, blend і controller count.
  Він не показує повний `targetRayPose`/`gripPose` кожного контролера.
- Базовий фізичний сценарій підтверджений користувачем у чаті; автоматизований
  доступ до Quest відсутній. Не підтверджені окремо критерії лишаються відкритими.
- Білий екран до входу в AR відтворено у браузері: CSS не був підключений, і
  canvas витісняв HUD за межі viewport. Виправлено явним stylesheet link у
  `index.html`; повторні browser smoke checks показали видимі кнопки й панель,
  без page errors. Користувач підтвердив, що сторінка після виправлення працює.
- Інженерні перевірки: `npm run check` — typecheck, 75/75 unit/integration tests
  і production build пройшли. Browser smoke перевірено з IWER та з його
  вимкненням за user agent; підміна user agent не є емуляцією Quest.

## 7. Typed adapter integration contract

Контракт експортується з `xr-spike/src/xr/session-state.ts`. Споживач має
імпортувати adapter/validity logic, а не читати DOM-діагностику як API.

```ts
interface PoseSessionSnapshot {
  phase: 'checking' | 'ready' | 'requesting' | 'active' | 'ended'
    | 'unsupported' | 'insecure-context' | 'failed';
  tracking: 'inactive' | 'pending' | 'valid' | 'lost' | 'reset';
  poseValid: boolean;
  referenceSpace: 'unknown' | 'local-floor' | 'local' | 'viewer' | 'unavailable';
  blendMode: 'opaque' | 'additive' | 'alpha-blend' | 'unknown';
  headPose: PoseSample | null;
  controllers: ControllerSample[];
  referenceResetAtMs: number | null;
}

interface PoseValidity {
  poseUsable: boolean;
  floorAligned: boolean;
  canCalibrateRoute: boolean;
  reason: 'ok' | 'no-session' | 'reference-reset'
    | 'reference-space-unavailable' | 'tracking-pending'
    | 'tracking-lost' | 'pose-invalid' | 'floor-estimated';
}

const adapter = new PoseSessionAdapter();
const unsubscribe = adapter.subscribe((snapshot) => {
  const validity = evaluatePoseValidity(snapshot);
  if (snapshot.phase !== 'active' || !validity.poseUsable) return;
  if (!validity.canCalibrateRoute) return; // e.g. local / floor-estimated
  if (snapshot.headPose == null) return;
  // consume snapshot.headPose and snapshot.controllers
});
```

Інтеграційні інваріанти:

- перевіряти `phase === 'active'` і `poseUsable` перед будь-яким використанням
  pose;
- для маршрутної калібровки брати лише `canCalibrateRoute === true`;
- `local` не вважати floor-aligned;
- після `referenceResetAtMs != null` не використовувати старі дані, доки не
  буде виконано exit/re-enter;
- `controllers` може бути порожнім; controller pose є optional;
- `PoseSample.emulatedPosition` передається як частина даних і не повинен
  маскуватися;
- unsubscribe викликати при dispose сторінки/компонента.

## 8. Офіційні джерела

- IWSDK: <https://iwsdk.dev/>
- Meta Immersive Web SDK: <https://github.com/meta/immersive-web-sdk>
- WebXR Device API (W3C): <https://www.w3.org/TR/webxr/>
- WebXR samples: <https://immersive-web.github.io/webxr-samples/>

Деталі, яких немає в pinned code/types або в цих джерелах, позначені вище як
**unknown / NOT VERIFIED**, а не як підтверджена поведінка.

## 9. Умова закриття issue

Issue #3 не можна закривати за результатами emulator, build, typecheck або
desktop browser. Для закриття потрібно:

1. заповнити D1–D11 фактичними спостереженнями й артефактами;
2. перевірити passthrough, floor marker, 360° walk, head/controller pose,
   permission rejection та exit/re-enter на реальному Quest 3;
3. зафіксувати Browser/OS/runtime versions і всі виявлені обмеження;
4. переконатися, що жоден фізичний критерій не залишився **NOT VERIFIED**.
