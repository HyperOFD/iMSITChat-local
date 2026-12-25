# Воспроизводимая проверка

## Backend

Из корня проекта:

```sh
docker compose --profile test run --build --rm tests
docker compose --profile test run --rm tests ruff format --check .
docker compose --profile test run --rm tests ruff check .
docker compose --profile test stop test-db
```

`test-db` использует отдельную сеть и временную файловую систему. Имя тестовой БД обязано оканчиваться на `_test`. На каждый прогон pytest создаёт уникальную схему, применяет к ней Alembic и удаляет только эту схему в конце. У тестового контейнера нет томов и реквизитов рабочей БД.

| Набор | Что проверяется |
|---|---|
| `tests/test_rules.py` | Разные соли Argon2id, верный и неверный пароль, нормализация имени, недопустимые символы, длина и пробельное содержимое сообщений, участники, роль, отзыв и срок сессии, уникальность токенов |
| `test_registration_session_logout` | Невозможность назначить роль при регистрации, конфликт имени, неверный вход, атрибуты cookie, /me, выход и повторное использование отозванной cookie |
| `test_emulator_login_and_websocket`, `test_explicit_origin_list_excludes_emulator` | Регистрация, вход, восстановление сессии, первое событие WebSocket и выход с адреса эмулятора. Проверка отказа для того же адреса при явной настройке только localhost. |
| `test_concurrent_unordered_pair_and_paged_history` | Одновременное создание пары в обоих направлениях, автор и время, курсор, поиск и превью |
| `test_foreign_dialog_and_admin_privacy` | Третий пользователь и admin получают одинаковые 404 для недоступной переписки, каталог ограничен ролью |
| `test_ws_delivery_two_tabs_and_outsider_exclusion` | Обе вкладки участника получают одну запись. Посторонний первым получает контрольное сообщение из собственного диалога. Выход закрывает обе вкладки. |
| `test_expired_session_and_ws_origin` | Чужой origin, истечение сессии до следующей доставки, новый вход на WS и HTTP с просроченной cookie |
| `test_private_presence_typing_timeout_and_last_seen` | Присутствие с двумя вкладками, время выхода, приватность набора и сброс индикатора по тайм-ауту |
| `test_client_ip_trusts_only_configured_proxies` | HTTP и WebSocket с доверенным прокси, соседним узлом, IPv6, повреждённым заголовком и отсутствующим адресом соединения |
| `test_atomic_session_rotation` | Замена cookie и закрытие старой вкладки при успехе, сохранение старой сессии при откате |
| `test_cancel_during_ws_cleanup_releases_slot` | Нативная отмена при завершении дочерней задачи, остановка таймера и повторное подключение |
| `test_one_failed_delivery_preserves_other_tab_and_history`, `test_publish_failure_after_commit`, `test_message_commit_failure` | Ошибка до commit и отказ доставки после commit, число записей в истории, ответ отправителю, доставка во вторую вкладку и поля журнала |
| `test_activity_database_failure` | Код закрытия 1011 и операция в журнале при сбое heartbeat или обновления присутствия |
| `test_csrf_errors_and_rate_limit` | Обязательные заголовки, идентификатор ошибки и минутное окно запросов |

Для модульной проверки без Docker и PostgreSQL установите Python 3.12 и зависимости в виртуальное окружение. Из каталога `backend` выполните `python -m pip install -r requirements-dev.txt`, затем `python -m pytest -m "not integration" -q`. Для проверки моделей запущенного стенда используйте `docker compose exec backend alembic check`.

## Compose

Из корня выполните `python3 -m unittest discover -s tests -v`. Тесты запрашивают итоговый JSON у `docker compose config` для базовой, Android- и QA-конфигураций. Они проверяют адрес доверенного прокси, разделение подсетей, наличие адреса эмулятора, совпадение портов в `ALLOWED_ORIGINS` с опубликованным портом и приоритет явного списка в базовой конфигурации.

## Браузер

Нужен Node.js 22.12+ или 24 и Chromium для Playwright. Браузерные тесты создают записи с уникальными именами в отдельном проекте `imsitchat-qa` и по умолчанию используют порт 18080. Если он занят, экспортируйте `QA_PORT` со свободным номером порта перед запуском Compose и Playwright. В каталоге проекта:

```sh
docker compose -p imsitchat-qa -f compose.yaml -f compose.e2e.yaml up --build -d --wait
cd frontend
npm ci
npx playwright install chromium
npm run build
npm run e2e
cd ..
docker compose -p imsitchat-qa -f compose.yaml -f compose.e2e.yaml down
```

На Linux для первоначальной установки системных библиотек Chromium подходит `npx playwright install --with-deps chromium`. Если совместимый Chromium уже установлен, переменная `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` может указывать на его исполняемый файл. После подготовки образов, npm-зависимостей и браузера тесты работают локально.

Два изолированных контекста браузера регистрируются через интерфейс. Проверяются доставка ответа без перезагрузки, отсутствие дубликата, мобильная навигация, переподключение с получением пропущенного сообщения, сохранение текста при ошибке отправки, выход и ошибки формы входа. Отдельный автоматический сценарий загружает 43 сообщения, проверяет догрузку ранней истории, сохранение позиции при входящем сообщении и переход по индикатору вниз. Для ручной проверки прокрутки заполните диалог более чем 40 сообщениями, загрузите раннюю историю и отправьте сообщение из другого окна. Позиция чтения должна сохраниться. Нажатие «Новые сообщения» переводит к концу ленты.

Сценарии прямых ссылок проверяют задержанный ответ списка, сохранение ввода в поиске, открытие чата на телефоне и возврат из недоступного диалога. MutationObserver проверяет изменения в live-регионе при загрузке, пагинации, повторном WS-событии и восстановлении пропущенных страниц. Тест также сверяет положение сообщения и фокус редактора.

## CI

Workflow в `.github/workflows/check.yml` выполняет три задания. `backend` запускает Ruff и pytest с PostgreSQL. `browser` проверяет TypeScript, собирает frontend и образы, запускает Compose и Playwright. `android` собирает APK командой `./gradlew assembleLocal`. Эти же проверки доступны на компьютере преподавателя. Сборку frontend отдельно запускает `npm run build` из каталога `frontend`, типы — `npm run typecheck`.
