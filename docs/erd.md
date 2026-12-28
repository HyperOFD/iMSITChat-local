# Схема PostgreSQL

```mermaid
erDiagram
    USERS ||--o{ SESSIONS : "входит"
    USERS ||--o{ DIALOGS : "первый участник"
    USERS ||--o{ DIALOGS : "второй участник"
    USERS ||--o{ MESSAGES : "отправляет"
    DIALOGS ||--o{ MESSAGES : "содержит"
    USERS ||--o{ DIALOG_RECEIPTS : "подтверждает"
    DIALOGS ||--o{ DIALOG_RECEIPTS : "отметки участников"
    MESSAGES ||--o{ DIALOG_RECEIPTS : "доставлено до"
    MESSAGES |o--o{ DIALOG_RECEIPTS : "прочитано до"
    DIALOG_RECEIPTS {
        integer dialog_id PK, FK
        integer user_id PK, FK
        integer delivered_id FK
        integer read_id FK "NULL до прочтения"
    }
    USERS {
        integer id PK
        varchar username UK
        varchar display_name
        varchar status
        varchar avatar_id UK "допускает NULL"
        bytea avatar_webp "допускает NULL"
        varchar password_hash
        timestamptz last_seen_at
        varchar role
    }
    SESSIONS {
        varchar digest PK
        integer user_id FK
        timestamptz expires_at
    }
    DIALOGS {
        integer id PK
        integer first_id FK
        integer second_id FK
    }
    MESSAGES ||--o{ ATTACHMENTS : "вложения"
    ATTACHMENTS {
        integer id PK
        integer message_id FK
        varchar type
        varchar caption
        varchar original_name
        varchar source_digest
        varchar storage_key UK
        varchar thumbnail_key UK "NULL для файла"
        varchar mime_type
        integer size
        integer width "NULL для файла"
        integer height "NULL для файла"
        timestamptz created_at
    }
    MESSAGES {
        integer id PK
        integer dialog_id FK
        integer sender_id FK
        varchar client_id "допускает NULL"
        varchar body
        timestamptz created_at
    }
```

Миграция `0003` добавляет необязательный `messages.client_id` и уникальность `(dialog_id, sender_id, client_id)`. Прежние текстовые сообщения остаются с NULL. Обновлённые клиенты передают ключ и для текста. Индекс `attachments.message_id` связывает вложения с сообщениями. У каждой записи есть подпись (допустима пустая строка), имя источника, SHA-256 исходных байтов для проверки повтора, ключи двух WebP в томе `media`, тип, время, положительные размер и габариты. Фото и подпись принадлежат одному сообщению. Старая история остаётся без вложений.

Миграция `0004` добавляет тип `file` для исходных байтов. У такого вложения `thumbnail_key`, `width` и `height` равны NULL, у фото эти поля обязательны. Ограничение `attachment_dimensions` проверяет тип и размер. Откат к `0003` блокируется, если уже есть файлы.

Миграция `0005` создаёт пустую таблицу `dialog_receipts`. Она сохраняет существующую историю без предположений о том, какие сообщения уже прочитаны. При откате до `0004` удаляются отметки.

Миграция [`0006`](../backend/migrations/versions/0006_profile.py) добавляет в `users` отображаемое имя `display_name varchar(64)` и текстовый статус `status varchar(140)`. Оба поля имеют `NOT NULL DEFAULT ''`. У существующих аккаунтов они изначально пусты. Откат до `0005` удаляет оба поля.

Миграция [`0007`](../backend/migrations/versions/0007_avatar.py) добавляет в `users` уникальный `avatar_id varchar(32)` и `avatar_webp bytea`. Ограничение `avatar_complete` требует, чтобы оба поля были заполнены вместе либо равны `NULL`. Замена фото одновременно обновляет ID и байты. Откат до `0006` удаляет фото профилей.

| Таблица | Ограничения и запросы |
|---|---|
| users | Логин 3–32 символа, БД допускает только строчные ASCII-буквы, цифры и `_`. Уникальный индекс обеспечивает вход по логину. CHECK для роли, по умолчанию `user`. |
| sessions | Первичный ключ — 64 шестнадцатеричных символа SHA-256. Индексы на владельце и сроке действия. При выходе строка удаляется, при входе очищаются истёкшие сессии. |
| dialogs | Оба внешних ключа обязательны. CHECK `first_id < second_id` задаёт канонический порядок. UNIQUE на паре и INSERT ON CONFLICT предотвращают дубли при одновременном создании. Первый столбец покрыт индексом пары, на втором есть отдельный индекс. |
| dialog_receipts | Первичный ключ по диалогу и участнику. Сервис проверяет автора входящих сообщений и принадлежность диалогу, под блокировкой двигает границы только вперёд. CHECK требует `read_id IS NULL OR read_id <= delivered_id`. |
| messages | Длина 1–4000, обязательные внешние ключи, время `timestamptz DEFAULT now()`. Индекс `(dialog_id, id)` используется для выборки последней записи и истории по курсору. Авторство участника проверяет сервис в транзакции. |

Если активность ещё не наблюдалась, last_seen_at равен NULL. При обновлении старой базы миграция берёт последнее известное время отправки сообщения или начала сохранённой семидневной сессии. Диалог хранит одну неупорядоченную пару в канонической форме. Имена и роли находятся только в users, участники — в dialogs. Текст и автор каждого сообщения записаны однократно. Превью последнего сообщения вычисляется запросом с LATERAL. Порядок истории задаёт монотонный идентификатор внутри диалога. Перед вставкой сервис берёт блокировку строки диалога, поэтому при параллельной отправке порядок выделения идентификаторов согласован с порядком фиксации.
