"""Standalone QueviFlow Plus checkout.

The deployment files in config/billing keep the checkout and order database
separate from customer installations. Order paths are private lookup links,
so both the checkout and the proxy omit them from access logs.
"""

import os
import re
import sqlite3
from base64 import b64decode, urlsafe_b64encode
from calendar import monthrange
from contextlib import closing
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from hashlib import sha256
from html import escape
from pathlib import Path
from secrets import token_urlsafe
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import FastAPI, Form, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse
from pydantic import BaseModel, EmailStr, Field
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.robokassa import ORIGIN as ROBOKASSA_ORIGIN, PAYMENT_URL as ROBOKASSA_PAYMENT_URL, Robokassa
from app.services.github_license import Claims

Period = Literal["month", "year"]
Language = Literal["ru", "en"]
PERIODS = {"month": ("490.00", 1), "year": ("4900.00", 12)}
OFFER = "https://queviflow.ru/offer.html"
INTERNATIONAL_PAYMENT = "https://queviflow.ru/#international-payment"
ORDER_ID = re.compile(r"[A-Za-z0-9_-]{43}", re.ASCII)
TEAM_ID_PATTERN = "[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}"


class LicenseStatusRequest(BaseModel):
    status_id: str = Field(pattern=r"^[a-f0-9]{64}$")


def _b64(value: bytes) -> str:
    return urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _plus_expiry(paid_at: datetime, months: int) -> datetime:
    year, month = divmod(paid_at.year * 12 + paid_at.month - 1 + months, 12)
    month += 1
    return paid_at.replace(year=year, month=month, day=min(paid_at.day, monthrange(year, month)[1]))


def _database(path: Path, query: str, *parameters: object) -> sqlite3.Row | None:
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.row_factory = sqlite3.Row
        return conn.execute(query, parameters).fetchone()


def _gateway_url(location: str) -> bool:
    try:
        parsed = urlsplit(location)
        port = parsed.port
    except ValueError:
        return False
    host = parsed.hostname or ""
    return (
        parsed.scheme == "https"
        and any(
            host == root or host.endswith("." + root) for root in ("yookassa.ru", "yoomoney.ru")
        )
        and parsed.username is None
        and parsed.password is None
        and port in (None, 443)
    )


def _page(language: Language, body: str, status: int = 200, *, robokassa_form: bool = False) -> HTMLResponse:
    form_action = f"'self' {ROBOKASSA_ORIGIN}" if robokassa_form else "'self'"
    return HTMLResponse(
        f'<!doctype html><html lang="{language}"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<title>QueviFlow Plus</title><style>'
        'body{margin:0;background:#f0f2f2;color:#232323;font:1rem/1.5 system-ui,sans-serif}'
        'main{max-width:32rem;margin:5vh auto;padding:clamp(1rem,5vw,2rem);background:white;'
        'border:1px solid #dfe2e2;border-radius:20px;overflow-wrap:anywhere}'
        'label,input,textarea{display:block;width:100%;box-sizing:border-box}'
        'input,textarea{border:1px solid #9fa8a8;border-radius:10px;'
        'padding:.65rem;margin:.25rem 0 1rem;'
        'font:inherit}textarea{min-height:8rem}button,.pay{display:inline-block;background:#d7f45e;'
        'color:#232323;border:0;border-radius:24px;padding:.65rem 1rem;font:inherit;'
        'font-weight:650;cursor:pointer;text-decoration:none}a{color:inherit}</style></head>'
        f'<body><main><h1>QueviFlow Plus</h1>{body}</main></body></html>',
        status_code=status,
        headers={
            "Cache-Control": "no-store",
            # Keep Origin on the checkout form POST without sending order URLs off-site.
            "Referrer-Policy": "same-origin",
            "X-Content-Type-Options": "nosniff",
            "X-Robots-Tag": "noindex, nofollow",
            "Content-Security-Policy": (
                f"default-src 'none'; style-src 'unsafe-inline'; form-action {form_action}; "
                "base-uri 'none'; frame-ancestors 'none'"
            ),
        },
    )


