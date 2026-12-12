"""Robokassa hosted-payment form and ResultURL verification."""

import json
import re
from dataclasses import dataclass, field
from decimal import Decimal
from hashlib import sha256
from hmac import compare_digest
from urllib.parse import quote


ORIGIN = "https://auth.robokassa.ru"
PAYMENT_URL = f"{ORIGIN}/Merchant/Index.aspx"
INVOICE = re.compile(r"[1-9][0-9]{0,18}", re.ASCII)
AMOUNT = re.compile(r"[0-9]{1,10}(?:\.[0-9]{1,6})?", re.ASCII)
SIGNATURE = re.compile(r"[0-9a-fA-F]{64}", re.ASCII)


def _signature(*parts: str) -> str:
    return sha256(":".join(parts).encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class Robokassa:
    merchant: str
    password1: str = field(repr=False)
    password2: str = field(repr=False)

    def __post_init__(self) -> None:
        if not re.fullmatch(r"[a-zA-Z0-9_.-]{1,100}", self.merchant):
            raise ValueError("Configure the Robokassa merchant login")
        if not self.password1 or not self.password2 or self.password1 == self.password2:
            raise ValueError("Configure separate Robokassa payment and callback passwords")

    def payment_fields(
        self, *, invoice: str, amount: str, email: str, period: str,
        language: str, return_url: str, test: bool,
    ) -> dict[str, str]:
        description = "Доступ к QueviFlow Plus на " + ("месяц" if period == "month" else "год")
        receipt = quote(json.dumps({
            "items": [{
                "name": description,
                "quantity": 1,
                "sum": float(Decimal(amount)),
                "tax": "none",
                "payment_method": "full_payment",
                "payment_object": "intellectual_activity",
            }],
        }, ensure_ascii=False, separators=(",", ":")), safe="")
        signature = _signature(
            self.merchant, amount, invoice, receipt, return_url, "GET",
            return_url, "GET", self.password1,
        )
        return {
            "MerchantLogin": self.merchant,
            "InvId": invoice,
            "OutSum": amount,
            "Description": description,
            "Email": email,
            "Culture": language,
            "Receipt": receipt,
            "SuccessUrl2": return_url,
            "SuccessUrl2Method": "GET",
            "FailUrl2": return_url,
            "FailUrl2Method": "GET",
            "SignatureValue": signature,
            "IsTest": "1" if test else "0",
        }

    def verify_result(self, invoice: str, amount: str, signature: str) -> bool:
        if not (INVOICE.fullmatch(invoice) and AMOUNT.fullmatch(amount) and SIGNATURE.fullmatch(signature)):
            return False
        if int(invoice) > 2**63 - 1:
            return False
        return compare_digest(_signature(amount, invoice, self.password2), signature.lower())
