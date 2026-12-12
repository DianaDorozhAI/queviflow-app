import json
import re
from base64 import urlsafe_b64encode
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from html import unescape
from urllib.parse import unquote
from uuid import uuid4

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_agent_tasks import _signup

from app.billing import create_app
from app.billing_refund import record_full_refund
from app.config import settings
from app.robokassa import Robokassa
from app.services import github_license

ORIGIN = "https://pay.queviflow.ru"
EMAIL = "buyer@example.com"


@pytest.mark.parametrize(("period", "amount"), [("month", "490.00"), ("year", "4900.00")])
async def test_payment_issues_only_a_matching_plus_license(
    client, monkeypatch, tmp_path, period, amount,
):
    owner = await _signup(client)
    other = await _signup(client, slug="another-team", email="owner@another.example")
    workspace = (await client.get("/github/connection", headers=owner)).json()
    assert workspace["licensed"] is False
    signer = Ed25519PrivateKey.generate()
    monkeypatch.setattr(settings, "github_license_public_key", urlsafe_b64encode(
        signer.public_key().public_bytes_raw(),
    ).decode())
    paid_at = datetime.now(UTC)
    payment_id = str(uuid4())
    payment = {
        "id": payment_id, "test": True, "status": "pending", "paid": False,
        "confirmation": {"confirmation_url": "https://yoomoney.ru/api-pages/v2/confirm"},
    }
    creations = []
    outage = False

    def yookassa(request):
        assert request.url.host == "api.yookassa.ru"
        if request.method == "POST":
            assert request.url.path == "/v3/payments"
            body = json.loads(request.content)
            assert body["amount"] == {"value": amount, "currency": "RUB"}
            assert EMAIL not in request.content.decode()
            order_id = body["metadata"]["order_id"]
            assert request.headers["Idempotence-Key"] == order_id
            assert body["confirmation"]["return_url"] == f"{ORIGIN}/orders/{order_id}"
            creations.append(order_id)
            payment.update(amount=body["amount"], metadata=body["metadata"])
        else:
            assert request.url.path == f"/v3/payments/{payment_id}"
        if outage:
            return httpx.Response(503)
        return httpx.Response(200, json=payment)

    def billing():
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_app(
                origin=ORIGIN, database=tmp_path / "billing.sqlite3", shop_id="12345",
                secret_key="test_credential", signer=signer, test=True,
                gateway_transport=httpx.MockTransport(yookassa),
            )),
            base_url=ORIGIN,
        )

    headers = {"Origin": ORIGIN}
    async with billing() as checkout:
        page = (await checkout.get(f"/buy?period={period}&lang=en")).raise_for_status()
        assert page.headers["Referrer-Policy"] == "same-origin"
        order_id = re.search(r'name="order_id" value="([^"]+)"', page.text)[1]
        fields = {
            "order_id": order_id, "workspace": workspace["team_id"], "email": EMAIL,
            "period": period, "lang": "en",
        }
        assert (await checkout.post("/orders", data=fields)).status_code == 403
        order = await checkout.post("/orders", data=fields, headers=headers)
        assert order.status_code == 303
        location = order.headers["Location"]
        replay = await checkout.post("/orders", data=fields, headers=headers)
        assert replay.headers["Location"] == location
        assert creations == [order_id]
        altered = await checkout.post("/orders", data=dict(fields, email="other@example.com"),
                                      headers=headers)
        assert altered.status_code == 409
        waiting = (await checkout.get(location)).raise_for_status()
        assert "Pay with YooKassa" in waiting.text
        assert "License code" not in waiting.text
        payment["status"] = "canceled"
        canceled = (await checkout.get(location)).raise_for_status()
        assert "The payment was canceled." in canceled.text
        assert "License code" not in canceled.text

    # A payment can finish after the checkout process restarts.
    async with billing() as checkout:
        payment.update(status="succeeded", paid=True, captured_at=paid_at.isoformat())
        for field, wrong in (
            ("test", False),
            ("paid", False),
            ("amount", {"value": "1.00", "currency": "RUB"}),
            ("metadata", {"order_id": "different"}),
            ("id", str(uuid4())),
            ("captured_at", "2026-01-10T00:00:00"),
        ):
            expected = payment[field]
            payment[field] = wrong
            rejected = await checkout.get(location)
            assert rejected.status_code == 502 and "License code" not in rejected.text
            payment[field] = expected

        paid = (await checkout.get(location)).raise_for_status()
        assert paid.headers["Cache-Control"] == "no-store"
        code = re.search(r"<textarea readonly>([^<]+)", paid.text)[1]

    outage = True
    async with billing() as checkout:
        assert code in (await checkout.get(location)).raise_for_status().text
        assert (await checkout.get(f"/orders/{uuid4().hex}")).status_code == 404

    details = {"email": EMAIL, "code": code}
    wrong_team = await client.post("/github/license", headers=other, json=details)
    assert wrong_team.status_code == 422
    wrong_email = await client.post(
        "/github/license", headers=owner, json=dict(details, email="other@example.com"),
    )
    assert wrong_email.status_code == 422
    plus = (await client.post(
        "/github/license", headers=owner, json=details,
    )).raise_for_status().json()
    assert plus["licensed"] is True
    remaining = datetime.fromisoformat(plus["expires_at"]) - paid_at
    assert timedelta(days=28 if period == "month" else 365) <= remaining
    assert remaining <= timedelta(days=31 if period == "month" else 366)
    assert (await client.get("/github/connection", headers=other)).json()["licensed"] is False


