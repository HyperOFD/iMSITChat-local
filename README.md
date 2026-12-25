# iMSITChat

Личный мессенджер для браузера и Android, который запускается на вашем компьютере. Найдите собеседника по имени, начните диалог в браузере и продолжите с телефона. У обоих клиентов общие аккаунты и история переписки.

[Быстрый старт](#быстрый-старт) · [Скачать APK 1.0.4](https://github.com/HyperOFD/iMSITChat-local/raw/refs/heads/main/artifacts/iMSITChat.apk) · [Подключить телефон](docs/android.md) · [Архитектура](docs/architecture.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png">
  <img src="docs/images/chat-light.png" alt="Диалог Маши и Никиты в iMSITChat. Слева список собеседников, справа история сообщений и поле ввода." width="100%">
</picture>

## Быстрый старт

Понадобятся браузер и Docker с Compose версии 2.24.4 или новее. Для Windows и macOS подойдёт Docker Desktop, для Linux — Docker Engine с плагином Compose. На Windows выберите Linux-контейнеры.

Из каталога с `compose.yaml` выполните:

```sh
docker compose up --build -d --wait
```

1. Откройте [localhost:8080](http://localhost:8080) и нажмите **Регистрация**. При первом запуске пользователей ещё нет.
2. Создайте второго пользователя в приватном окне или другом профиле браузера.
3. Нажмите **Новый диалог**, найдите собеседника по имени и отправьте сообщение. Оно появится во втором окне без перезагрузки.

**Для сайта и телефона достаточно одного сервера.** Docker запускает три сервиса — Nginx раздаёт интерфейс, FastAPI обслуживает запросы и WebSocket, PostgreSQL хранит переписку. На Android интерфейс со шрифтом Lora уже входит в APK. Телефон подключается к этому же серверу по USB или через локальную Wi-Fi-сеть. [Инструкция для Android](docs/android.md)

**В эмуляторе Android Studio** откройте «Адрес сервера» и укажите `http://10.0.2.2:8080`. Так эмулятор подключится к компьютеру без `adb reverse`.

<details>
<summary><strong>Остановка, повторный запуск и хранение данных</strong></summary>

Первая сборка скачивает базовые образы и зависимости Python и npm. Для показа без интернета подготовьте образы на нужном компьютере заранее.

```sh
docker compose ps
docker compose stop
docker compose up -d --wait --no-build --pull never
```

`docker compose down` удаляет контейнеры и сеть, сохраняя именованные тома. В `pgdata` находятся записи, в `credentials` — пароль подключения к базе, который создаётся при первом запуске. Для переноса или резервной копии сохраняйте оба тома вместе.

На проверочном стенде macOS arm64 с Docker Desktop, Compose 5.5.1, готовыми образами и существующими томами запуск после удаления контейнеров занял **8,9 секунды** от команды до готовности всех трёх сервисов. Запуск выполнялся с параметрами `--no-build --pull never --wait`. После него проверены вход по прежней cookie и чтение сохранённого сообщения.

</details>

## Разработка и проверка

[![Статус проверок основной ветки](https://github.com/HyperOFD/iMSITChat-local/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/HyperOFD/iMSITChat-local/actions/workflows/check.yml)

GitHub Actions проверяет сервер, собирает Android-клиент и запускает браузерные сценарии. Для локальной проверки сервера с отдельной тестовой PostgreSQL выполните:

```sh
docker compose --profile test run --build --rm tests
```

Когда образы подготовлены, проверку можно повторить без сети, убрав `--build`. Команды для Playwright и остальных проверок собраны в [руководстве по тестированию](docs/testing.md).

<details>
<summary><strong>Структура репозитория и миграции</strong></summary>

| Каталог | Назначение |
|---|---|
| `android/app` | Android-клиент со встроенным интерфейсом и выбором адреса сервера |
| `backend/app` | FastAPI, асинхронный SQLAlchemy, asyncpg, Argon2id, HTTP и WebSocket |
| `backend/migrations` | Alembic и начальная схема PostgreSQL 16 |
| `backend/tests` | Правила предметной области и интеграция с PostgreSQL |
| `frontend/src` | React, TypeScript, Vite, Tailwind CSS, локально поставляемый шрифт Lora |
| `frontend/e2e` | Браузерные сценарии Playwright |
| `frontend/nginx.conf` | Раздача SPA, проксирование API и WebSocket |
| `deploy`, `compose.yaml` | Локальные сервисы, тома и проверки готовности |
| `.github/workflows/check.yml` | Три задания CI: `backend` (Ruff и pytest), `browser` (сборка, Compose и Playwright), `android` (сборка APK) |
| `docs` | Архитектура, контракты, защита и демонстрация |

Миграции применяются перед запуском Uvicorn. Проверить версию и согласованность схемы:

```sh
docker compose exec backend alembic current
docker compose exec backend alembic check
```

</details>

<details>
<summary><strong>Создание администратора</strong></summary>

```sh
docker compose exec backend python -m app.admin teacher
```

Введите новый пароль в интерактивном приглашении. Команда создаёт отдельную учётную запись, занятое имя вызывает ошибку. Войдите под ней и нажмите кнопку **Пользователи** со значком щита. Администратор видит имена и роли. Для чтения диалога требуется участие в нём.

</details>

<details>
<summary><strong>Настройка портов и диагностика</strong></summary>

По умолчанию Nginx слушает на компьютере только `127.0.0.1:8080`. Базовый Compose разрешает вход и WebSocket с `localhost`, `127.0.0.1` и `10.0.2.2` по HTTP на порте `CHAT_PORT`. Для локального HTTP оставьте `COOKIE_SECURE=false`.

Если в старом `.env` задан `ALLOWED_ORIGINS`, этот список заменяет стандартный. Добавьте в него точный адрес эмулятора с протоколом и портом или уберите параметр для стандартной настройки. Примените изменения командой `docker compose up -d --wait`.

| Симптом | Что проверить |
|---|---|
| Порт занят | Задайте в `.env` свободный порт, например `CHAT_PORT=8090`. Укажите его в клиентах и в `ALLOWED_ORIGINS`, если список задан вручную. |
| Нет подключения к Docker daemon | Запустите Docker Desktop или службу Docker, дождитесь готовности и повторите команду. |
| Первый запуск долго скачивает зависимости | Проверьте доступ Docker к реестру образов, PyPI и npm. Команда повторно использует готовые слои. |
| Ошибка 403 при входе | Сверьте схему, имя хоста и порт адресной строки с `ALLOWED_ORIGINS`. Новый origin требует пересоздания backend. |
| Не приходят уведомления | Индикатор должен показать «На связи». Убедитесь, что backend работает. После переподключения браузер повторно запросит историю. |
| 429 при частых запросах | Дождитесь освобождения минутного окна и повторите действие. |
| Сервис не становится healthy | Посмотрите `docker compose ps -a` и `docker compose logs --tail=40 backend db`. |

</details>

## Документация

Проект выполнен для итоговой практики по МДК.01.01 «Разработка программных модулей».

| Тема | Материалы |
| --- | --- |
| Устройство мессенджера | [Архитектура](docs/architecture.md) · [Схема базы данных](docs/erd.md) · [REST и WebSocket](docs/api.md) |
| Эксплуатация | [Android-клиент](docs/android.md) · [Безопасность](docs/security.md) · [Тестирование](docs/testing.md) |
| Подготовка к защите | [Соответствие заданию](docs/requirements.md) · [Сценарий демонстрации](docs/demo.md) · [План работы для пары](docs/team-plan.md) |

## Лицензия

Исходный код iMSITChat распространяется по GNU General Public License версии 3 (`GPL-3.0-only`). [Полный текст лицензии](LICENSE).

Сторонние библиотеки, иконки и шрифты распространяются по лицензиям их авторов. [Уведомления для компонентов интерфейса](frontend/public/THIRD_PARTY_NOTICES.txt).
