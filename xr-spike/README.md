# AeroLens XR Spike

На головній сторінці `/` відкрийте збережену кімнату або створіть нову
локацію. Quest надає геометрію зі Space Setup. **A справа** або **X зліва**
зберігає її з просторовим якорем і завершує AR. Під час повторного входу
застосунок відновлює геометрію вибраної кімнати.
[Інструкція сканування](../docs/floor-survey.md).

Діагностика passthrough, трекінгу й XR-сесії доступна на `/?runtime=1`.

Базовий запуск на Quest 3 **підтверджено користувачем 2026-11-28**: AR-сесія
стартує, passthrough і маркер видно, при повороті голови маркер лишається на місці.
Точні версії Browser/OS, значення Reference/Tracking/Blend, вимір дрейфу та повний
lifecycle ще не записані; issue залишається **OPEN** до завершення
[ручного протоколу](../docs/quest3-runtime-validation.md). Emulator, typecheck і
build не замінюють device evidence.

## Що перевіряє spike

- gesture-driven вхід в AR, вихід і повторний вхід без перезавантаження;
- запит `local-floor` з documented `local` fallback;
- пасивний floor marker, зафіксований після першої валідної head pose;
- typed `PoseSessionAdapter` зі станами tracking, reference reset і validity;
- діагностику passthrough blend mode, але фізичну видимість passthrough треба
  перевіряти очима;
- дії/повідомлення для unsupported runtime, відмови в дозволі та завершення
  сесії;
- microphone smoke test лише після явного натискання; потік одразу зупиняється;
- non-XR діагностичну панель замість blank screen, якщо XR недоступний.

## Версії

| Компонент | Версія / вимога |
| --- | --- |
| App package | `aerolens-xr-spike@0.1.0` |
| IWSDK SDK | `@iwsdk/core@1.1.0` |
| IWSDK Vite plugin | `@iwsdk/vite-plugin-dev@1.1.0` |
| Three.js alias | `three` → `super-three@0.185.0` |
| Vite | `7.1.4` |
| TypeScript | `5.9.3` |
| Vitest | `4.1.10` |
| Lockfile | `lockfileVersion: 3` |
| Node.js | `>=20.19.0 <21 || >=22.12.0 <23 || >=24.0.0` |

Точні версії зафіксовані в `package.json` і `package-lock.json`. Версії Meta
Quest Browser, прошивки шолома та WebXR runtime у цьому середовищі невідомі.

## Локальний запуск

```bash
# Спершу з кореня для залежностей спільного валідатора
npm ci
cd xr-spike
npm ci
npm run demo
```

Для фізичного демо використовуйте `npm run demo`: команда збирає застосунок і
віддає готові assets через HTTPS на `8081`. Так Quest не завантажує SDK як
десятки окремих dev-модулів. `npm run dev` лишається для редагування з HMR;
ці два сервери не запускайте одночасно на одному порту. Після змін коду
перезапустіть `npm run demo`, щоб оновити збірку.

Інтерфейс локацій видимий одразу. Стартовий loader окремо показує завантаження
XR-модулів, перевірку WebXR і створення сцени. Завислий крок завершується
повідомленням та кнопкою «Перезавантажити»; збережені локації не очищуються.

`vite.config.ts` задає:

- `host: 0.0.0.0`, `port: 8081`, `strictPort: true`;
- HTTPS через `@iwsdk/vite-plugin-dev`;
- сертифікати в `.iwsdk/https/` (каталог ігнорується Git);
- SAN для `localhost`, `127.0.0.1`, `::1` та всіх non-internal IPv4-адрес
  комп'ютера на момент запуску.

Vite має показати `https://localhost:8081/` і Network URL вигляду
`https://<LAN_IP>:8081/`. Відкривати на шоломі треба саме Network URL. Якщо
LAN-адреса змінилася після створення сертифіката, перезапустіть `npm run demo`.

## Quest 3 через локальну мережу

1. Підключіть комп'ютер і Quest 3 до однієї локальної мережі. Відкрийте TCP
   `8081` у firewall комп'ютера лише для потрібної локальної мережі.
2. Запустіть `npm ci && npm run demo` у `xr-spike/`. Не публікуйте сервер у
   публічний інтернет і не підключайте сторонній тунель без окремого рішення.
3. У Meta Quest Browser відкрийте `https://<LAN_IP>:8081/?runtime=1`. Для локального
   development certificate прийміть попередження браузера для цієї адреси —
   саме такий крок описує [офіційна інструкція IWSDK](https://iwsdk.dev/guides/02-testing-experience.html).
   Імпортувати CA у системне сховище для цього сценарію не потрібно.
4. Після завантаження перевірте `HTTPS: так` і `WebXR AR: так`. Якщо secure
   context або immersive AR недоступні, зафіксуйте помилку; сам факт обходу
   попередження ще не підтверджує успішну XR-сесію.
5. Натисніть **«Увійти в AR»** (це user gesture), дозвольте просторовий
   трекінг/камеру, якщо браузер запитає. Для trustworthy floor alignment
   очікується `Reference: local-floor`; `local` є degraded fallback.
6. Перевірте реальний світ навколо, passthrough і маркер на підлозі. Не
   переміщуйтеся в зоні, безпечність якої не перевірена.
7. Натисніть **«Завершити AR»**, потім **«Увійти знову»**. Повторний вхід має
   створити нову сесію; за потреби додайте докази з екрана/відео.
8. Для мікрофона натисніть **«Перевірити»**, надайте дозвіл і переконайтеся, що
   показано успішний результат. Це permission smoke test: аудіо не записується,
   а медіапотік одразу зупиняється.

Для WebXR і мікрофона потрібен secure context. Наявність HTTPS і доступність
API перевіряє діагностика сторінки. Desktop `localhost` або emulator не доводять
запуск на Quest 3; локальний certificate warning обробляйте за кроками вище.

## Emulator і non-XR fallback

На `localhost` конфігурація IWSDK може активувати IWER emulator; для
`OculusBrowser` він пропускається, тому Network URL використовує native WebXR.
Emulator придатний лише для ітерації UI/lifecycle, не для passthrough, tracking,
floor або controller evidence.

У звичайному браузері без immersive AR сторінка показує діагностику, причину та
recovery-текст. Якщо IWSDK world не ініціалізувався, boot error і non-XR
fallback залишаються видимими.

## Перевірки розробника

```bash
npm run typecheck
npm run test
npm run build
```

Ці команди перевіряють код, але не замінюють фізичний тест. Повний протокол,
таблиця evidence і typed adapter contract: [docs/quest3-runtime-validation.md](../docs/quest3-runtime-validation.md).

## Офіційні джерела

- <https://iwsdk.dev/>
- <https://github.com/meta/immersive-web-sdk>
- <https://www.w3.org/TR/webxr/>
- <https://immersive-web.github.io/webxr-samples/>