def create_app(
    *,
    origin: str,
    database: Path,
    signer: Ed25519PrivateKey,
    test: bool,
    shop_id: str = "",
    secret_key: str = "",
    robokassa: Robokassa | None = None,
    gateway_transport: httpx.AsyncBaseTransport | None = None,
) -> FastAPI:
    parsed = urlsplit(origin)
    if not parsed.hostname or origin != f"{parsed.scheme}://{parsed.netloc}" or parsed.username:
        raise ValueError("Configure the checkout origin without a path or credentials")
    if parsed.scheme != "https" and not (
        test and parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1"}
    ):
        raise ValueError("Public checkout requires HTTPS")
    if robokassa is None:
        if not shop_id.isascii() or not shop_id.isdecimal():
            raise ValueError("Configure the YooKassa ShopID")
        if not secret_key.startswith("test_" if test else "live_"):
            raise ValueError("The YooKassa key must match the checkout mode")
    else:
        shop_id = f"robokassa:{robokassa.merchant}"

    _database(database, """
        CREATE TABLE IF NOT EXISTS plus_orders (
            id TEXT PRIMARY KEY, workspace TEXT NOT NULL, email TEXT NOT NULL,
            period TEXT NOT NULL, language TEXT NOT NULL, amount TEXT NOT NULL,
            shop_id TEXT NOT NULL, test INTEGER NOT NULL, created_at TEXT NOT NULL,
            payment_id TEXT UNIQUE, confirmation_url TEXT, paid_at TEXT
        )
    """)
    if robokassa is not None:
        _database(database, """
            CREATE TABLE IF NOT EXISTS robokassa_invoices (
                invoice INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL UNIQUE,
                refunded_at TEXT, refund_reference TEXT UNIQUE
            )
        """)
        _database(database, """
            CREATE TABLE IF NOT EXISTS robokassa_licenses (
                status_id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE
            )
        """)
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=[parsed.hostname])

    @app.post("/licenses/status")
    def license_status(body: LicenseStatusRequest):
        if robokassa is None:
            raise HTTPException(503)
        purchase = _database(
            database,
            """SELECT o.paid_at, o.period FROM robokassa_licenses l
               JOIN plus_orders o ON o.id = l.order_id
               JOIN robokassa_invoices i ON i.order_id = o.id
               WHERE l.status_id = ? AND o.shop_id = ? AND o.test = ?
               AND o.paid_at IS NOT NULL AND i.refunded_at IS NULL""",
            body.status_id, shop_id, int(test),
        )
        active = purchase is not None and _plus_expiry(
            datetime.fromisoformat(purchase["paid_at"]), PERIODS[purchase["period"]][1],
        ) > datetime.now(UTC)
        return JSONResponse({"active": active}, headers={"Cache-Control": "no-store"})

    async def gateway(method: str, endpoint: str, **kwargs: object) -> dict:
        try:
            async with httpx.AsyncClient(
                base_url="https://api.yookassa.ru/v3/",
                auth=(shop_id, secret_key),
                transport=gateway_transport,
                timeout=15,
                trust_env=False,
            ) as client:
                data = (await client.request(method, endpoint, **kwargs)).raise_for_status().json()
            if not isinstance(data, dict):
                raise ValueError("Invalid payment data")
            return data
        except (httpx.HTTPError, ValueError):
            raise HTTPException(502, "Could not verify the payment with YooKassa") from None

    async def read_order(order_id: str) -> sqlite3.Row:
        if not ORDER_ID.fullmatch(order_id):
            raise HTTPException(404)
        order = await run_in_threadpool(
            _database, database,
            "SELECT * FROM plus_orders WHERE id = ? AND shop_id = ? AND test = ?",
            order_id, shop_id, int(test),
        )
        if order is None:
            raise HTTPException(404)
        return order

    def amount_of(order: sqlite3.Row) -> dict[str, str]:
        return {"currency": "RUB", "value": order["amount"]}

    def verify_payment(order: sqlite3.Row, payment: dict) -> UUID:
        try:
            payment_id = UUID(payment["id"])
        except (TypeError, KeyError, ValueError, AttributeError):
            raise HTTPException(502, "YooKassa did not return a valid payment ID") from None
        if (
            payment.get("test") is not test
            or payment.get("amount") != amount_of(order)
            or payment.get("metadata") != {"order_id": order["id"]}
            or (order["payment_id"] and str(payment_id) != order["payment_id"])
        ):
            raise HTTPException(502, "The payment returned by YooKassa does not match the order")
        return payment_id

    @app.get("/buy", response_class=HTMLResponse)
    def buy(period: Period = "month", lang: Language = "ru"):
        en = lang == "en"
        month = period == "month"
        price = "490&nbsp;₽" if month else "4&nbsp;900&nbsp;₽"
        duration = ("one month" if month else "one year") if en else (
            "один месяц" if month else "один год"
        )
        instruction = (
            "Copy your team ID from the plan menu in QueviFlow."
            if en else "Скопируйте код команды из&nbsp;меню тарифа в&nbsp;QueviFlow."
        )
        workspace_label = "Team ID" if en else "Код команды"
        email_label = "Email for activation" if en else "Почта для&nbsp;активации"
        terms_label = "Terms and seller details (RU)" if en else "Оферта и&nbsp;реквизиты"
        privacy_label = "Privacy policy (RU)" if en else "Политика конфиденциальности"
        action_label = "Continue to payment" if en else "Перейти к&nbsp;оплате"
        card_notice = (
            "Payments are in RUB. YooKassa accepts cards issued in Russia and some cards "
            "issued abroad."
            if en else "Оплата в&nbsp;рублях. ЮKassa принимает российские карты и&nbsp;некоторые "
            "карты, выпущенные за&nbsp;рубежом."
        )
        if robokassa is not None:
            card_notice = (
                "Foreign card availability depends on the country of issue."
                if en else "Доступность оплаты иностранной картой зависит от&nbsp;страны её&nbsp;выпуска."
            )
        foreign = "International payments" if en else "Оплата из-за рубежа"
        notice = ("<p>Test payment</p>" if en else "<p>Тестовая оплата</p>") if test else ""
        return _page(lang, (
            f'{notice}<p><strong>{price}</strong> · {duration}</p><p>{instruction}</p>'
            f'<p>{card_notice} <a href="{INTERNATIONAL_PAYMENT}">{foreign}</a></p>'
            '<form method="post" action="/orders">'
            f'<input type="hidden" name="order_id" value="{token_urlsafe(32)}">'
            f'<input type="hidden" name="period" value="{period}">'
            f'<input type="hidden" name="lang" value="{lang}">'
            f'<label>{workspace_label}<input name="workspace" required maxlength="36" '
            f'pattern="{TEAM_ID_PATTERN}" autocomplete="off" spellcheck="false"></label>'
            f'<label>{email_label}<input type="email" name="email" required maxlength="254" '
            'autocomplete="email"></label>'
            f'<p><a href="{OFFER}">{terms_label}</a> · '
            f'<a href="{OFFER}#privacy">{privacy_label}</a></p>'
            f'<button type="submit">{action_label}</button></form>'
        ))

    @app.post("/orders")
    async def create_order(
        request: Request,
        order_id: Annotated[str, Form(min_length=43, max_length=43)],
        workspace: Annotated[UUID, Form()],
        email: Annotated[EmailStr, Form(max_length=254)],
        period: Annotated[Period, Form()],
        lang: Annotated[Language, Form()],
    ):
        if request.headers.get("origin") != origin or not ORDER_ID.fullmatch(order_id):
            raise HTTPException(403)
        now = datetime.now(UTC)
        await run_in_threadpool(
            _database, database, """
            INSERT INTO plus_orders
                (id, workspace, email, period, language, amount, shop_id, test, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
            """,
            order_id, str(workspace), str(email), period, lang, PERIODS[period][0],
            shop_id, int(test), now.isoformat(),
        )
        order = await read_order(order_id)
        if (order["workspace"], order["email"], order["period"]) != (
            str(workspace), str(email), period,
        ):
            raise HTTPException(409, "The existing order has different details")
        order_path = f"/orders/{order_id}"
        if robokassa is not None:
            await run_in_threadpool(
                _database, database,
                "INSERT INTO robokassa_invoices (order_id) VALUES (?) ON CONFLICT(order_id) DO NOTHING",
                order_id,
            )
            return RedirectResponse(order_path, status_code=303)
        if order["payment_id"]:
            return RedirectResponse(order_path, status_code=303)
        if now - datetime.fromisoformat(order["created_at"]) >= timedelta(hours=23):
            raise HTTPException(409, "This order requires payment reconciliation")
        payment = await gateway(
            "POST", "payments", headers={"Idempotence-Key": order_id}, json={
                "amount": amount_of(order),
                "capture": True,
                "confirmation": {"type": "redirect", "return_url": origin + order_path},
                "description": "QueviFlow Plus " + ("на месяц" if period == "month" else "на год"),
                "metadata": {"order_id": order_id},
            },
        )
        payment_id = verify_payment(order, payment)
        confirmation = payment.get("confirmation") or {}
        checkout = confirmation.get("confirmation_url") if isinstance(confirmation, dict) else None
        if checkout is not None and (not isinstance(checkout, str) or not _gateway_url(checkout)):
            raise HTTPException(502, "The payment confirmation URL does not belong to YooKassa")
        # A retry can return a payment that is already complete and has no confirmation URL.
        if not checkout and payment.get("status") not in {"succeeded", "canceled"}:
            raise HTTPException(502, "YooKassa did not return a payment confirmation URL")
        await run_in_threadpool(
            _database, database,
            """UPDATE plus_orders SET payment_id = ?, confirmation_url = ?
               WHERE id = ? AND payment_id IS NULL""",
            str(payment_id), checkout, order_id,
        )
        order = await read_order(order_id)
        if order["payment_id"] != str(payment_id):
            raise HTTPException(409, "This order requires payment reconciliation")
        return RedirectResponse(order_path, status_code=303)

    @app.post("/robokassa/result", response_class=PlainTextResponse)
    async def robokassa_result(
        invoice: Annotated[str, Form(alias="InvId", max_length=19)],
        amount: Annotated[str, Form(alias="OutSum", max_length=17)],
        signature: Annotated[str, Form(alias="SignatureValue", max_length=64)],
    ):
        if robokassa is None:
            raise HTTPException(404)
        if not robokassa.verify_result(invoice, amount, signature):
            raise HTTPException(403)
        target = await run_in_threadpool(
            _database, database,
            """SELECT o.id, o.amount FROM plus_orders o JOIN robokassa_invoices i ON i.order_id = o.id
               WHERE i.invoice = ? AND o.shop_id = ? AND o.test = ?""",
            int(invoice), shop_id, int(test),
        )
        if target is None:
            raise HTTPException(404)
        if Decimal(amount) != Decimal(target["amount"]):
            raise HTTPException(409, "The payment amount does not match the order")
        await run_in_threadpool(
            _database, database,
            """UPDATE plus_orders SET paid_at = COALESCE(paid_at, ?), payment_id = ?
               WHERE id = ?""",
            datetime.now(UTC).isoformat(), f"{shop_id}:{invoice}", target["id"],
        )
        return f"OK{invoice}"

    @app.get("/orders/{order_id}", response_class=HTMLResponse)
    async def order_status(order_id: str):
        order = await read_order(order_id)
        lang = order["language"]
        en = lang == "en"
        support = "Seller contact details" if en else "Контакты продавца"
        footer = f'<p><a href="{OFFER}#seller">{support}</a></p>'
        paid_at = order["paid_at"]
        if robokassa is not None:
            invoice = await run_in_threadpool(
                _database, database,
                "SELECT invoice, refunded_at FROM robokassa_invoices WHERE order_id = ?", order_id,
            )
            if invoice is None:
                raise HTTPException(409, "The order has no invoice")
            if invoice["refunded_at"]:
                message = "The payment was refunded." if en else "Деньги по&nbsp;заказу возвращены."
                return _page(lang, f"<p>{message}</p>{footer}")
            if not paid_at:
                fields = robokassa.payment_fields(
                    invoice=str(invoice["invoice"]), amount=order["amount"], email=order["email"],
                    period=order["period"], language=lang,
                    return_url=f"{origin}/orders/{order_id}", test=test,
                )
                inputs = "".join(
                    f'<input type="hidden" name="{name}" value="{escape(value)}">'
                    for name, value in fields.items()
                )
                message = "Awaiting payment confirmation." if en else "Ожидаем подтверждения оплаты."
                pay = "Pay with Robokassa" if en else "Оплатить через Робокассу"
                refresh = "Check payment status" if en else "Проверить статус оплаты"
                return _page(lang, (
                    f'<p>{message}</p><form method="post" action="{ROBOKASSA_PAYMENT_URL}">'
                    f'{inputs}<button type="submit">{pay}</button></form>'
                    f'<p><a href="/orders/{order_id}">{refresh}</a></p>{footer}'
                ), robokassa_form=True)
        if not paid_at:
            if not order["payment_id"]:
                raise HTTPException(409, "The order has no confirmed payment reference")
            payment = await gateway("GET", f"payments/{order['payment_id']}")
            verify_payment(order, payment)
            status = payment.get("status")
            if status == "canceled":
                message = "The payment was canceled." if en else "Платёж отменён."
                again = "Choose a period" if en else "Выбрать период"
                return _page(lang, (
                    f'<p>{message}</p><a href="/buy?period={order["period"]}&amp;lang={lang}">'
                    f'{again}</a>{footer}'
                ))
            if status != "succeeded":
                message = (
                    "Awaiting payment confirmation." if en else "Ожидаем подтверждения оплаты."
                )
                pay = "Pay with YooKassa" if en else "Оплатить в&nbsp;ЮKassa"
                refresh = "Check payment status" if en else "Проверить статус оплаты"
                checkout = order["confirmation_url"]
                action = (
                    f'<p><a class="pay" href="{escape(checkout)}" rel="noreferrer">{pay}</a></p>'
                    if status == "pending" and checkout else ""
                )
                return _page(lang, (
                    f'<p>{message}</p>{action}'
                    f'<p><a href="/orders/{order_id}">{refresh}</a></p>{footer}'
                ))
            if payment.get("paid") is not True:
                raise HTTPException(502, "YooKassa has not confirmed payment")
            try:
                captured_at = datetime.fromisoformat(payment["captured_at"])
                if captured_at.utcoffset() is None:
                    raise ValueError("Expected a capture time with timezone")
            except (TypeError, KeyError, ValueError):
                raise HTTPException(502, "YooKassa did not return a valid capture time") from None
            order = await run_in_threadpool(
                _database, database,
                """UPDATE plus_orders SET paid_at = COALESCE(paid_at, ?), confirmation_url = NULL
                   WHERE id = ? RETURNING *""",
                captured_at.astimezone(UTC).isoformat(), order_id,
            )
            paid_at = order["paid_at"]

        expires = _plus_expiry(datetime.fromisoformat(paid_at), PERIODS[order["period"]][1])
        status_id = None
        if robokassa is not None:
            status_id = sha256(("queviflow-license-v2:" + order_id).encode("ascii")).hexdigest()
            await run_in_threadpool(
                _database, database,
                "INSERT INTO robokassa_licenses (status_id, order_id) VALUES (?, ?) ON CONFLICT(order_id) DO NOTHING",
                status_id, order_id,
            )
        payload = Claims(
            plan="queviflow-plus-v2" if status_id else "queflow-github",
            status_id=status_id, workspace_id=order["workspace"],
            email=order["email"], expires_at=expires,
        ).model_dump_json(exclude_none=True).encode("utf-8")
        code = f"{_b64(payload)}.{_b64(signer.sign(payload))}"
        message = (
            "Payment confirmed. Open the plan menu in QueviFlow, choose Activate a license, "
            "and enter your checkout email and license code."
            if en else "Оплата подтверждена. В&nbsp;меню тарифа QueviFlow выберите "
            "«Активировать лицензию» и&nbsp;введите почту из&nbsp;заказа и&nbsp;код."
        )
        if status_id:
            message += (
                " Use the latest QueviFlow version. License checks require an internet connection."
                if en else " Обновите QueviFlow до&nbsp;последней версии. Для&nbsp;проверки лицензии нужен интернет."
            )
        label = "License code" if en else "Код лицензии"
        keep = "Save this page to access the code again." if en else (
            "Сохраните ссылку на&nbsp;эту страницу, чтобы снова открыть код."
        )
        reference = "Payment reference" if en else "Номер платежа"
        reference_value = str(invoice["invoice"]) if robokassa is not None else order["payment_id"]
        return _page(lang, (
            f'<p>{message}</p><label>{label}<textarea readonly>{escape(code)}</textarea></label>'
            f'<p>{keep}</p><p>{reference} <code>{escape(reference_value)}</code></p>{footer}'
        ))

    return app