async def test_robokassa_checkout_uses_signed_notification_and_hides_refunded_license(
    client, monkeypatch, tmp_path,
):
    owner = await _signup(client)
    workspace = (await client.get("/github/connection", headers=owner)).json()
    signer = Ed25519PrivateKey.generate()
    monkeypatch.setattr(settings, "github_license_public_key", urlsafe_b64encode(
        signer.public_key().public_bytes_raw(),
    ).decode())
    database = tmp_path / "robokassa.sqlite3"
    billing = create_app(
        origin=ORIGIN, database=database, signer=signer, test=False,
        robokassa=Robokassa("queviflow-test", "example-outgoing-secret", "example-incoming-secret"),
    )
    clock = [1000.0]
    monkeypatch.setattr(github_license, "monotonic", lambda: clock[0])
    monkeypatch.setattr(github_license, "_cache", {})
    async def route_status(transport, request):
        assert str(request.url) == github_license.STATUS_URL
        assert request.method == "POST"
        assert set(json.loads(request.content)) == {"status_id"}
        return await httpx.ASGITransport(app=billing).handle_async_request(request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", route_status)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=billing), base_url=ORIGIN) as checkout:
        assert not await github_license._lookup("0" * 64)
        start = (await checkout.get("/buy?period=year&lang=en")).raise_for_status()
        order_id = re.search(r'name="order_id" value="([^"]+)"', start.text)[1]
        fields = {
            "order_id": order_id, "workspace": workspace["team_id"], "email": EMAIL,
            "period": "year", "lang": "en",
        }
        order = await checkout.post("/orders", data=fields, headers={"Origin": ORIGIN})
        assert order.status_code == 303
        location = order.headers["Location"]
        replay = await checkout.post("/orders", data=fields, headers={"Origin": ORIGIN})
        assert replay.headers["Location"] == location
        waiting = (await checkout.get(location)).raise_for_status()
        assert "https://auth.robokassa.ru/Merchant/Index.aspx" in waiting.text
        assert "form-action 'self' https://auth.robokassa.ru" in waiting.headers["Content-Security-Policy"]
        assert "License code" not in waiting.text
        payment = {name: unescape(value) for name, value in re.findall(
            r'<input type="hidden" name="([^"]+)" value="([^"]+)"', waiting.text,
        )}
        assert payment["OutSum"] == "4900.00"
        assert payment["Email"] == EMAIL
        assert payment["IsTest"] == "0"
        assert json.loads(unquote(payment["Receipt"])) == {"items": [{
            "name": "Доступ к QueviFlow Plus на год",
            "quantity": 1,
            "sum": 4900,
            "tax": "none",
            "payment_method": "full_payment",
            "payment_object": "intellectual_activity",
        }]}
        assert payment["SuccessUrl2"] == ORIGIN + location
        base = (
            f'{payment["MerchantLogin"]}:4900.00:{payment["InvId"]}:{payment["Receipt"]}:'
            f'{ORIGIN + location}:GET:{ORIGIN + location}:GET:example-outgoing-secret'
        )
        assert payment["SignatureValue"] == sha256(base.encode()).hexdigest()

        invoice = payment["InvId"]
        callback = {"InvId": invoice, "OutSum": "4900.000000", "SignatureValue": "0" * 64}
        assert (await checkout.post("/robokassa/result", data=callback)).status_code == 403
        wrong_amount_signature = sha256(f"100.00:{invoice}:example-incoming-secret".encode()).hexdigest()
        wrong_amount = dict(callback, OutSum="100.00", SignatureValue=wrong_amount_signature)
        assert (await checkout.post("/robokassa/result", data=wrong_amount)).status_code == 409
        assert "License code" not in (await checkout.get(location)).text

        callback["SignatureValue"] = sha256(
            f"4900.000000:{invoice}:example-incoming-secret".encode(),
        ).hexdigest().upper()
        assert (await checkout.post("/robokassa/result", data=callback)).text == f"OK{invoice}"
        paid = (await checkout.get(location)).raise_for_status()
        code = re.search(r"<textarea readonly>([^<]+)", paid.text)[1]
        assert (await checkout.post("/robokassa/result", data=callback)).text == f"OK{invoice}"
        assert code in (await checkout.get(location)).text
        activation = await client.post("/github/license", headers=owner, json={"code": code, "email": EMAIL})
        assert activation.raise_for_status().json()["licensed"]
        async def unavailable(transport, request):
            raise httpx.ConnectError("offline")

        clock[0] += 61
        monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", unavailable)
        offline = (await client.get("/github/connection", headers=owner)).raise_for_status().json()
        assert offline["verification_pending"] and not offline["licensed"]
        assert (await client.post("/github/device", headers=owner)).status_code == 503
        assert (await client.get("/tasks", headers=owner)).status_code == 200
        monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", route_status)
        assert (await client.get("/github/connection", headers=owner)).json()["licensed"]

        refund_id = uuid4()
        refund = {"requestId": str(refund_id), "amount": 4900, "label": "processing"}
        with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, json=refund))) as provider:
            with pytest.raises(ValueError, match="confirmed a full refund"):
                record_full_refund(database, "queviflow-test", int(invoice), refund_id, provider)
            refund["label"] = "finished"
            record_full_refund(database, "queviflow-test", int(invoice), refund_id, provider)
            record_full_refund(database, "queviflow-test", int(invoice), refund_id, provider)
        assert (await checkout.post("/robokassa/result", data=callback)).text == f"OK{invoice}"
        refunded = (await checkout.get(location)).raise_for_status()
        assert "The payment was refunded." in refunded.text
        assert "License code" not in refunded.text
        clock[0] += 61
        status = (await client.get("/github/connection", headers=owner)).raise_for_status().json()
        assert not status["licensed"] and not status["verification_pending"]
        assert status["expires_at"] is None
        assert (await client.post("/github/device", headers=owner)).status_code == 402
        replay = await client.post("/github/license", headers=owner, json={"code": code, "email": EMAIL})
        assert replay.status_code == 422
