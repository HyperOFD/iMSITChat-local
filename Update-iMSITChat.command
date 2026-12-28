#!/bin/bash
# Запуск из Finder в каталоге проекта. Compose сам читает режим сети из .env.
set -euo pipefail
umask 077
export PATH="$HOME/.docker/bin:/Applications/Docker.app/Contents/Resources/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"
cd "$(dirname "$0")"
stage="проверка установки"
trap 'echo "Обновление не завершено. Этап — $stage. Смотрите ошибку выше." >&2' ERR

if [[ ! -f compose.yaml || ! -d backend || ! -d frontend ]]; then
    echo "Откройте Update-iMSITChat.command в папке проекта рядом с compose.yaml."
    exit 1
fi
if ! docker info >/dev/null 2>&1; then
    echo "Запустите Docker Desktop, дождитесь запуска движка и откройте этот файл ещё раз."
    exit 1
fi
docker compose config --quiet
if [[ -z "$(docker compose ps --status running -q db)" ]]; then
    echo "Не найдена запущенная база проекта. Проверьте конфигурацию Compose и .env."
    exit 1
fi

stage="сборка"
echo "1/4  Собираю сервер и сайт. Текущая версия пока работает."
docker compose build backend frontend

stage="резервная копия базы"
echo "2/4  Сохраняю резервную копию PostgreSQL."
mkdir -p "$HOME/.imsitchat/backups"
backup="$HOME/.imsitchat/backups/imsit-$(date +%Y%m%d-%H%M%S)-$$.dump"
docker compose exec -T db pg_dump -U imsit -d imsit -Fc > "$backup.part"
test -s "$backup.part"
docker compose exec -T db pg_restore -l < "$backup.part" >/dev/null
mv "$backup.part" "$backup"
echo "Копия базы — $backup"

stage="обновление контейнеров"
echo "3/4  Обновляю API и сайт. Чат ненадолго переподключится."
docker compose up -d --wait --no-build --no-deps backend
docker compose up -d --wait --no-build --no-deps frontend

stage="проверка сервера, сайта и схемы базы"
echo "4/4  Проверяю миграции, Nginx, профили, вложения и статусы сообщений."
docker compose exec -T backend alembic current | grep -q '^0007 (head)'
docker compose exec -T frontend nginx -t
published=$(docker compose port frontend 80 | head -n 1)
port=${published##*:}
[[ "$port" =~ ^[0-9]+$ ]]
base="http://127.0.0.1:$port"
health=$(curl --noproxy '*' -fsS --max-time 10 "$base/api/health")
[[ "$health" == *'"photo"'* && "$health" == *'"file"'* ]]
schema=$(curl --noproxy '*' -fsS --max-time 10 "$base/api/openapi.json")
[[ "$schema" == *'"/api/dialogs/{did}/receipts"'* ]]
[[ "$schema" == *'"/api/me/profile":{"post":'* ]]
[[ "$schema" == *'"/api/me/avatar":{"post":'* ]]
[[ "$schema" == *'"/api/me/avatar/delete":{"post":'* ]]
[[ "$schema" == *'"/api/avatars/{avatar_id}":{"get":'* ]]
page=$(curl --noproxy '*' -fsS --max-time 10 "$base/")
[[ "$page" == *'name="imsit-version" content="1.6.0"'* ]]
echo "iMSITChat 1.6.0 готов. Откройте http://localhost:$port и обновите вкладку клавишами ⌘⇧R."
