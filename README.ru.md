# QueviFlow

[English](README.md) · **Русский**

QueviFlow — рабочее пространство для людей и ИИ-агентов. Запустите агента, при желании добавьте ИИ-проверку, затем примите результат или верните его на доработку.

**[Открыть сайт](https://queviflow.ru/)** · **[Скачать QueviFlow](https://github.com/DianaDorozhAI/queviflow-app/releases/latest)** · [Установить локально](#установка) · [QueviFlow Plus](https://queviflow.ru/?utm_source=github&utm_medium=referral&utm_campaign=plus&utm_content=readme_ru#pricing) · [Как устроен продукт](docs/PRODUCT-OVERVIEW.md)

![Сборка и тесты](https://github.com/DianaDorozhAI/queviflow-app/actions/workflows/checks.yml/badge.svg)

![Раздел «Задачи» с демонстрационными данными](apps/web/public/landing/board.webp)

## Что внутри

- Задачи по статусам, квадрант приоритетов, дорожная карта, спринты, журнал и CRM.
- Подключение модели, профили агентов с инструкциями и личные шаблоны запуска.
- CRM с импортом CSV, настраиваемой воронкой и связями компаний с контактами, сделками, задачами и спринтами.
- Решение человека, возврат на доработку и история попыток в карточке задачи.
- REST и MCP для внешних агентов. Русский и английский интерфейс.

QueviFlow Plus открывает подключение репозиториев GitHub, создание веток и черновиков пул-реквестов из задач и проверку связанных пул-реквестов. Для этих функций нужна активная лицензия рабочего пространства.

## Настольное приложение

Скачайте установщик со [страницы релизов GitHub](https://github.com/DianaDorozhAI/queviflow-app/releases/latest). В Windows QueviFlow открывается из меню «Пуск» или с рабочего стола, на macOS — из папки «Программы». Приложение само запускает локальный API и хранит данные в SQLite. Системные требования, порядок обновления и сведения о подписи есть в [инструкции по установке](docs/INSTALL.ru.md#настольное-приложение).

## Установка

Понадобится Docker с поддержкой Compose. Для клонирования репозитория также нужен Git. Если вы [скачали ZIP](https://github.com/DianaDorozhAI/queviflow-app/releases/latest), распакуйте его и начните с копирования файла настроек.

```bash
git clone https://github.com/DianaDorozhAI/queviflow-app.git
cd queviflow-app
cp .env.example .env
docker compose up --build
```

В Windows PowerShell вместо `cp` можно использовать `Copy-Item .env.example .env`. Откройте [localhost:5173](http://localhost:5173) и нажмите **Создать рабочее пространство**.

Для работы с задачами ключ модели не нужен. В [инструкции по установке](docs/INSTALL.ru.md) описаны подключение ИИ, первая проверка и запуск на SQLite без Docker. На GitHub Pages доступен обзор продукта. После установки приложение и API запускаются на вашем компьютере.

## Подробнее

- [Установка и разработка](docs/INSTALL.ru.md)
- [Установка с помощью ИИ-агента](docs/INSTALL-AGENT.ru.md)
- [Устройство продукта и сценарий проверки](docs/PRODUCT-OVERVIEW.md)
- [Релиз и контрольные суммы](https://github.com/DianaDorozhAI/queviflow-app/releases/latest)
- [Лицензии сторонних материалов](THIRD_PARTY_NOTICES.md)

Ранняя версия. Автор — [Diana / DianaDorozhAI](https://github.com/DianaDorozhAI). [Лицензия MIT](LICENSE).