def from_env() -> FastAPI:
    mode = os.environ["QUEVIFLOW_BILLING_MODE"]
    if mode not in {"test", "live"}:
        raise ValueError("Billing mode must be test or live")
    raw = os.environ["QUEVIFLOW_BILLING_SIGNING_KEY"]
    key = b64decode(raw + "=" * (-len(raw) % 4), altchars=b"-_", validate=True)
    provider = os.getenv("QUEVIFLOW_BILLING_PROVIDER", "yookassa")
    if provider not in {"yookassa", "robokassa"}:
        raise ValueError("Unknown QueviFlow billing provider")
    robokassa = None
    if provider == "robokassa":
        password_prefix = "QUEVIFLOW_ROBOKASSA_TEST" if mode == "test" else "QUEVIFLOW_ROBOKASSA"
        robokassa = Robokassa(
            merchant=os.environ["QUEVIFLOW_ROBOKASSA_MERCHANT"],
            password1=os.environ[f"{password_prefix}_PASSWORD1"],
            password2=os.environ[f"{password_prefix}_PASSWORD2"],
        )
    return create_app(
        origin=os.environ["QUEVIFLOW_BILLING_ORIGIN"],
        database=Path(os.environ["QUEVIFLOW_BILLING_DATABASE"]),
        shop_id=os.getenv("QUEVIFLOW_BILLING_SHOP_ID", ""),
        secret_key=os.getenv("QUEVIFLOW_BILLING_SECRET_KEY", ""),
        robokassa=robokassa,
        signer=Ed25519PrivateKey.from_private_bytes(key),
        test=mode == "test",
    )
